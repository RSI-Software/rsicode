import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import type { ProviderAdapter } from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import { layerWithRegistry } from "../../testkit/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("Rounds end before any provider starts"),
} as ProviderAdapter["Service"];
const database = SqlitePersistence.layerMemory;
const testLayer = Layer.mergeAll(
  database,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(database)),
  layerWithRegistry(
    { name: "delegated-rounds" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: database, runEffectWorker: false },
  ),
);

const startParent = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const parentThreadId = ThreadId.make("thread:rounds-parent");
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create-rounds-parent"),
    threadId: parentThreadId,
    projectId: ProjectId.make("project:rounds"),
    title: "Rounds parent",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  const startRun = (text: string) =>
    Effect.gen(function* () {
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`start-rounds-parent:${text}`),
        threadId: parentThreadId,
        messageId: MessageId.make(`message:rounds-parent:${text}`),
        text,
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      return (yield* projections.getThreadProjection(parentThreadId)).runs.at(-1)!;
    });
  const parentRun = yield* startRun("Delegate a review");
  return { orchestrator, projections, parentThreadId, parentRun, startRun };
});

it.effect("only the current peer run can finish a reopened remote task", () =>
  Effect.gen(function* () {
    const { orchestrator, projections, parentThreadId, parentRun, startRun } = yield* startParent;
    const read = projections.getThreadProjection(parentThreadId);
    const request = (name: string, continueTaskId?: NodeId, owner = parentRun) =>
      orchestrator.dispatch({
        type: "delegated_task.remote.request",
        commandId: CommandId.make(`remote:${name}`),
        parentThreadId,
        parentRunId: owner.id,
        parentNodeId: owner.rootNodeId!,
        task: name,
        driver: ProviderDriverKind.make("remote"),
        modelSelection,
        completionWake: "always",
        remoteChild: {
          environmentId: EnvironmentId.make("peer"),
          threadId: ThreadId.make("child"),
          label: "Peer",
          runId: RunId.make(name),
        },
        ...(continueTaskId === undefined ? {} : { continueTaskId }),
      });
    yield* request("first");
    const taskId = (yield* read).subagents[0]!.id;
    const complete = (name: string, result: string) =>
      orchestrator.dispatch({
        type: "delegated_task.remote.complete",
        commandId: CommandId.make(result),
        parentThreadId,
        taskId,
        remoteRunId: RunId.make(name),
        status: "completed",
        result,
        stoppedThere: "ran-out",
      });
    yield* complete("first", "First result");
    yield* orchestrator.dispatch({
      type: "delegated_task.completion-delivery.acknowledge",
      commandId: CommandId.make("ack-first"),
      parentThreadId,
      taskId,
      observedByRunId: parentRun.id,
    });
    yield* orchestrator.dispatch({
      type: "run.interrupt",
      commandId: CommandId.make("end-first-parent"),
      threadId: parentThreadId,
      runId: parentRun.id,
    });
    const nextRun = yield* startRun("Continue the review");
    yield* request("second", taskId, nextRun);
    const reopened = yield* read;
    assert.lengthOf(reopened.subagents, 1);
    const items = reopened.turnItems.filter((item) => item.type === "subagent");
    assert.lengthOf(items, 1);
    assert.equal(items[0]!.prompt, "first");
    assert.equal(items[0]!.runId, parentRun.id);
    assert.equal(reopened.subagents[0]!.runId, nextRun.id);
    assert.equal(items[0]!.remoteChild?.runId, RunId.make("second"));
    assert.equal(reopened.subagents[0]!.prompt, "first");
    assert.equal(reopened.subagents[0]!.completionDelivery?.state, "pending");
    yield* complete("first", "Late result");
    assert.isNull((yield* read).subagents[0]!.result);
    yield* complete("second", "Second result");
    const done = (yield* read).subagents[0]!;
    assert.equal(done.id, taskId);
    assert.equal(done.result, "Second result");
    assert.equal(done.completionDelivery?.state, "claimed");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("a delegated task continues on the same child, one result per round", () =>
  Effect.gen(function* () {
    const { orchestrator, projections, parentThreadId, parentRun } = yield* startParent;
    const eventSink = yield* EventSink.EventSinkV2;
    const delegate = (round: string, continueTaskId?: NodeId) =>
      orchestrator.dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make(`delegate-${round}`),
        parentThreadId,
        parentRunId: parentRun.id,
        parentNodeId: parentRun.rootNodeId!,
        task: `Brief for ${round}`,
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        completionWake: "always",
        ...(continueTaskId === undefined ? {} : { continueTaskId }),
        createdBy: "agent",
        creationSource: "mcp",
      });
    const refusal = (round: string, continueTaskId: NodeId) =>
      delegate(round, continueTaskId).pipe(
        Effect.flip,
        Effect.map((error) => String(error.cause)),
      );
    const readParent = projections.getThreadProjection(parentThreadId);
    const resultTransfers = readParent.pipe(
      Effect.map((parent) =>
        parent.contextTransfers.filter((transfer) => transfer.type === "subagent_result"),
      ),
    );
    // finalize reacts to the terminal run on the event stream, after the
    // interrupt commits; the stream replays from the given sequence, so the
    // result transfer cannot be missed.
    const endRound = (childThreadId: ThreadId, runId: RunId, round: string) =>
      Effect.gen(function* () {
        const after = yield* eventSink.latestSequence();
        yield* orchestrator.dispatch({
          type: "run.interrupt",
          commandId: CommandId.make(`interrupt-${round}`),
          threadId: childThreadId,
          runId,
        });
        yield* eventSink
          .stream({
            threadId: parentThreadId,
            afterSequence: after,
            eventType: "context-transfer.created",
          })
          .pipe(Stream.take(1), Stream.runDrain);
      });

    yield* delegate("round-1");
    const opened = (yield* readParent).subagents[0]!;
    const childThreadId = opened.childThreadId!;
    const round1Run = (yield* projections.getThreadProjection(childThreadId)).runs[0]!;
    yield* endRound(childThreadId, round1Run.id, "round-1");

    const afterRound1 = yield* readParent;
    const node = afterRound1.nodes.find((candidate) => candidate.id === opened.id);
    const taskTurnItem = (parent: typeof afterRound1) =>
      parent.turnItems
        .filter((candidate) => candidate.type === "subagent")
        .find((candidate) => candidate.subagentId === opened.id);
    const turnItem = taskTurnItem(afterRound1)!;
    assert.equal(afterRound1.subagents[0]!.status, "interrupted");
    assert.equal((yield* resultTransfers).length, 1);
    // task_status acknowledges the round it reads; the next round still wakes.
    yield* orchestrator.dispatch({
      type: "delegated_task.completion-delivery.acknowledge",
      commandId: CommandId.make("acknowledge-round-1"),
      parentThreadId,
      taskId: opened.id,
      observedByRunId: parentRun.id,
    });

    yield* delegate("round-2", opened.id);
    const reopened = (yield* readParent).subagents[0]!;
    assert.equal(reopened.id, opened.id);
    assert.equal(reopened.status, "running");
    assert.equal(reopened.runId, parentRun.id);
    assert.isNull(reopened.result);
    assert.deepEqual(reopened.completionDelivery, { state: "pending", observedByRunId: null });
    // The open turn item holds the parent Waiting after its run ends.
    assert.equal(taskTurnItem(yield* readParent)?.status, "running");
    const child = yield* projections.getThreadProjection(childThreadId);
    const round2Run = child.runs.find((run) => run.ordinal === 2)!;
    assert.ok(
      child.messages.some(
        (message) => message.runId === round2Run.id && message.senderThreadId === parentThreadId,
      ),
    );
    assert.include(yield* refusal("round-2-again", opened.id), "still running a round");

    yield* endRound(childThreadId, round2Run.id, "round-2");
    const afterRound2 = yield* readParent;
    const transfers = yield* resultTransfers;
    assert.equal(afterRound2.subagents[0]!.status, "interrupted");
    assert.equal(afterRound2.subagents[0]!.completionDelivery?.state, "claimed");
    assert.deepEqual(
      transfers.map((transfer) => transfer.sourcePoint.runId),
      [round1Run.id, round2Run.id],
    );
    assert.deepEqual(
      afterRound2.nodes.find((candidate) => candidate.id === opened.id),
      node,
    );
    const turnItemAfterRound2 = taskTurnItem(afterRound2)!;
    assert.equal(turnItemAfterRound2.status, "interrupted");
    assert.equal(turnItemAfterRound2.runId, turnItem.runId);
    assert.equal(turnItemAfterRound2.result, turnItem.result);

    // Upstream thread_send creates a separate task in this same child.
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("send-separate-followup"),
      threadId: childThreadId,
      senderThreadId: parentThreadId,
      messageId: MessageId.make("message:separate-followup"),
      text: "Independent follow-up",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "agent",
      creationSource: "mcp",
    });
    const followupRun = (yield* projections.getThreadProjection(childThreadId)).runs.find(
      (run) => run.ordinal === 3,
    )!;
    assert.ok(followupRun.delegatedTaskId);
    assert.notEqual(followupRun.delegatedTaskId, opened.id);
    yield* endRound(childThreadId, followupRun.id, "separate-followup");
    const afterFollowup = yield* readParent;
    assert.deepEqual(
      afterFollowup.subagents.find((candidate) => candidate.id === opened.id),
      afterRound2.subagents[0],
    );
    assert.equal(
      afterFollowup.subagents.find((candidate) => candidate.id === followupRun.delegatedTaskId)
        ?.status,
      "interrupted",
    );
    assert.equal(
      afterFollowup.nodes.find((candidate) => candidate.id === followupRun.delegatedTaskId)?.status,
      "interrupted",
    );

    yield* orchestrator.dispatch({
      type: "thread.archive",
      commandId: CommandId.make("release-child"),
      threadId: childThreadId,
    });
    assert.include(yield* refusal("round-3-released", opened.id), "was released");
    yield* orchestrator.dispatch({
      type: "thread.unarchive",
      commandId: CommandId.make("retain-child"),
      threadId: childThreadId,
    });
    yield* delegate("round-3", opened.id);
    assert.equal((yield* readParent).subagents[0]!.status, "running");
    const round3Run = (yield* projections.getThreadProjection(childThreadId)).runs.find(
      (run) => run.ordinal === 4,
    )!;
    // Cancel a completed round before its provider's background-work roster clears.
    const now = yield* DateTime.now;
    yield* eventSink.write({
      commandId: CommandId.make("command:runtime-reconcile:round-3-background"),
      events: [
        {
          id: EventId.make("event:round-3-completed"),
          type: "run.updated",
          threadId: childThreadId,
          runId: round3Run.id,
          occurredAt: now,
          payload: { ...round3Run, status: "completed", startedAt: now, completedAt: now },
        },
        {
          id: EventId.make("event:round-3-background"),
          type: "provider-thread.updated",
          threadId: childThreadId,
          occurredAt: now,
          payload: {
            id: ProviderThreadId.make("provider-thread:rounds"),
            driver: adapter.driver,
            providerInstanceId: instanceId,
            providerSessionId: ProviderSessionId.make("provider-session:rounds"),
            appThreadId: childThreadId,
            ownerNodeId: null,
            nativeThreadRef: null,
            nativeConversationHeadRef: null,
            status: "active",
            firstRunOrdinal: null,
            lastRunOrdinal: null,
            handoffIds: [],
            forkedFrom: null,
            pendingBackgroundTasks: [
              { taskId: "background", kind: "command", description: "Build", awaited: true },
            ],
            createdAt: now,
            updatedAt: now,
          },
        },
      ],
    });
    yield* orchestrator.cancelDelegatedTask({
      parentThreadId,
      taskId: opened.id,
      command: {
        type: "thread.stop",
        commandId: CommandId.make("cancel-round-3"),
        threadId: childThreadId,
        stopDelegatedTasks: false,
      },
      stopDescendants: () => Effect.void,
    });
    assert.equal((yield* readParent).subagents[0]!.status, "interrupted");
    assert.deepEqual(
      (yield* resultTransfers).map((transfer) => transfer.sourcePoint.runId),
      [round1Run.id, round2Run.id, followupRun.id, round3Run.id],
    );

    assert.include(
      yield* refusal("unknown", NodeId.make("node:unknown")),
      "not an app-owned delegated task",
    );
  }).pipe(Effect.provide(testLayer)),
);
