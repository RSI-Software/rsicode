import type { OrchestrationV2DomainEvent } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import type * as SqlClient from "effect/sql/SqlClient";

// Every commit rewrites whole 4 KiB pages, about 30 of them however small the event. So the
// server commits less often and leaves rows alone that nobody reads to the second.

const THREAD_TOUCH_GAP_MS = 5_000;

const STREAMED: ReadonlySet<OrchestrationV2DomainEvent["type"]> = new Set([
  "node.updated",
  "message.updated",
  "turn-item.updated",
  "plan.updated",
  "provider-turn.updated",
]);

/** Work inside a run. Its thread's `updated_at` may lag; the run's own events still set it. */
export const isStreamedEventFork = (event: OrchestrationV2DomainEvent) => STREAMED.has(event.type);

/** Seven thread indexes hold `updated_at` or the payload, so each bump rewrites nine pages. */
export const threadTouchDueFork = (sql: SqlClient.SqlClient, updatedAt: string) =>
  sql`updated_at < ${DateTime.formatIso(
    DateTime.subtract(DateTime.makeUnsafe(updatedAt), { milliseconds: THREAD_TOUCH_GAP_MS }),
  )}`;

/** How long provider snapshots wait to share one commit; zero commits them as they arrive. */
export const CommitWindowMsFork = Context.Reference<number>(
  "t3/orchestration-v2/diskWrites/CommitWindowMsFork",
  { defaultValue: () => 0 },
);
/** The running server's window. Tests keep zero, since most run on a clock that stands still. */
export const layerCommitWindowFork = Layer.succeed(CommitWindowMsFork, 100);

/** Waits out the window; a user's command sends `hurry` to end it early. */
export const awaitCommitWindowFork = (windowMs: number, hurry: Queue.Dequeue<void>) =>
  windowMs === 0
    ? Effect.void
    : Queue.take(hurry).pipe(Effect.timeoutOption(windowMs), Effect.asVoid);
