import { CommandId, type NodeId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2RemoteTaskChild } from "@t3tools/contracts/orchestrationV2";
import {
  OrchestratorMcpFailure,
  type OrchestratorMcpTaskCancelResult,
  OrchestratorMcpThreadSendInput,
  OrchestratorMcpThreadSendResult,
} from "@t3tools/contracts/orchestratorMcp";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Tool from "effect/ai/Tool";
import * as Effect from "effect/Effect";
import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { MAX_WAIT_TIMEOUT_MS, unavailable } from "../mcp/threadAccess.ts";
import { followUpOwnerRun } from "../orchestration-v2/CommandPolicy.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "./PeerForwarding.ts";
import * as PeerLinks from "./PeerLinks.ts";

// The orchestrator toolkit itself depends on RemoteDelegation.
const send = Tool.make("t3_thread_send", {
  parameters: OrchestratorMcpThreadSendInput,
  success: OrchestratorMcpThreadSendResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
});

const busyPeer = new OrchestratorMcpFailure({
  code: "thread_not_sendable",
  message: "The remote child is archived or still running.",
});

export interface RemoteRoundFork {
  readonly taskId: NodeId;
  readonly commandId: CommandId;
  readonly parentRunId: RunId;
  readonly parentNodeId: NodeId;
  readonly message: string;
  readonly completionWake: "always" | "settled_only";
}

// One follower per task. Its failure still belongs to the run it read before the peer call.
export const followerFork = (
  following: ReadonlyMap<
    NodeId,
    { again: boolean; child?: OrchestrationV2RemoteTaskChild | undefined }
  >,
  taskId: NodeId,
) => following.get(taskId)!;

export const makeRemoteRoundFork = Effect.fn("RemoteDelegation.makeRemoteRound")(function* (
  follow: (parentThreadId: ThreadId, taskId: NodeId) => Effect.Effect<unknown>,
) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const forwarding = yield* PeerForwarding.PeerForwarding;
  const links = yield* PeerLinks.PeerLinks;
  const locks = yield* KeyedLock.make<NodeId>();

  // A task spans runs. A retry must return the original cancel outcome even after a reopen.
  const cancelReceipt = Effect.fn("RemoteDelegation.cancelReceipt")(function* (
    taskId: NodeId,
    remote: OrchestrationV2RemoteTaskChild,
    key: string,
    outcome: OrchestratorMcpTaskCancelResult["status"],
    keyed: boolean,
  ) {
    const id = (status: typeof outcome) =>
      CommandId.make(`command:remote-cancel:${taskId}:${status}:${key}`);
    if (keyed) {
      for (const status of [
        "cancel_requested",
        "completed",
        "failed",
        "cancelled",
        "interrupted",
      ] as const) {
        if (yield* threads.hasReceipt(id(status))) return { replay: { taskId, status } };
      }
    }
    return { commandId: id(outcome), remote };
  });

  const prepare = Effect.fn("RemoteDelegation.prepareRound")(function* (
    scope: McpInvocationContext.McpThreadInvocationScope,
    input: RemoteRoundFork,
  ) {
    const { taskId } = input;
    const parentThreadId = scope.thread.threadId;
    const { subagents } = yield* threads
      .getThreadRecords(parentThreadId, ["subagents"], {
        subagentIds: [taskId],
      })
      .pipe(Effect.mapError(unavailable));
    const task = subagents.find((row) => row.id === taskId && row.origin === "app_owned");
    if (task?.remoteChild === undefined) return yield* unavailable();
    if (links.disabled !== undefined) return yield* PeerForwarding.linkedEnvironmentsOff;
    // A caller key can already fill the peer's entire request-id budget.
    const key = yield* forwarding.scopedRequestId(taskId, input.commandId);
    const commandId = CommandId.make(`command:remote-round:${key}`);
    const remote = task.remoteChild;
    const { environmentId, threadId } = remote;
    const replay = yield* threads.hasReceipt(commandId);
    if (!replay) {
      if (
        task.result === null ||
        remote.stoppedThere === false ||
        (remote.stoppedThere !== true &&
          (task.status === "cancelled" || task.status === "interrupted"))
      ) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Task ${taskId} is still running or stopping. Wait for it to finish.`,
        });
      }
      let child = yield* forwarding.readThread(scope, environmentId, {
        threadId,
        limit: 1,
        runLimit: 1,
        maxCharsPerItem: 1,
      });
      const busy =
        child.thread.activeRunId != null ||
        child.recentRuns.some((run) => !ThreadManagement.isTerminalRunStatus(run.status));
      if (child.thread.archived) return yield* busyPeer;
      if (busy) {
        // After a lost reply, only replay the send that started this run. The peer's
        // stableOperationMessageId ends in the operation and its scoped request key.
        const requestId = yield* forwarding.scopedRequestId(scope.requestNamespace, commandId);
        const suffix = `:thread-send:${encodeURIComponent(requestId)}`;
        const active = child.thread.activeRunId ?? child.recentRuns[0]?.runId;
        if (active == null) return yield* busyPeer;
        let cursor = Infinity;
        while (true) {
          if (child.items.some((item) => item.runId === active && item.messageId?.endsWith(suffix)))
            break;
          const beforePosition = child.earlierPosition;
          if (
            beforePosition == null ||
            beforePosition >= cursor ||
            child.items.some((item) => item.runId !== active)
          ) {
            return yield* busyPeer;
          }
          cursor = beforePosition;
          child = yield* forwarding.readThread(scope, environmentId, {
            threadId,
            limit: 100,
            runLimit: 1,
            maxCharsPerItem: 1,
            beforePosition,
          });
          if (child.thread.archived) return yield* busyPeer;
        }
      }
      // The peer read can outlive the parent. Check the same owner and Stop as the local record.
      const { runs } = yield* threads
        .getThreadRecords(parentThreadId, ["runs"], {
          runStatuses: ThreadManagement.ACTIVE_RUN_STATUSES,
          includeLatestExecutedRun: true,
        })
        .pipe(Effect.mapError(unavailable));
      if (
        followUpOwnerRun(runs)?.id !== input.parentRunId ||
        (yield* projections
          .hasRunInterruptRequest(parentThreadId, input.parentRunId)
          .pipe(Effect.mapError(unavailable)))
      ) {
        return yield* new OrchestratorMcpFailure({
          code: "parent_not_active",
          message: "The parent run changed or stopped before the remote round could start.",
        });
      }
    }
    if (task.model === null)
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "The remote task has no recorded model.",
      });
    // Queue never steers a turn that raced the check. The peer scopes and deduplicates this key.
    const sent = replay
      ? undefined
      : yield* forwarding.call(scope, send, environmentId, {
          threadId,
          message: input.message,
          mode: "queue",
          clientRequestId: commandId,
        });
    return { task, remote, sent, commandId, parentThreadId, model: task.model };
  });

  // Cancellation can interrupt the lock wait and peer I/O. Once sent, finish recording and following.
  const continueRound = Effect.fn("RemoteDelegation.continueRound")(
    function* (scope: McpInvocationContext.McpThreadInvocationScope, input: RemoteRoundFork) {
      const { taskId } = input;
      const { task, remote, sent, commandId, parentThreadId, model } = yield* prepare(
        scope,
        input,
      ).pipe(
        Effect.timeout(MAX_WAIT_TIMEOUT_MS),
        Effect.catchTags({
          TimeoutError: () =>
            new OrchestratorMcpFailure({
              code: "orchestration_error",
              message: "The peer did not answer in time. Retry with the same clientRequestId.",
            }),
        }),
      );
      const { stoppedThere: _stopped, stopCount: _stops, ...child } = remote;
      yield* threads
        .dispatch({
          type: "delegated_task.remote.request",
          commandId,
          parentThreadId,
          parentRunId: input.parentRunId,
          parentNodeId: input.parentNodeId,
          continueTaskId: taskId,
          task: input.message,
          driver: task.driver,
          ...(task.title === null ? {} : { title: task.title }),
          modelSelection: task.modelSelection ?? {
            instanceId: task.providerInstanceId,
            model,
          },
          remoteChild: sent === undefined ? remote : { ...child, runId: sent.runId },
          completionWake: input.completionWake,
          ...(sent?.delivery === "queued" ? { queued: true } : {}),
        })
        .pipe(
          Effect.tapError((cause) =>
            Effect.logWarning("remote-delegation.round-record-failed", {
              parentThreadId,
              taskId,
              cause,
            }),
          ),
          Effect.mapError(
            () =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message:
                  "The message was sent but its round could not be recorded. Read the remote thread for its answer.",
              }),
          ),
          Effect.andThen(follow(parentThreadId, taskId)),
          Effect.uninterruptible,
        );
      return { taskId };
    },
    (effect, _scope, input) => locks.withLock(input.taskId, effect).pipe(Effect.interruptible),
  );

  return { continueRound, cancelReceipt };
});
