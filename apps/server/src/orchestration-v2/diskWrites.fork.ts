import type { OrchestrationV2ProviderTurn } from "@t3tools/contracts/orchestrationV2";
import type { TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { ProviderAdapterEvent } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";

// SQLite writes whole pages, so a commit costs about the same for one event as for several.

/** How long a provider snapshot may wait to share a commit; zero commits it at once. */
export const CommitWindowMsFork = Context.Reference<number>(
  "t3/orchestration-v2/diskWrites/CommitWindowMsFork",
  { defaultValue: () => 0 },
);
/** The running server's window. Tests keep zero, since most run on a clock that stands still. */
export const layerCommitWindowFork = Layer.succeed(CommitWindowMsFork, 100);

interface ProviderTurnUpdate {
  readonly type: "provider_turn.updated";
  readonly providerTurn: { readonly id: string };
}
interface RunStream {
  readonly threadId: string;
}
/** Only a run's stream can share its turn's updates: they carry no thread, so the run names it. */
export const isRootTurnUpdate = (
  event: { readonly type: string },
  run: RunStream | undefined,
): event is ProviderTurnUpdate => run !== undefined && event.type === "provider_turn.updated";
let turnUpdates = 0;
/** Unique per update, so none replaces another: every counter decides which ones to store. */
export const rootTurnEntity = (event: ProviderTurnUpdate, run: RunStream) => ({
  key: `${event.type}:${event.providerTurn.id}:${++turnUpdates}`,
  threadId: run.threadId,
});

/**
 * Whether an event may join the shared commit; undefined leaves it to upstream's rules. Tool steps
 * do, overriding upstream's "Tool lifecycles commit as worker mutations" below the hook, as do newer
 * counters of a root turn stored as running. Its other updates commit alone: the first takes the
 * thread's command lock, and a command holding that lock waits for the shared commit.
 */
export const joinsCommitWindowFork = (
  event: ProviderAdapterEvent,
  rootTurn: Pick<OrchestrationV2ProviderTurn, "id" | "status"> | null,
  inheritedItems: ReadonlyMap<TurnItemId, unknown>,
): boolean | undefined => {
  if (event.type === "provider_turn.updated")
    return (
      event.providerTurn.id === rootTurn?.id &&
      event.providerTurn.status === "running" &&
      rootTurn.status === "running" &&
      event.providerTurn.tokenUsage !== undefined
    );
  const isToolStep =
    event.type === "node.updated"
      ? event.node.kind === "tool_call"
      : event.type === "turn_item.updated" &&
        event.turnItem.type !== "assistant_message" &&
        event.turnItem.type !== "reasoning" &&
        !inheritedItems.has(event.turnItem.id);
  return isToolStep || undefined;
};

interface QueuedJob {
  readonly queued: boolean;
  readonly queuedAt: number;
  readonly bytes: number;
  readonly stream: { readonly finishing: boolean };
}

/**
 * Holds the queued jobs so later ones can share their commit. The oldest job sets the deadline, so
 * time spent behind another commit counts. Nothing is held once a batch is full, or once a write,
 * a control event or the end of a stream needs a queued job committed first.
 * Untraced: it runs on every pass of the commit loop.
 */
export const awaitCommitWindowFork = Effect.fnUntraced(function* <Job extends QueuedJob>(
  windowMs: number,
  /** Offered for each queued job, waiting write and finishing stream. */
  wake: Queue.Dequeue<void>,
  pending: ReadonlySet<Job>,
  waitingWrites: ReadonlyMap<ReadonlySet<Job>, unknown>,
  maxEvents: number,
  maxBytes: number,
) {
  while (windowMs > 0) {
    const queued = Array.from(pending).filter((job) => job.queued);
    if (
      queued.length === 0 ||
      queued.length >= maxEvents ||
      queued.reduce((bytes, job) => bytes + job.bytes, 0) >= maxBytes ||
      queued.some((job) => job.stream.finishing) ||
      Array.from(waitingWrites.keys()).some((jobs) => queued.some((job) => jobs.has(job)))
    )
      return;
    const deadline = Math.min(...queued.map((job) => job.queuedAt)) + windowMs;
    const waitMs = deadline - (yield* Clock.currentTimeMillis);
    // A longer wait than the window means the clock was set back.
    if (waitMs <= 0 || waitMs > windowMs) return;
    yield* Queue.take(wake).pipe(Effect.timeoutOption(waitMs));
  }
});
