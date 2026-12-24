// Fork-owned (thread-watch): watches a caller keeps on threads, stored on the caller's machine.
// A follower answers them from the target's projection and queues one notice per watcher per
// pass, then commits the cursors: at least once, with stable ids so a replayed notice is one.
import {
  AuthSessionId,
  CommandId,
  type EnvironmentId,
  MessageId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  type ThreadWatchChangeFork,
  ThreadWatchCursorFork as CursorSchema,
  type ThreadWatchFork,
  ThreadWatchKindFork,
  type ThreadWatchKindFork as Kind,
  type ThreadWatchResultFork,
  type ThreadUnwatchInputFork,
  ThreadChangesInputFork,
  ThreadChangesResultFork,
} from "@t3tools/contracts/threadWatch.fork";
import * as Arr from "effect/Array";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { type McpInvocationScope, threadLinkFor } from "../mcp/McpInvocationContext.ts";
import { assertNotLinked } from "../mcp/linkOrigin.ts";
import {
  MAX_WAIT_TIMEOUT_MS,
  readCaller,
  threadNotFound,
  unavailable,
} from "../mcp/threadAccess.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { forkParked } from "../serverActivation.ts";
import {
  changesSince,
  FIRST_KINDS,
  type LoadShell,
  type ThreadChanges,
  waitForChanges,
  WATCH_NOTICE_MESSAGE_PREFIX,
} from "./ThreadChanges.fork.ts";
import * as Outbox from "./ThreadWatchOutbox.fork.ts";

/** Who is pinged: a thread by notice, or an outside client (its session) through the outbox. */
export type Watcher =
  | { readonly kind: "thread"; readonly id: ThreadId }
  | { readonly kind: "client"; readonly id: string };

const ERROR_BACKOFF = Duration.seconds(5);
const MAX_LINK_BACKOFF = Duration.minutes(5);
const MAX_ENTRIES_PER_CALL = 100;

type Answer = Pick<ThreadChanges, "cursor" | "changes" | "gone">;

interface Row {
  readonly id: string;
  readonly watcher_kind: string;
  readonly watcher_id: string;
  /** Empty for this environment, so the table's UNIQUE constraint covers local watches. */
  readonly target_environment_id: string;
  readonly thread_id: string;
  readonly events_json: string;
  readonly cursor_json: string;
  readonly suspended: string | null;
  /** Bumped when the orchestrator confirms it rejected this watch's notice id, for a fresh one. */
  readonly attempt: number;
  readonly updated_at: string;
}

const decodeCursor = Schema.decodeUnknownSync(Schema.fromJsonString(CursorSchema));
const EventsJson = Schema.fromJsonString(Schema.Array(ThreadWatchKindFork));
const decodeEvents = Schema.decodeUnknownSync(EventsJson);
const encodeEvents = Schema.encodeSync(EventsJson);
const encodeCursor = Schema.encodeSync(Schema.fromJsonString(CursorSchema));

/** FNV-1a, twice: a short stable key for one pass's notice; ids, not security. */
const passKey = (parts: ReadonlyArray<string>) => {
  const text = parts.join("\u0000");
  return [0x811c9dc5, 0x01000193 ^ 0x9e3779b9]
    .map((seed) => {
      let hash = seed;
      for (let index = 0; index < text.length; index++) {
        hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
      }
      return hash.toString(16).padStart(8, "0");
    })
    .join("");
};

const toWatch = (row: Row): ThreadWatchFork => ({
  watchId: row.id,
  threadId: ThreadId.make(row.thread_id),
  environmentId: row.target_environment_id || null,
  events: decodeEvents(row.events_json),
  status: row.suspended === null ? "active" : "suspended",
  ...(row.suspended === null ? {} : { suspended: row.suspended }),
});

const linkBackoff = (failures: number) =>
  Duration.min(Duration.times(ERROR_BACKOFF, 2 ** Math.min(failures - 1, 10)), MAX_LINK_BACKOFF);

const notFound = "The thread was not found.";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

/** Thread watchers skip run ends and quiet a watch notice caused, so two watchers never loop. */
const loops = (change: ThreadWatchChangeFork) =>
  change.fromWatchNotice === true && change.kind !== "needs_input";

const describe = (change: ThreadWatchChangeFork, where: string) => {
  switch (change.kind) {
    case "run_ended":
      return `run ${change.runOrdinal} ended: ${change.status}${change.error === undefined ? "" : ` (${change.error.replace(/\s+/g, " ").slice(0, 200)})`}${change.settled === true ? ", settled" : ""}`;
    case "needs_input":
      return `needs input: answer a question with t3_pending_request action read, then respond, threadId ${change.threadId}${where}; an approval waits for the user in that thread`;
    case "usage_limited":
      return `hit a usage limit${change.resetAt == null ? "" : `, resets ${change.resetAt}`}`;
    case "quiet":
      return "is quiet: its background work ended";
  }
};

const outcomeOf = (changes: ReadonlyArray<ThreadWatchChangeFork>) => {
  const statuses = changes.filter((c) => c.kind === "run_ended").map((c) => c.status);
  if (statuses.includes("failed")) return "failed" as const;
  if (statuses.length > 0 && statuses.every((status) => status === "completed"))
    return "completed" as const;
  if (statuses.some((status) => status === "cancelled" || status === "interrupted"))
    return "cancelled" as const;
  return "unknown" as const;
};

export class ThreadWatchServiceFork extends Context.Service<
  ThreadWatchServiceFork,
  {
    readonly watch: (
      watcher: Watcher,
      input: {
        readonly threadId: ThreadId;
        readonly environmentId?: EnvironmentId | undefined;
        readonly events?: ReadonlyArray<Kind> | undefined;
      },
      /** The caller's own access, checked against the thread it watches. */
    ) => Effect.Effect<
      ThreadWatchResultFork,
      OrchestratorMcpFailure,
      McpInvocationContext.McpInvocationContext
    >;
    readonly unwatch: (
      watcher: Watcher,
      input: ThreadUnwatchInputFork,
    ) => Effect.Effect<{ readonly removed: boolean }, OrchestratorMcpFailure>;
    readonly list: (
      watcher: Watcher,
    ) => Effect.Effect<
      { readonly watches: ReadonlyArray<ThreadWatchFork> },
      OrchestratorMcpFailure
    >;
    /** On the watched machine: what changed since each cursor, waiting up to `timeoutMs`. */
    readonly changes: (
      input: ThreadChangesInputFork,
    ) => Effect.Effect<ThreadChangesResultFork, OrchestratorMcpFailure>;
  }
>()("t3/threadWatch/ThreadWatchService.fork/ThreadWatchServiceFork") {}

/** What a linked environment's watch follower asks the watched one. */
export const ThreadChangesToolFork = Tool.make("t3_thread_changes", {
  description:
    "For a linked environment's thread watches: waits up to `timeoutMs` until any entry's thread changed since its cursor, then answers every entry. A null cursor answers the current cursor and no changes.",
  parameters: ThreadChangesInputFork,
  success: ThreadChangesResultFork,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ThreadWatchServiceFork,
  ],
})
  .annotate(Tool.Title, "Thread changes")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.linkedCallersOnly);

/** How an older peer, or a stock upstream one, refuses the tool it does not have. */
const refusesThreadChanges = (failure: { readonly code: string; readonly message: string }) =>
  failure.code === "invalid_request" &&
  failure.message.includes(`Tool '${ThreadChangesToolFork.name}' not found`);

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const environmentId = yield* (yield* ServerEnvironment.ServerEnvironmentIdentity)
    .getEnvironmentId;
  const context = yield* Effect.context<
    | ProjectionStore.ProjectionStoreV2
    | ThreadManagementService.ThreadManagementService
    | MilestoneHub.MilestoneHub
    | SqlClient.SqlClient
    | PeerLinks.PeerLinks
  >();
  const random = yield* SecureRandom.SecureRandom;
  const outboxSignal = yield* Outbox.OutboxSignal;
  const sessions = yield* Effect.serviceOption(SessionStore.SessionStore);
  const sessionFollowers = yield* FiberMap.make<string, void, never>();
  const wake = yield* Queue.sliding<void>(1);
  /** Starts a follower for a linked environment that has none. */
  const remoteWake = yield* Queue.sliding<void>(1);
  /** Restarts one linked environment's follower, so a watch added or removed there takes effect. */
  const targetWakes = new Map<string, Queue.Queue<void>>();
  const wakeTarget = Effect.fn("ThreadWatch.wakeTarget")(function* (target: string) {
    if (target === "") return yield* Queue.offer(wake, undefined);
    const own = targetWakes.get(target);
    if (own !== undefined) yield* Queue.offer(own, undefined);
    yield* Queue.offer(remoteWake, undefined);
  });
  const forwarding = yield* PeerForwarding.PeerForwarding;
  const links = yield* PeerLinks.PeerLinks;
  const passes = yield* Semaphore.make(1);
  const run = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(
      Effect.tapError((error) => Effect.logWarning("thread watch store failed", error)),
      Effect.mapError(unavailable),
    );

  const loadShell: LoadShell = (threadId) =>
    threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
  const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const rowsOf = (watcher: Watcher) =>
    run(sql<Row>`SELECT * FROM fork_thread_watches
      WHERE watcher_kind = ${watcher.kind} AND watcher_id = ${watcher.id} ORDER BY created_at`);
  // This environment's threads; a linked environment's are `rowsAt` it.
  const localRows = run(sql<Row>`SELECT * FROM fork_thread_watches
    WHERE target_environment_id = '' AND suspended IS NULL ORDER BY created_at`);
  const remoteTargets = run(sql<{ target: string }>`SELECT target_environment_id AS target
    FROM fork_thread_watches WHERE target_environment_id != ''
    GROUP BY target_environment_id ORDER BY MIN(created_at)`);
  const rowsAt = (target: string) =>
    run(sql<Row>`SELECT * FROM fork_thread_watches
      WHERE target_environment_id = ${target} ORDER BY created_at`);
  const remove = (ids: ReadonlyArray<string>) =>
    ids.length === 0
      ? Effect.void
      : run(sql`DELETE FROM fork_thread_watches WHERE ${sql.in("id", ids)}`);

  // The server reaches a link for its own followers with no request behind it, so it calls as no
  // thread at the narrowest modes, as RemoteDelegation's followScope calls as the parent
  // (peer/RemoteDelegation.ts); the link's own access still bounds it there.
  const linkScope: McpInvocationScope = {
    environmentId,
    requestNamespace: "thread-watch",
    thread: undefined,
    client: undefined,
    capabilities: new Set(["orchestration"]),
    issuedAt: 0,
  };
  const askTarget = (
    target: string,
    entries: ThreadChangesInputFork["entries"],
    timeoutMs: number,
  ) =>
    forwarding.call(linkScope, ThreadChangesToolFork, target as EnvironmentId, {
      // Per entry: an older target refuses unknown top-level arguments but ignores nested ones.
      entries: entries.map((entry) => ({ ...entry, kinds: ThreadWatchKindFork.literals })),
      timeoutMs,
    });
  const unsupportedOn = (target: string) =>
    links.get(target as EnvironmentId).pipe(
      Effect.map((link) => `unsupported on ${Option.isSome(link) ? link.value.label : target}`),
      Effect.orElseSucceed(() => `unsupported on ${target}`),
    );

  const remoteBaseline = (target: string, threadId: ThreadId) =>
    askTarget(target, [{ threadId, cursor: null }], 0).pipe(
      Effect.map(({ answers }) => answers[0]!),
      Effect.catchIf(refusesThreadChanges, () =>
        unsupportedOn(target).pipe(
          Effect.flatMap((reason) =>
            Effect.fail(invalid(`Watching threads is ${reason}; it needs a newer T3 Code there.`)),
          ),
        ),
      ),
    );

  const suspendReason = (target: string, error: OrchestratorMcpFailure) =>
    refusesThreadChanges(error)
      ? unsupportedOn(target)
      : Effect.succeed(
          error.message === PeerForwarding.linkedEnvironmentsOff.message
            ? "links turned off here"
            : error.code === "orchestration_error"
              ? "link down"
              : "link expired or removed",
        );

  /** One answer from a linked environment for its watches: delivered, or the watches suspended. */
  const remotePass = Effect.fn("ThreadWatch.remotePass")(function* (
    target: string,
    timeoutMs: number,
  ) {
    const rows = yield* rowsAt(target);
    if (rows.length === 0) return "empty" as const;
    const failed = yield* Effect.forEach(
      Arr.chunksOf(rows, MAX_ENTRIES_PER_CALL),
      (batch) =>
        askTarget(target, entriesOf(batch), timeoutMs).pipe(
          Effect.asSome,
          Effect.catch((error: OrchestratorMcpFailure) =>
            Effect.gen(function* () {
              const reason = yield* suspendReason(target, error);
              yield* Effect.logWarning("thread watch link failed", { target, reason });
              yield* run(sql`UPDATE fork_thread_watches SET suspended = ${reason}
                  WHERE ${sql.in(
                    "id",
                    batch.map((row) => row.id),
                  )}`);
              return Option.none();
            }),
          ),
          Effect.flatMap((answered) =>
            Option.isNone(answered)
              ? Effect.succeed(true)
              : passes.withPermits(1)(
                  Effect.gen(function* () {
                    const resumed = batch.filter((row) => row.suspended !== null);
                    if (resumed.length > 0) {
                      yield* run(sql`UPDATE fork_thread_watches SET suspended = NULL
                          WHERE ${sql.in(
                            "id",
                            resumed.map((row) => row.id),
                          )}`);
                    }
                    return yield* deliver(batch, answered.value.answers);
                  }),
                ),
          ),
        ),
      { concurrency: "unbounded" },
    );
    return failed.includes(true) ? ("failed" as const) : ("answered" as const);
  });

  const targetOf = (requested: EnvironmentId | undefined): string =>
    requested === undefined || requested === environmentId ? "" : requested;

  const watch: ThreadWatchServiceFork["Service"]["watch"] = Effect.fn("ThreadWatch.watch")(
    function* (watcher, input) {
      const target = targetOf(input.environmentId);
      // The caller must be able to read the thread it watches.
      const caller = yield* readCaller().pipe(Effect.provide(context));
      if (target !== "") {
        if (caller.scope.linkedEnvironments === false)
          return yield* PeerForwarding.linkedEnvironmentsOff;
        yield* assertNotLinked(caller, "watch threads in linked environments");
      }
      if (target === "" && watcher.kind === "thread" && watcher.id === input.threadId)
        return yield* invalid("A thread cannot watch itself.");
      const events = input.events === undefined ? null : [...new Set(input.events)];
      const existingWatch = Effect.gen(function* () {
        const existing = (yield* rowsOf(watcher)).find(
          (row) => row.thread_id === input.threadId && row.target_environment_id === target,
        );
        if (existing === undefined) return undefined;
        // Omitted `events` means all, on a re-watch too, so an older watch takes up new kinds.
        const updated = encodeEvents(events ?? ThreadWatchKindFork.literals);
        if (updated !== existing.events_json) {
          yield* run(sql`UPDATE fork_thread_watches SET events_json = ${updated}, updated_at = ${yield* now}
            WHERE id = ${existing.id}`);
        }
        return { ...toWatch({ ...existing, events_json: updated }), created: false };
      });
      // Read outside the lock, as a linked baseline waits on the link. A local thread is read
      // first, so a deleted one's old watch is never handed back.
      const local =
        target === ""
          ? yield* changesSince(loadShell, input.threadId, null).pipe(Effect.provide(context))
          : undefined;
      if (local?.gone === true) {
        return yield* threadNotFound(threads, caller.scope, input.threadId, notFound).pipe(
          Effect.provide(context),
        );
      }
      const found = yield* passes.withPermits(1)(existingWatch);
      if (found !== undefined) return found;
      const baseline = local ?? (yield* remoteBaseline(target, input.threadId));
      if (baseline.gone) {
        return yield* new OrchestratorMcpFailure({ code: "thread_not_found", message: notFound });
      }
      const at = yield* now;
      const row: Row = {
        id: `watch:${yield* random.uuidV4()}`,
        watcher_kind: watcher.kind,
        watcher_id: watcher.id,
        target_environment_id: target,
        thread_id: input.threadId,
        events_json: encodeEvents(events ?? ThreadWatchKindFork.literals),
        cursor_json: encodeCursor(baseline.cursor),
        suspended: null,
        attempt: 0,
        updated_at: at,
      };
      const raced = yield* passes.withPermits(1)(
        Effect.gen(function* () {
          const raced = yield* existingWatch;
          if (raced !== undefined) return raced;
          yield* run(sql`INSERT INTO fork_thread_watches
            (id, watcher_kind, watcher_id, target_environment_id, thread_id, events_json, cursor_json, suspended, created_at, updated_at)
            VALUES (${row.id}, ${row.watcher_kind}, ${row.watcher_id}, ${target}, ${row.thread_id},
              ${row.events_json}, ${row.cursor_json}, NULL, ${at}, ${at})`);
          return undefined;
        }),
      );
      if (raced !== undefined) return raced;
      if (watcher.kind === "client") yield* followSession(watcher.id);
      yield* wakeTarget(target);
      return { ...toWatch(row), created: true };
    },
  );

  const unwatch: ThreadWatchServiceFork["Service"]["unwatch"] = Effect.fn("ThreadWatch.unwatch")(
    function* (watcher, input) {
      if ((input.watchId === undefined) === (input.threadId === undefined)) {
        return yield* invalid("Pass watchId, or the threadId you watch; not both.");
      }
      const target = targetOf(input.environmentId);
      const removed = yield* passes.withPermits(1)(
        Effect.gen(function* () {
          const removed = (yield* rowsOf(watcher)).filter((row) =>
            input.watchId !== undefined
              ? row.id === input.watchId
              : row.thread_id === input.threadId && row.target_environment_id === target,
          );
          yield* remove(removed.map((row) => row.id));
          return removed;
        }),
      );
      for (const where of new Set(removed.map((row) => row.target_environment_id))) {
        yield* wakeTarget(where);
      }
      return { removed: removed.length > 0 };
    },
  );

  const noticeText = (
    items: ReadonlyArray<{
      row: Row;
      changes: ReadonlyArray<ThreadWatchChangeFork>;
      gone: boolean;
    }>,
  ) =>
    items
      .map(({ row, changes, gone }) => {
        const there = row.target_environment_id || null;
        const link = threadLinkFor(
          { environmentId: (there ?? environmentId) as EnvironmentId, client: undefined },
          ThreadId.make(row.thread_id),
        );
        const where = there === null ? "" : ` environmentId ${there}`;
        const what = gone
          ? ["was deleted; this watch ended"]
          : changes.map((change) => describe(change, where));
        return `Watched thread ${link}${there === null ? "" : ` in linked environment ${there}`} ${what.join("; ")}. Read it with t3_thread_read threadId ${row.thread_id}${where}. Stop with t3_thread_unwatch watchId ${row.id}.`;
      })
      .join("\n");

  /** Drops watches whose thread is gone and stores each answered cursor. */
  const commit = Effect.fn("ThreadWatch.commit")(function* (
    group: ReadonlyArray<{ row: Row; answer: Answer }>,
  ) {
    const at = yield* now;
    yield* remove(group.filter(({ answer }) => answer.gone).map(({ row }) => row.id));
    for (const { row, answer } of group) {
      const cursor = encodeCursor(answer.cursor);
      if (answer.gone || cursor === row.cursor_json) continue;
      yield* run(sql`UPDATE fork_thread_watches SET cursor_json = ${cursor}, updated_at = ${at}
        WHERE id = ${row.id}`);
    }
  });

  const wanted = ({ row, answer }: { row: Row; answer: Answer }) => {
    const events = decodeEvents(row.events_json);
    return answer.changes.filter((change) => events.includes(change.kind));
  };

  /**
   * Queues one watcher's notice, then commits each answered cursor. Runs under `passes`, so the
   * rows it rechecks here are the ones unwatch, revocation and watch leave.
   */
  const deliverGroup = Effect.fn("ThreadWatch.deliverGroup")(function* (
    asked: ReadonlyArray<{ row: Row; answer: Answer }>,
  ) {
    const live = new Map(
      (yield* run(
        sql<Row>`SELECT * FROM fork_thread_watches WHERE ${sql.in(
          "id",
          asked.map(({ row }) => row.id),
        )}`,
      )).map((row) => [row.id, row]),
    );
    // A watch removed since the read gets nothing; an answer to an older cursor is stale.
    const group = asked.flatMap(({ row, answer }) => {
      const current = live.get(row.id);
      return current === undefined || current.cursor_json !== row.cursor_json
        ? []
        : [{ row: current, answer }];
    });
    if (group.length === 0) return;
    const { watcher_kind: kind, watcher_id: watcherId } = group[0]!.row;
    if (kind === "client") {
      // The events and the cursor that covers them commit together, so a crash repeats neither.
      // The thread-watcher loop guard is not a client's concern.
      const events = group.flatMap((item) =>
        wanted(item).map((change) => ({
          watchId: item.row.id,
          environmentId: item.row.target_environment_id || null,
          threadId: ThreadId.make(item.row.thread_id),
          change,
        })),
      );
      yield* run(
        sql
          .withTransaction(Outbox.append(watcherId, events).pipe(Effect.andThen(commit(group))))
          .pipe(Effect.provide(context)),
      );
      // Only once committed, so a woken stream reads what woke it.
      if (events.length > 0) yield* outboxSignal.notify(watcherId);
      return;
    }
    const watcher = yield* loadShell(ThreadId.make(watcherId));
    if (watcher === null || watcher.deletedAt !== null || watcher.archivedAt !== null) {
      return yield* remove(group.map(({ row }) => row.id));
    }
    const items = group
      .map((item) => ({
        row: item.row,
        gone: item.answer.gone,
        changes: wanted(item).filter((change) => !loops(change)),
      }))
      .filter((item) => item.gone || item.changes.length > 0);
    if (items.length > 0) yield* notify(watcherId, group, items);
    yield* commit(group);
  });

  /**
   * Queues one notice for the watcher. Notices still queued behind its busy turn fold into it:
   * the new one is queued first, then they are cancelled, so a crash between repeats, never drops.
   */
  const notify = Effect.fn("ThreadWatch.notify")(function* (
    watcherId: string,
    group: ReadonlyArray<{ row: Row; answer: Answer }>,
    items: ReadonlyArray<{
      row: Row;
      changes: ReadonlyArray<ThreadWatchChangeFork>;
      gone: boolean;
    }>,
  ) {
    const threadId = ThreadId.make(watcherId);
    // From both cursors: a replay of this batch is one notice, and a later batch a new one.
    const key = passKey(
      group.flatMap(({ row, answer }) => [
        row.id,
        row.updated_at,
        row.cursor_json,
        encodeCursor(answer.cursor),
        String(row.attempt),
      ]),
    );
    const messageId = MessageId.make(`${WATCH_NOTICE_MESSAGE_PREFIX}${watcherId}:${key}`);
    const { runs } = yield* threads
      .getThreadRecords(threadId, ["runs"], { runStatuses: ["queued"] })
      .pipe(Effect.mapError(unavailable));
    const earlier = runs.filter(
      (run) =>
        run.status === "queued" &&
        run.userMessageId !== messageId &&
        run.userMessageId.startsWith(`${WATCH_NOTICE_MESSAGE_PREFIX}${watcherId}:`),
    );
    const { messages } =
      earlier.length === 0
        ? { messages: [] }
        : yield* threads
            .getThreadRecords(threadId, ["messages"], {
              messageIds: earlier.map((run) => run.userMessageId),
              messageRoles: ["user"],
            })
            .pipe(Effect.mapError(unavailable));
    const folded = earlier.flatMap((run) =>
      messages.filter((message) => message.id === run.userMessageId),
    );
    const changes = items.flatMap((item) => item.changes);
    const outcomes = [
      ...folded.flatMap((message) => message.notification?.outcome ?? []),
      outcomeOf(changes),
    ];
    const kinds = [...new Set(changes.map((change) => change.kind))].join(", ") || "deleted";
    const receipt = yield* threads
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`server:thread-watch:${watcherId}:${key}`),
        threadId,
        messageId,
        text: [...folded.map((message) => message.text), noticeText(items)].join("\n"),
        notification: {
          source: { kind: "system" },
          outcome: outcomes.includes("failed")
            ? "failed"
            : outcomes.every((outcome) => outcome === "completed")
              ? "completed"
              : outcomeOf(changes),
          summary: [
            ...folded.flatMap((message) => message.notification?.summary ?? []),
            `Watched thread: ${kinds}`,
          ].join("; "),
        },
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      })
      .pipe(
        // A replay of a rejection is final for that id; the next pass retries under a new one.
        Effect.tapErrorTag("OrchestratorCommandPreviouslyRejectedError", () =>
          run(sql`UPDATE fork_thread_watches SET attempt = attempt + 1
            WHERE ${sql.in(
              "id",
              group.map(({ row }) => row.id),
            )}`),
        ),
        Effect.mapError(unavailable),
      );
    // A replayed id was queued before, maybe before the notices now queued took it in.
    if (receipt.replayed === true) return;
    // A notice that started meanwhile refuses the cancel; the new one repeats it, which is allowed.
    yield* Effect.forEach(
      earlier,
      (run) =>
        threads
          .dispatch({
            type: "queued-run.cancel",
            commandId: CommandId.make(`server:thread-watch:${watcherId}:${key}:${run.id}`),
            threadId,
            runId: run.id,
          })
          .pipe(Effect.ignore),
      { discard: true },
    );
  });

  /** Delivers each watcher's group on its own; true when any failed, to retry after a pause. */
  const deliver = Effect.fn("ThreadWatch.deliver")(function* (
    rows: ReadonlyArray<Row>,
    answers: ReadonlyArray<Answer>,
  ) {
    const byWatcher = new Map<string, Array<{ row: Row; answer: Answer }>>();
    rows.forEach((row, index) => {
      const key = `${row.watcher_kind}\u0000${row.watcher_id}`;
      const group = byWatcher.get(key) ?? [];
      group.push({ row, answer: answers[index]! });
      byWatcher.set(key, group);
    });
    let failed = false;
    for (const group of byWatcher.values()) {
      yield* deliverGroup(group).pipe(
        Effect.catch((error) => {
          failed = true;
          return Effect.logWarning("thread watch delivery failed", {
            watcher: group[0]!.row.watcher_id,
            error,
          });
        }),
      );
    }
    return failed;
  });

  const entriesOf = (rows: ReadonlyArray<Row>) =>
    rows.map((row) => ({
      threadId: ThreadId.make(row.thread_id),
      cursor: decodeCursor(row.cursor_json),
    }));

  const deliverLocal = passes.withPermits(1)(
    Effect.gen(function* () {
      const rows = yield* localRows;
      const answers = yield* Effect.forEach(entriesOf(rows), (entry) =>
        changesSince(loadShell, entry.threadId, entry.cursor),
      ).pipe(Effect.provide(context));
      return yield* deliver(rows, answers);
    }),
  );

  const deliverNow = Effect.gen(function* () {
    yield* deliverLocal;
    for (const { target } of yield* remoteTargets) yield* remotePass(target, 0);
  });

  const keepFollowing =
    (label: string) =>
    <A, E>(effect: Effect.Effect<A, E>) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(label, cause).pipe(Effect.andThen(Effect.sleep(ERROR_BACKOFF))),
        ),
        Effect.forever,
      );

  // One follower for this environment: waits on every local watch at once, then delivers from a
  // fresh read. A watch added or removed starts the wait over.
  const followLocal = Effect.gen(function* () {
    const rows = yield* localRows;
    if (rows.length === 0) return yield* Queue.take(wake);
    const answered = yield* Effect.raceFirst(
      waitForChanges(loadShell, entriesOf(rows), MAX_WAIT_TIMEOUT_MS).pipe(
        Effect.provide(context),
        Effect.as(true),
      ),
      Queue.take(wake).pipe(Effect.as(false)),
    );
    if (answered && (yield* deliverLocal)) yield* Effect.sleep(ERROR_BACKOFF);
  }).pipe(keepFollowing("thread watch follower failed"));

  // One follower per linked environment, long-polling it through the link; a watch added or
  // removed there restarts only that one, which resumes from its stored cursors.
  const followTarget = Effect.fn("ThreadWatch.followTarget")(function* (
    target: string,
    own: Queue.Queue<void>,
  ) {
    let failures = 0;
    while (true) {
      const outcome = yield* Effect.raceFirst(
        remotePass(target, MAX_WAIT_TIMEOUT_MS).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("thread watch link follower failed", cause).pipe(
              Effect.as("failed" as const),
            ),
          ),
        ),
        Queue.take(own).pipe(Effect.as("woken" as const)),
      );
      if (outcome === "empty") {
        targetWakes.delete(target);
        // A watch added since the read found none would have woken only this follower.
        if ((yield* rowsAt(target)).length > 0) yield* Queue.offer(remoteWake, undefined);
        return;
      }
      if (outcome === "woken") continue;
      failures = outcome === "failed" ? failures + 1 : 0;
      if (failures > 0)
        yield* Effect.raceFirst(Effect.sleep(linkBackoff(failures)), Queue.take(own));
    }
  });
  // Starts a follower for each linked environment that has watches and none yet.
  const followRemote = Effect.gen(function* () {
    for (const { target } of yield* remoteTargets) {
      if (targetWakes.has(target)) continue;
      const own = yield* Queue.sliding<void>(1);
      targetWakes.set(target, own);
      yield* Effect.forkChild(followTarget(target, own));
    }
    yield* Queue.take(remoteWake);
  }).pipe(keepFollowing("thread watch link follower failed"));

  const follow = Effect.all([followLocal, followRemote], { concurrency: "unbounded" });

  /** Follows each outside client's session, from stored watches on, and drops what it left once it ends. */
  const untilRevoked = (sessionId: string) =>
    Option.isNone(sessions)
      ? Effect.void
      : sessions.value.awaitInvalidation(AuthSessionId.make(sessionId)).pipe(
          Effect.andThen(
            passes.withPermits(1)(run(Outbox.dropClient(sessionId).pipe(Effect.provide(context)))),
          ),
          Effect.andThen(wakeTarget("")),
          Effect.catchCause((cause) =>
            Effect.logWarning("thread watch session follower failed", cause),
          ),
        );
  const followSession = (sessionId: string) =>
    FiberMap.run(sessionFollowers, sessionId, { onlyIfMissing: true })(
      untilRevoked(sessionId),
    ).pipe(Effect.asVoid);
  const revocations = run(Outbox.storedClients().pipe(Effect.provide(context))).pipe(
    Effect.flatMap((ids) => Effect.forEach(ids, followSession, { discard: true })),
  );

  const list: ThreadWatchServiceFork["Service"]["list"] = Effect.fn("ThreadWatch.list")(
    function* (watcher) {
      return { watches: (yield* rowsOf(watcher)).map(toWatch) };
    },
  );

  const changes: ThreadWatchServiceFork["Service"]["changes"] = Effect.fn("ThreadWatch.changes")(
    function* (input) {
      const entries = input.entries.map((entry) => ({
        ...entry,
        kinds: entry.kinds ?? FIRST_KINDS,
      }));
      const answers = yield* waitForChanges(loadShell, entries, input.timeoutMs ?? 0).pipe(
        Effect.provide(context),
      );
      return { answers };
    },
  );

  return {
    service: ThreadWatchServiceFork.of({ watch, unwatch, list, changes }),
    /** One delivery pass now, without waiting, for tests. The follower runs the same pass. */
    deliverNow,
    follow,
    revocations,
    /** Until every followed session ended and dropped what it left. */
    sessionsEnded: FiberMap.awaitEmpty(sessionFollowers),
  };
});

export const layer = Layer.effect(
  ThreadWatchServiceFork,
  Effect.gen(function* () {
    const { service, follow, revocations } = yield* make;
    // Parked until the server activates, as RemoteDelegation's followers are.
    yield* forkParked(follow);
    yield* forkParked(revocations);
    return service;
  }),
  // Shared with the `thread.watch` event, which McpHttpServer registers beside this service.
).pipe(Layer.provideMerge(Outbox.layerSignal), Layer.provide(ProjectionStore.layer));
