// Fork-owned thread watch contracts (thread-watch): a caller watches a thread and is pinged on
// every run end, input request, usage limit, and quiet, answered from the target's projection by
// cursor. Kinds and fields only grow, so an older client or peer keeps reading what it knows.
import * as Schema from "effect/Schema";

import { EnvironmentId, NonNegativeInt, RunId, ThreadId } from "./baseSchemas.ts";

export const ThreadWatchKindFork = Schema.Literals([
  "run_ended",
  "needs_input",
  "quiet",
  "usage_limited",
]);
export type ThreadWatchKindFork = typeof ThreadWatchKindFork.Type;

/** What a watcher was already told about one thread. */
export const ThreadWatchCursorFork = Schema.Struct({
  /** Every run up to this ordinal is reported, except those in `openBelow`. */
  runOrdinal: NonNegativeInt,
  /** Runs up to `runOrdinal` not ended yet: newer runs can overtake a held queued run. */
  openBelow: Schema.Array(NonNegativeInt),
  /** Pending runtime requests already reported. */
  requestIds: Schema.Array(Schema.String),
  /** Quiet already reported for the current idle state. */
  quiet: Schema.Boolean,
});
export type ThreadWatchCursorFork = typeof ThreadWatchCursorFork.Type;

export const ThreadWatchChangeFork = Schema.Struct({
  kind: ThreadWatchKindFork,
  threadId: ThreadId,
  runId: Schema.NullOr(RunId),
  runOrdinal: Schema.NullOr(NonNegativeInt),
  status: Schema.String,
  requestIds: Schema.optional(Schema.Array(Schema.String)),
  /**
   * On `run_ended`: the thread's work is done with this end, so no `quiet` follows it. Absent
   * from an older peer, which reads as not done.
   */
  settled: Schema.optional(Schema.Boolean),
  /** On a `failed` or `interrupted` `run_ended`: the run's error text, when it has one. */
  error: Schema.optional(Schema.String),
  /**
   * On `usage_limited`, and on a `run_ended` that hit one: when the thread may resume, or null
   * when unknown. Absent from other run ends.
   */
  resetAt: Schema.optional(Schema.NullOr(Schema.String)),
  /** The run a thread watch notice started, or quiet after one; thread watchers skip it. */
  fromWatchNotice: Schema.optional(Schema.Literal(true)),
});
export type ThreadWatchChangeFork = typeof ThreadWatchChangeFork.Type;

/** One `thread.watch` MCP event: a change an outside client's watch found. */
export const ThreadWatchEventFork = Schema.Struct({
  watchId: Schema.String,
  environmentId: Schema.NullOr(Schema.String),
  threadId: ThreadId,
  change: ThreadWatchChangeFork,
});
export type ThreadWatchEventFork = typeof ThreadWatchEventFork.Type;

const watchEvents = Schema.Array(ThreadWatchKindFork).check(Schema.isMinLength(1));

export const ThreadWatchInputFork = Schema.Struct({
  threadId: ThreadId,
  environmentId: Schema.optional(EnvironmentId),
  events: Schema.optional(watchEvents),
});
export type ThreadWatchInputFork = typeof ThreadWatchInputFork.Type;

export const ThreadWatchFork = Schema.Struct({
  watchId: Schema.String,
  threadId: ThreadId,
  environmentId: Schema.NullOr(Schema.String),
  events: Schema.Array(ThreadWatchKindFork),
  /** `active`, or `suspended` with why in `suspended`. */
  status: Schema.Literals(["active", "suspended"]),
  suspended: Schema.optional(Schema.String),
});
export type ThreadWatchFork = typeof ThreadWatchFork.Type;

export const ThreadWatchResultFork = Schema.Struct({
  ...ThreadWatchFork.fields,
  created: Schema.Boolean,
});
export type ThreadWatchResultFork = typeof ThreadWatchResultFork.Type;

/** `watchId`, or the watched `threadId`. */
export const ThreadUnwatchInputFork = Schema.Struct({
  watchId: Schema.optional(Schema.String),
  threadId: Schema.optional(ThreadId),
  environmentId: Schema.optional(EnvironmentId),
});
export type ThreadUnwatchInputFork = typeof ThreadUnwatchInputFork.Type;

export const ThreadWatchesResultFork = Schema.Struct({ watches: Schema.Array(ThreadWatchFork) });
export type ThreadWatchesResultFork = typeof ThreadWatchesResultFork.Type;

/** What a linked environment asks another with `t3_thread_changes`: one entry per watched thread. */
export const ThreadChangesInputFork = Schema.Struct({
  entries: Schema.Array(
    Schema.Struct({
      threadId: ThreadId,
      cursor: Schema.NullOr(ThreadWatchCursorFork),
      /** Kinds the caller reads; an older caller names none and gets only the first three. */
      kinds: Schema.optional(Schema.Array(ThreadWatchKindFork)),
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  timeoutMs: Schema.optional(NonNegativeInt.check(Schema.isLessThanOrEqualTo(45_000))),
});
export type ThreadChangesInputFork = typeof ThreadChangesInputFork.Type;

export const ThreadChangesResultFork = Schema.Struct({
  answers: Schema.Array(
    Schema.Struct({
      threadId: ThreadId,
      cursor: ThreadWatchCursorFork,
      changes: Schema.Array(ThreadWatchChangeFork),
      gone: Schema.Boolean,
    }),
  ),
});
export type ThreadChangesResultFork = typeof ThreadChangesResultFork.Type;
