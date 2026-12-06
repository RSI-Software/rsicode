import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2DomainEvent,
  OrchestrationV2RuntimeRequest,
  RunId,
  ThreadId,
  ProviderSessionId,
} from "@t3tools/contracts";
import type { ProviderAdapterV2Event } from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { ProjectionStoreV2 } from "./ProjectionStore.ts";

/** A deliberate teardown ends owned turns without reporting a provider failure. */
export const detachedTurnEventsFork = (
  projection: Pick<OrchestrationV2ThreadProjection, "providerThreads" | "providerTurns" | "runs">,
  sessionId: ProviderSessionId,
): ReadonlyArray<ProviderAdapterV2Event> =>
  projection.providerTurns.flatMap((turn) => {
    const owner = projection.providerThreads.find(
      (thread) => thread.id === turn.providerThreadId && thread.providerSessionId === sessionId,
    );
    const run = projection.runs.find(
      (candidate) =>
        candidate.activeAttemptId === turn.runAttemptId && candidate.status === "running",
    );
    if (
      turn.status !== "running" ||
      turn.runAttemptId === null ||
      owner === undefined ||
      run === undefined
    )
      return [];
    return [
      {
        type: "turn.terminal",
        driver: owner.driver,
        providerThreadId: owner.id,
        providerTurnId: turn.id,
        runOrdinal: run.ordinal,
        status: "interrupted",
        failure: null,
        threadDisposition: "reusable",
      },
    ];
  });

/** Read only pending requests and their owners; Stop need not pull in old turn history. */
export const cancelStoppedRuntimeRequestsFork = Effect.fn(
  "providerSessionDetach.cancelStoppedRuntimeRequestsFork",
)(function* <E>(input: {
  threadId: ThreadId;
  runIds?: ReadonlySet<RunId>;
  includeRunless?: boolean;
  projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadRecords">;
  pendingRequests?: ReadonlyArray<OrchestrationV2RuntimeRequest>;
  now: DateTime.Utc;
  emit: <Event extends OrchestrationV2DomainEvent>(
    event: Omit<Event, "id">,
  ) => Effect.Effect<unknown, E>;
}) {
  const { projectionStore, threadId } = input;
  const requests =
    input.pendingRequests ??
    (yield* projectionStore.getThreadRecords(threadId, ["runtimeRequests"], {
      runtimeRequestStatuses: ["pending"],
    })).runtimeRequests;
  if (requests.length === 0) return;
  const { thread, nodes, turnItems } = yield* projectionStore.getThreadRecords(
    threadId,
    ["nodes", "turnItems"],
    {
      nodeIds: requests.map((request) => request.nodeId),
      turnItemRequestIds: requests.map((request) => request.id),
      turnItemTypes: ["user_input_request", "approval_request"],
      turnItemStatuses: ["pending", "running", "waiting"],
    },
  );
  const ownerIds = nodes.flatMap((node) => (node.runId === null ? [] : [node.runId]));
  const runIds =
    input.runIds ??
    new Set(
      (yield* projectionStore.getThreadRecords(threadId, ["runs"], { runIds: ownerIds })).runs
        .filter(
          (run) => !["queued", "preparing", "starting", "running", "waiting"].includes(run.status),
        )
        .map((run) => run.id),
    );
  for (const request of requests) {
    const node = nodes.find((candidate) => candidate.id === request.nodeId);
    if (
      request.status !== "pending" ||
      // Delegated completion dismisses only questions owned by the task's run chain.
      (thread.lineage.relationshipToParent === "subagent" &&
        thread.forkedFrom?.type === "node" &&
        request.kind === "user_input" &&
        request.responseCapability.type === "message") ||
      (node?.runId == null ? !input.includeRunless : !runIds.has(node.runId))
    )
      continue;
    const base = { threadId: input.threadId, nodeId: request.nodeId, occurredAt: input.now };
    yield* input.emit<Extract<OrchestrationV2DomainEvent, { type: "runtime-request.updated" }>>({
      ...base,
      type: "runtime-request.updated",
      payload: {
        ...request,
        status: "cancelled",
        resolvedAt: input.now,
        responseCapability: { type: "not_resumable", reason: "The owning work was stopped." },
      },
    });
    if (node !== undefined && ["pending", "running", "waiting"].includes(node.status)) {
      yield* input.emit<Extract<OrchestrationV2DomainEvent, { type: "node.updated" }>>({
        ...base,
        type: "node.updated",
        payload: { ...node, status: "cancelled", completedAt: input.now },
      });
    }
    for (const item of turnItems) {
      if (
        (item.type !== "user_input_request" && item.type !== "approval_request") ||
        item.requestId !== request.id
      )
        continue;
      yield* input.emit<Extract<OrchestrationV2DomainEvent, { type: "turn-item.updated" }>>({
        ...base,
        type: "turn-item.updated",
        payload: { ...item, status: "cancelled", completedAt: input.now, updatedAt: input.now },
      });
    }
  }
});
