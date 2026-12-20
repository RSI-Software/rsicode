// Fork-owned (thread-watch): what changed on a thread since a watcher's cursor, read from the
// projection's durable runs and runtime requests, so a missed run end survives any outage.
// Stores nothing; a watch's owner keeps the cursor.
import {
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
  type OrchestratorMcpFailure,
  type ThreadId,
  type ThreadWatchChangeFork,
  type ThreadWatchCursorFork,
} from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { continuationPending, workOf } from "../mcp/McpThreadWork.fork.ts";
import { MAX_WAIT_TIMEOUT_MS } from "../mcp/threadAccess.ts";
import { threadManagementFailureFork } from "../mcp/OrchestratorMcpService.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";

const MAX_RUN_ENDS = 50;
/** Background work ending, or a continuation starting, may publish no milestone; so re-read. */
const BACKGROUND_RECHECK = Duration.seconds(2);
/** The id prefix of thread watch notices; a run they start never pings thread watchers. */
export const WATCH_NOTICE_MESSAGE_PREFIX = "message:thread-watch:";

export type LoadShell = (
  threadId: ThreadId,
) => Effect.Effect<OrchestrationV2ThreadShell | null, OrchestratorMcpFailure>;

export interface ThreadChanges {
  readonly threadId: ThreadId;
  readonly cursor: ThreadWatchCursorFork;
  readonly changes: ReadonlyArray<ThreadWatchChangeFork>;
  /** The thread is deleted or no longer visible; its watches end. */
  readonly gone: boolean;
  /** Background work or a pending restart continuation holds it; only a re-read sees it settle. */
  readonly held: boolean;
}

const fromNotice = (run: OrchestrationV2Run) =>
  run.userMessageId.startsWith(WATCH_NOTICE_MESSAGE_PREFIX);

/** A queued notice a busy watcher's merged notice cancelled: it never ran, so it never ends. */
const superseded = (run: OrchestrationV2Run) => run.status === "cancelled" && fromNotice(run);

/**
 * The changes after `cursor`. A null cursor is the baseline: the current cursor, no changes, as
 * watching never replays history. `loadShell` owns the caller's visibility rules.
 */
export const changesSince = Effect.fn("ThreadChanges.changesSince")(function* (
  loadShell: LoadShell,
  threadId: ThreadId,
  cursor: ThreadWatchCursorFork | null,
) {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const shell = yield* loadShell(threadId);
  if (shell === null || shell.deletedAt !== null) {
    return {
      threadId,
      cursor: cursor ?? { runOrdinal: 0, openBelow: [], requestIds: [], quiet: false },
      changes: [],
      gone: true,
      held: false,
    } satisfies ThreadChanges;
  }
  const records = yield* threads
    .getProjectThreadRecords({ projectId: shell.projectId, threadId }, ["runs", "runtimeRequests"])
    .pipe(Effect.mapError(threadManagementFailureFork));
  const work = yield* workOf(threads, shell);
  const runs = records.runs.toSorted((a, b) => a.ordinal - b.ordinal);
  const pending = records.runtimeRequests
    .filter((request) => request.status === "pending")
    .map((request) => String(request.id));
  // A run a restart cut reads idle until its continuation run exists.
  const continuing = work.state === "idle" && (yield* continuationPending(threads, shell, 1));
  const idle = work.state === "idle" && !continuing;
  const held = work.state === "waiting_on_background" || continuing;

  // Newer runs can overtake a held queued run, so the cursor keeps the runs below its mark that
  // have not ended yet; they are few, as only active and queued runs stay open.
  const from = cursor?.runOrdinal ?? 0;
  const open = new Set(cursor?.openBelow ?? []);
  const unseen = runs.filter((run) => run.ordinal > from || open.has(run.ordinal));
  const newEnds = unseen.filter((run) => ThreadManagementService.isTerminalRunStatus(run.status));
  // Oldest first; the rest wait for the next answer. A baseline reports nothing, so takes all.
  const picked = cursor === null ? newEnds : newEnds.slice(0, MAX_RUN_ENDS);
  const firstLeft = newEnds[picked.length]?.ordinal;
  const runOrdinal = Math.max(
    from,
    firstLeft === undefined ? (runs.at(-1)?.ordinal ?? 0) : firstLeft - 1,
  );
  const openBelow = unseen
    .filter((run) => run.ordinal <= runOrdinal && !picked.includes(run))
    .map((run) => run.ordinal);
  const ended = picked.filter((run) => !superseded(run));
  // Only the newest end settles, and only when no work holds the thread and no end waits behind it.
  const settledOrdinal =
    idle && picked.length === newEnds.length ? ended.at(-1)?.ordinal : undefined;
  const next = { runOrdinal, openBelow, requestIds: pending, quiet: idle };
  if (cursor === null) {
    return {
      threadId,
      cursor: next,
      changes: [],
      gone: false,
      held,
    } satisfies ThreadChanges;
  }

  const changes: Array<ThreadWatchChangeFork> = ended.map((run) => ({
    kind: "run_ended",
    threadId,
    runId: run.id,
    runOrdinal: run.ordinal,
    status: run.status,
    settled: run.ordinal === settledOrdinal,
    ...(fromNotice(run) ? { fromWatchNotice: true as const } : {}),
  }));
  const asked = pending.filter((id) => !cursor.requestIds.includes(id));
  if (asked.length > 0) {
    changes.push({
      kind: "needs_input",
      threadId,
      runId: shell.activeRunId ?? shell.latestRunId,
      runOrdinal: null,
      status: "awaiting_response",
      requestIds: asked,
    });
  }
  // A run that ends on an idle thread reports quiet with its end; quiet is its own change only
  // when background work outlived the run.
  if (idle && !cursor.quiet && ended.length === 0) {
    const last = runs.findLast(
      (run) => run.ordinal <= runOrdinal && !openBelow.includes(run.ordinal),
    );
    changes.push({
      kind: "quiet",
      threadId,
      runId: last?.id ?? null,
      runOrdinal: last?.ordinal ?? null,
      status: "idle",
      ...(last !== undefined && fromNotice(last) ? { fromWatchNotice: true as const } : {}),
    });
  }
  return {
    threadId,
    cursor: next,
    changes,
    gone: false,
    held,
  } satisfies ThreadChanges;
});

export interface WatchEntry {
  readonly threadId: ThreadId;
  readonly cursor: ThreadWatchCursorFork | null;
}

const hasNews = (answer: ThreadChanges, entry: WatchEntry) =>
  answer.gone ||
  answer.changes.length > 0 ||
  entry.cursor === null ||
  JSON.stringify(answer.cursor) !== JSON.stringify(entry.cursor);

/**
 * Waits up to `timeoutMs` until any entry has news, then answers every entry, in order. Woken by
 * the threads' milestones; a held thread is re-read on an interval.
 */
export const waitForChanges = Effect.fn("ThreadChanges.waitForChanges")(function* (
  loadShell: LoadShell,
  entries: ReadonlyArray<WatchEntry>,
  timeoutMs: number,
) {
  const hub = yield* MilestoneHub.MilestoneHub;
  const read = Effect.forEach(entries, (entry) =>
    changesSince(loadShell, entry.threadId, entry.cursor),
  );
  return yield* Effect.scoped(
    Effect.gen(function* () {
      // Subscribed before the first read, so a milestone in between still wakes the wait.
      const milestones = yield* hub.subscribe({
        threadIds: [...new Set(entries.map((entry) => entry.threadId))],
        includeSubagentChildren: true,
      });
      const pull = yield* Stream.toPull(milestones);
      const waited = yield* Effect.gen(function* () {
        while (true) {
          const answers = yield* read;
          if (answers.some((answer, index) => hasNews(answer, entries[index]!))) return answers;
          const wake = Effect.ignore(pull);
          yield* answers.some((answer) => answer.held)
            ? Effect.race(wake, Effect.sleep(BACKGROUND_RECHECK))
            : wake;
        }
      }).pipe(Effect.timeoutOption(Duration.millis(Math.min(timeoutMs, MAX_WAIT_TIMEOUT_MS))));
      return Option.isSome(waited) ? waited.value : yield* read;
    }),
  );
});
