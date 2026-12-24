// Fork-owned (thread-watch): what changed on a thread since a watcher's cursor, read from the
// projection's durable runs and runtime requests, so a missed run end survives any outage.
// Stores nothing; a watch's owner keeps the cursor.
import type {
  OrchestrationV2ProviderFailure,
  OrchestrationV2Run,
  OrchestrationV2ThreadShell,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type ThreadWatchChangeFork,
  type ThreadWatchCursorFork,
  ThreadWatchKindFork,
} from "@t3tools/contracts/threadWatch.fork";
import {
  latestRootProviderFailure,
  usageLimitNoticeResetAt,
} from "@t3tools/shared/orchestrationV2ThreadError";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import {
  continuationPending,
  limitRecoveryOf,
  readStill,
  workOf,
} from "../mcp/McpThreadWork.fork.ts";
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

/** Kinds a caller that names none reads: all an older linked caller decodes. */
export const FIRST_KINDS: ReadonlyArray<ThreadWatchKindFork> = [
  "run_ended",
  "needs_input",
  "quiet",
];

/** The root's error: its provider failure on a failed run, its latest root error otherwise. */
const rootErrorOf = (
  run: OrchestrationV2Run,
  items: ReadonlyArray<OrchestrationV2TurnItem>,
): OrchestrationV2ProviderFailure | null =>
  run.status === "failed"
    ? latestRootProviderFailure(run, items)
    : (items.findLast(
        (item): item is Extract<OrchestrationV2TurnItem, { readonly type: "error" }> =>
          item.type === "error" && item.runId === run.id && item.nodeId === run.rootNodeId,
      )?.failure ?? null);

/** When a run that hit a usage limit may resume, or null when unknown; undefined for other ends. */
const limitResetOf = (
  run: OrchestrationV2Run,
  failure: OrchestrationV2ProviderFailure | null,
  shell: OrchestrationV2ThreadShell,
  recovery: Effect.Success<ReturnType<typeof limitRecoveryOf>>,
  nowMs: number,
) =>
  failure?.class !== "usage_limit"
    ? undefined
    : // A refused continuation's retry deadline is known only to the recovery candidate.
      ((recovery.resume?.latestRunId === run.id ? recovery.resume.usageLimitResetAt : null) ??
      usageLimitNoticeResetAt({
        runId: run.id,
        resetAt: failure.resetAt,
        stoppedAtMs: DateTime.toEpochMillis(run.completedAt ?? run.requestedAt),
        recovery: shell.limitRecovery,
        snoozedUntilMs:
          shell.snoozedUntil == null ? null : DateTime.toEpochMillis(shell.snoozedUntil),
        nowMs,
      }));

/** `limitResetOf` for one ended run, as a run-pinned wait reports it. */
export const runLimitResetAt = Effect.fn("ThreadChanges.runLimitResetAt")(function* (
  threads: ThreadManagementService.ThreadManagementService["Service"],
  shell: OrchestrationV2ThreadShell,
  runId: RunId,
) {
  const records = yield* threads
    .getProjectThreadRecords(
      { projectId: shell.projectId, threadId: shell.id },
      ["runs", "turnItems"],
      { runIds: [runId], turnItemTypes: ["error"], turnItemRunIds: [runId] },
    )
    .pipe(Effect.mapError(threadManagementFailureFork));
  const run = records.runs.find((candidate) => candidate.id === runId);
  if (run?.status !== "failed" && run?.status !== "interrupted") return undefined;
  return limitResetOf(
    run,
    rootErrorOf(run, records.turnItems as ReadonlyArray<OrchestrationV2TurnItem>),
    shell,
    yield* limitRecoveryOf(shell),
    yield* Clock.currentTimeMillis,
  );
});

/**
 * The changes after `cursor`, of `kinds` only. A null cursor is the baseline: no changes, and a
 * cursor past every run end, as watching never replays history; a question pending or a limit
 * still active is told on the first pass. `loadShell` owns the caller's visibility rules.
 */
export const changesSince = Effect.fn("ThreadChanges.changesSince")(function* (
  loadShell: LoadShell,
  threadId: ThreadId,
  cursor: ThreadWatchCursorFork | null,
  kinds: ReadonlyArray<ThreadWatchKindFork> = ThreadWatchKindFork.literals,
) {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const { value, still } = yield* readStill(
    threads,
    threadId,
    readChanges(threads, loadShell, threadId, cursor, kinds),
  );
  // A thread that never held still is read again on the next pass, from the same cursor.
  return still || cursor === null ? value : { ...value, cursor, changes: [], held: true };
});

const readChanges = Effect.fnUntraced(function* (
  threads: ThreadManagementService.ThreadManagementService["Service"],
  loadShell: LoadShell,
  threadId: ThreadId,
  cursor: ThreadWatchCursorFork | null,
  kinds: ReadonlyArray<ThreadWatchKindFork>,
) {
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
  const recovery = yield* limitRecoveryOf(shell);
  // Not `held`: a limit can last hours, and the resumed run's end wakes the wait.
  const resuming = work.state === "idle" && recovery.resume !== null;
  // A run a restart cut reads idle until its continuation run exists.
  const continuing =
    work.state === "idle" && !resuming && (yield* continuationPending(threads, shell, 1));
  const idle = work.state === "idle" && !continuing && !resuming;
  const held = work.state === "waiting_on_background" || continuing;
  const nowMs = yield* Clock.currentTimeMillis;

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
    // A limit still active is told on the first pass, with the end of the run it stopped.
    const limited = shell.lastErrorClass === "usage_limit" ? shell.latestRunId : null;
    const active = limited !== null && kinds.includes("usage_limited") && recovery.active;
    const stopped = active ? runs.find((run) => run.id === limited) : undefined;
    return {
      threadId,
      cursor: {
        ...next,
        requestIds: [],
        openBelow:
          stopped === undefined
            ? openBelow
            : [...openBelow, stopped.ordinal].toSorted((a, b) => a - b),
      },
      changes: [],
      gone: false,
      held,
    } satisfies ThreadChanges;
  }

  const erring = ended.filter((run) => run.status === "failed" || run.status === "interrupted");
  const { turnItems } =
    erring.length === 0
      ? { turnItems: [] }
      : yield* threads
          .getProjectThreadRecords({ projectId: shell.projectId, threadId }, ["turnItems"], {
            turnItemTypes: ["error"],
            turnItemRunIds: erring.map((run) => run.id),
          })
          .pipe(Effect.mapError(threadManagementFailureFork));
  const changes: Array<ThreadWatchChangeFork> = ended.flatMap(
    (run): Array<ThreadWatchChangeFork> => {
      const failure = erring.includes(run)
        ? rootErrorOf(run, turnItems as ReadonlyArray<OrchestrationV2TurnItem>)
        : null;
      const resetAt = limitResetOf(run, failure, shell, recovery, nowMs);
      const notice = fromNotice(run) ? { fromWatchNotice: true as const } : {};
      const end: ThreadWatchChangeFork = {
        kind: "run_ended",
        threadId,
        runId: run.id,
        runOrdinal: run.ordinal,
        status: run.status,
        settled: run.ordinal === settledOrdinal,
        ...(failure === null ? {} : { error: failure.message }),
        ...(resetAt === undefined ? {} : { resetAt }),
        ...notice,
      };
      if (resetAt === undefined) return [end];
      // Before the run end it caused, so a reader that stops at that end still hears of the limit.
      const limit: ThreadWatchChangeFork = {
        kind: "usage_limited",
        threadId,
        runId: run.id,
        runOrdinal: run.ordinal,
        status: run.status,
        resetAt,
        ...notice,
      };
      return [limit, end];
    },
  );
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
    // Filtered here, before any wait reads them as news.
    changes: changes.filter((change) => kinds.includes(change.kind)),
    gone: false,
    held,
  } satisfies ThreadChanges;
});

export interface WatchEntry {
  readonly threadId: ThreadId;
  readonly cursor: ThreadWatchCursorFork | null;
  readonly kinds?: ReadonlyArray<ThreadWatchKindFork> | undefined;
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
    changesSince(loadShell, entry.threadId, entry.cursor, entry.kinds),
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
