import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import type { NodeId, ProviderThreadId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

export interface SubagentOwnerGuardFork {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly transfer?: {
    readonly subagentId: NodeId;
    readonly parentProviderThreadId: ProviderThreadId;
  };
}

function ownershipTargetFork(event: OrchestrationV2DomainEvent, guard: SubagentOwnerGuardFork) {
  const subagentId =
    event.type === "subagent.updated"
      ? event.payload.id
      : event.type === "node.updated" && event.payload.kind === "subagent"
        ? event.payload.id
        : event.type === "turn-item.updated" && event.payload.type === "subagent"
          ? event.payload.subagentId
          : null;
  // Nested artifacts may name a null-owned row; also check the child thread containing them.
  const childThreadId =
    event.threadId !== guard.threadId &&
    (event.type === "subagent.updated" ||
      event.type === "thread.model-selection-updated" ||
      event.type === "node.updated" ||
      event.type === "turn-item.updated" ||
      event.type === "message.updated" ||
      event.type === "plan.updated" ||
      event.type === "runtime-request.updated" ||
      event.type === "provider-turn.updated" ||
      event.type === "provider-thread.updated")
      ? event.threadId
      : null;
  return subagentId === null && childThreadId === null ? null : { subagentId, childThreadId };
}

export function prepareUnfencedProgressFork<A>(
  prepare: A,
  event: OrchestrationV2DomainEvent | undefined,
  guard: SubagentOwnerGuardFork | undefined,
): A | undefined {
  // The progress batch skips normalization; fenced writes need the transaction below instead.
  return event && isFencedWriteFork([event], guard) ? undefined : prepare;
}

/** Fenced events read their stored owner first, so they can't join a prepared batch unfiltered. */
export function isFencedWriteFork(
  events: ReadonlyArray<OrchestrationV2DomainEvent>,
  guard: SubagentOwnerGuardFork | undefined,
): boolean {
  return guard !== undefined && events.some((event) => ownershipTargetFork(event, guard) !== null);
}

// Run inside EventSink's write transaction: subscriber-local routing can lag
// a handoff that another subscriber has already committed.
const filterSubagentEventsByOwnershipFork = Effect.fn("EventSink.guardSubagentOwnershipFork")(
  function* (
    sql: SqlClient.SqlClient,
    events: ReadonlyArray<OrchestrationV2DomainEvent>,
    guard: SubagentOwnerGuardFork,
  ) {
    const accepted: Array<OrchestrationV2DomainEvent> = [];
    for (const event of events) {
      const target = ownershipTargetFork(event, guard);
      if (target === null) {
        accepted.push(event);
        continue;
      }
      const { subagentId, childThreadId } = target;
      // A null-owned nested row belongs to whoever owns the child thread that
      // contains it, so walk up to the first owned ancestor below the guard.
      const owners = yield* sql<{ readonly run_id: string }>`
        WITH RECURSIVE chain(thread_id, run_id) AS (
          SELECT thread_id, run_id FROM orchestration_v2_projection_subagents
          WHERE subagent_id = ${subagentId} OR child_thread_id = ${childThreadId}
          UNION
          SELECT s.thread_id, s.run_id FROM orchestration_v2_projection_subagents s
          JOIN chain c ON s.child_thread_id = c.thread_id
          WHERE c.run_id IS NULL AND c.thread_id <> ${guard.threadId}
        )
        SELECT run_id FROM chain WHERE run_id IS NOT NULL
      `;
      const expectedOwner = event.runId ?? guard.runId;
      if (owners.every((owner) => owner.run_id === expectedOwner)) {
        accepted.push(event);
        continue;
      }
      if (
        event.type !== "subagent.updated" ||
        guard.transfer === undefined ||
        event.payload.id !== guard.transfer.subagentId ||
        event.payload.runId !== guard.runId ||
        event.payload.threadId !== guard.threadId ||
        event.payload.childThreadId === null ||
        !isOrchestrationV2WorkActive(event.payload.status)
      )
        continue;
      // Only an explicit resume from the current parent run may change owner.
      // An earlier resume can itself be backlogged, so evidence alone is not
      // enough: verify the persisted parent ordinal in this same transaction.
      const claimant = yield* sql<{ readonly run_id: string }>`
        SELECT r.run_id FROM orchestration_v2_projection_runs r
        JOIN orchestration_v2_projection_provider_threads p
          ON p.provider_thread_id = r.provider_thread_id AND p.thread_id = r.thread_id
        WHERE r.run_id = ${guard.runId} AND r.thread_id = ${guard.threadId}
          AND p.provider_thread_id = ${guard.transfer.parentProviderThreadId}
          AND p.last_run_ordinal = r.ordinal
        LIMIT 1
      `;
      if (claimant.length > 0) accepted.push(event);
    }
    return accepted;
  },
);

export function withSubagentOwnerFenceFork<Args extends unknown[], A, E, R>(
  sql: SqlClient.SqlClient,
  normalize: (
    events: ReadonlyArray<OrchestrationV2DomainEvent>,
    ...args: Args
  ) => Effect.Effect<A, E, R>,
) {
  return (guard: SubagentOwnerGuardFork | undefined) =>
    guard === undefined
      ? normalize
      : (events: ReadonlyArray<OrchestrationV2DomainEvent>, ...args: Args) =>
          filterSubagentEventsByOwnershipFork(sql, events, guard).pipe(
            Effect.flatMap((owned) => normalize(owned, ...args)),
          );
}
