// Fork-owned delegated rounds: a parent continues one delegated task instead of delegating a
// fresh child per round, so the child keeps its context. `delegated_task.request` with
// `continueTaskId` reopens the task row on the current parent run and sends the brief to the
// child; finalize delivers one result per round. An archived or deleted child is not continuable.
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2AppThread,
  type OrchestrationV2Command,
  type OrchestrationV2ContextTransfer,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2InternalCommand,
  type OrchestrationV2Run,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import type { MessageId, NodeId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { delegatedTaskProgress } from "@t3tools/provider-core/server/subagentProjection";

import type { ProjectionStoreV2Error, ProjectionStoreV2Shape } from "./ProjectionStore.ts";

type RemoteRoundCommand = Extract<
  OrchestrationV2InternalCommand,
  { readonly type: "delegated_task.remote.request" }
>;

type DelegatedRoundCommandFork = Extract<
  OrchestrationV2Command,
  { readonly type: "delegated_task.request" }
>;

export const isDelegatedRoundFork = <C extends { readonly continueTaskId?: NodeId | undefined }>(
  command: C,
): command is C & { readonly continueTaskId: NodeId } => command.continueTaskId !== undefined;

// A stale report or a replayed cancel still needs a receipt without changing the current round.
export const remoteReportNoOpAcceptedFork = (command: OrchestrationV2ServerCommand) =>
  (command.type === "delegated_task.remote.complete" ||
    command.type === "delegated_task.remote.start") &&
  command.remoteRunId !== undefined;

export const isLateRemoteReportFork = (
  command: Extract<
    OrchestrationV2InternalCommand,
    { type: "delegated_task.remote.start" | "delegated_task.remote.complete" }
  >,
  task: OrchestrationV2Subagent,
) => command.remoteRunId !== undefined && command.remoteRunId !== (task.remoteChild?.runId ?? null);

const TERMINAL_RUN_STATUSES = new Set<OrchestrationV2Run["status"]>([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "rolled_back",
]);

const isTerminalTask = (status: OrchestrationV2Subagent["status"]) =>
  status === "completed" ||
  status === "failed" ||
  status === "cancelled" ||
  status === "interrupted";

/**
 * The reopened task row, or why the round is refused. A round needs a
 * finished app-owned task whose child is neither released nor busy.
 */
export const decideDelegatedRoundFork = (input: {
  readonly continueTaskId: NodeId;
  readonly parentThreadId: string;
  readonly parentRunId: OrchestrationV2Run["id"];
  readonly subagents: ReadonlyArray<OrchestrationV2Subagent>;
  readonly remote?: RemoteRoundCommand;
  readonly child:
    | {
        readonly thread: Pick<OrchestrationV2AppThread, "id" | "archivedAt" | "deletedAt">;
        readonly runs: ReadonlyArray<Pick<OrchestrationV2Run, "status">>;
      }
    | undefined;
  readonly completionWake: OrchestrationV2Subagent["completionWake"];
  readonly now: DateTime.Utc;
}): OrchestrationV2Subagent | { readonly refused: string } => {
  const task = input.subagents.find(
    (candidate) =>
      candidate.id === input.continueTaskId &&
      candidate.origin === "app_owned" &&
      (input.remote !== undefined || candidate.childThreadId !== null),
  );
  if (task === undefined) {
    return {
      refused: `Task ${input.continueTaskId} is not an app-owned delegated task of thread ${input.parentThreadId}.`,
    };
  }
  if (!isTerminalTask(task.status)) {
    return { refused: `Task ${task.id} is still running a round; wait for its result first.` };
  }
  if (input.remote !== undefined) {
    if (
      task.result === null ||
      task.remoteChild?.environmentId !== input.remote.remoteChild.environmentId ||
      task.remoteChild.threadId !== input.remote.remoteChild.threadId ||
      task.remoteChild.stoppedThere === false
    ) {
      return { refused: "Only a finished remote task of this thread can be continued." };
    }
  } else if (
    input.child === undefined ||
    input.child.thread.deletedAt !== null ||
    input.child.thread.archivedAt !== null
  ) {
    return {
      refused: `Task ${task.id} was released: its child thread is archived or deleted. Unarchive it or delegate a fresh task.`,
    };
  } else if (input.child.runs.some((run) => !TERMINAL_RUN_STATUSES.has(run.status))) {
    return { refused: `Task ${task.id} has child work still running; wait for it to finish.` };
  }
  // The projection keeps a stored delivery when a payload omits it, so the
  // round resets it explicitly. Delivery sweeps only collect terminal pending
  // tasks, and this round's finalize replaces the state with its own plan.
  return {
    ...task,
    runId: input.parentRunId,
    ...(input.completionWake === undefined ? {} : { completionWake: input.completionWake }),
    completionDelivery: { state: "pending", observedByRunId: null },
    ...(input.remote === undefined
      ? {}
      : {
          remoteChild: input.remote.remoteChild,
          parentNodeId: input.remote.parentNodeId,
          executedModel: undefined,
        }),
    status: input.remote?.queued ? "pending" : "running",
    result: null,
    startedAt: input.now,
    completedAt: null,
    updatedAt: input.now,
  };
};

const isPairResult = (
  task: Pick<OrchestrationV2Subagent, "childThreadId" | "threadId">,
  transfer: OrchestrationV2ContextTransfer,
) =>
  transfer.type === "subagent_result" &&
  transfer.sourceThreadId === task.childThreadId &&
  transfer.targetThreadId === task.threadId;

/**
 * Whether a published result already covers this finalize. Upstream delivers
 * once per child/parent pair, which still holds for a finished task. A task
 * still running owes one result per child run; a transfer from before run
 * keys (no `sourcePoint.runId`) can only be the first run's.
 */
export const delegatedRoundCoveredFork = (
  task: Pick<OrchestrationV2Subagent, "status">,
  transfer: OrchestrationV2ContextTransfer,
  childRun: Pick<OrchestrationV2Run, "id" | "ordinal">,
): boolean =>
  // A held queued round is `idle`: not finished, still owed its own result.
  (!isOrchestrationV2WorkActive(task.status) && task.status !== "idle") ||
  transfer.sourcePoint.runId === childRun.id ||
  (transfer.sourcePoint.runId === undefined && childRun.ordinal === 1);

/**
 * A round after the first already published a result. Later rounds leave the
 * original timeline node and turn item as the first round left them.
 */
export const delegatedRoundIsLaterFork = (
  task: Pick<OrchestrationV2Subagent, "childThreadId" | "threadId">,
  transfers: ReadonlyArray<OrchestrationV2ContextTransfer>,
): boolean => transfers.some((transfer) => isPairResult(task, transfer));

/**
 * Upstream progress, except that a parent-sent round whose run ended before
 * it started (start failure, cancel while starting) is still that round's
 * result. Upstream skips unstarted runs after the first, which would leave a
 * reopened task waiting on a round that already ended.
 */
export const delegatedRoundProgressFork = (
  projection: Omit<Parameters<typeof delegatedTaskProgress>[0], "messages"> & {
    readonly messages: ReadonlyArray<
      Pick<
        OrchestrationV2ConversationMessage,
        "runId" | "notification" | "senderThreadId" | "createdBy"
      >
    >;
  },
  parentThreadId: string | null,
  options: {
    readonly includeFollowups?: boolean;
    readonly limitedRunIds: ReadonlySet<RunId>;
  },
) => {
  // Task-specific progress excludes follow-ups; thread-wide cleanup must see their result run.
  if (!options.includeFollowups) {
    projection = {
      ...projection,
      runs: projection.runs.filter((run) => run.delegatedTaskId === undefined),
    };
  }
  const progress = delegatedTaskProgress(projection, { limitedRunIds: options.limitedRunIds });
  const resultRun = progress.resultRun;
  if (progress.state === "working" || resultRun === undefined || parentThreadId === null) {
    return progress;
  }
  const round = projection.runs
    .filter(
      (run) =>
        run.delegatedTaskId === undefined &&
        run.status !== "rolled_back" &&
        run.ordinal > resultRun.ordinal,
    )
    .toSorted((left, right) => right.ordinal - left.ordinal)[0];
  if (
    round === undefined ||
    round.startedAt !== null ||
    !TERMINAL_RUN_STATUSES.has(round.status) ||
    !projection.messages.some(
      (message) => message.runId === round.id && message.senderThreadId === parentThreadId,
    )
  ) {
    return progress;
  }
  return { ...progress, resultRun: round };
};

// The peer has already received its brief. Both routes reopen the existing timeline item.
export const dispatchDelegatedRoundFork = Effect.fn("dispatchDelegatedRoundFork")(function* <
  E1,
  E2,
  E3 = never,
  R = never,
>(
  input: {
    readonly getThreadRecords: ProjectionStoreV2Shape["getThreadRecords"];
    readonly projectionError: (threadId: ThreadId, cause: ProjectionStoreV2Error) => E1;
    readonly emit: (event: Omit<OrchestrationV2DomainEvent, "id">) => Effect.Effect<unknown, E2>;
    readonly refuse: (cause: string) => Effect.Effect<never, E2>;
  } & (
    | {
        readonly command: RemoteRoundCommand & { readonly continueTaskId: NodeId };
        readonly subagents: ReadonlyArray<OrchestrationV2Subagent>;
      }
    | {
        readonly command: DelegatedRoundCommandFork & { readonly continueTaskId: NodeId };
        readonly sendToChild: (
          message: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
        ) => Effect.Effect<unknown, E3, R>;
        readonly childMessageId: MessageId;
      }
  ),
) {
  const { command } = input;
  const { parentThreadId, continueTaskId } = command;
  const isRemote = "subagents" in input;
  const rows = yield* input
    .getThreadRecords(
      parentThreadId,
      isRemote ? ["nodes", "turnItems"] : ["subagents", "turnItems"],
      {
        subagentIds: [continueTaskId],
        nodeIds: [continueTaskId],
        turnItemNodeIds: [continueTaskId],
        turnItemTypes: ["subagent"],
      },
    )
    .pipe(Effect.mapError((cause) => input.projectionError(parentThreadId, cause)));
  const subagents = isRemote ? input.subagents : rows.subagents;
  const childId = isRemote ? undefined : subagents[0]?.childThreadId;
  const child =
    childId == null
      ? undefined
      : yield* input
          .getThreadRecords(childId, ["runs"])
          .pipe(Effect.mapError((cause) => input.projectionError(childId, cause)));
  const now = (isRemote ? undefined : input.command.createdAt) ?? (yield* DateTime.now);
  const decided = decideDelegatedRoundFork({
    continueTaskId,
    parentThreadId,
    parentRunId: command.parentRunId,
    subagents,
    child,
    ...(isRemote ? { remote: input.command } : {}),
    completionWake: command.completionWake,
    now,
  });
  if ("refused" in decided) return yield* input.refuse(decided.refused);
  const common = { threadId: parentThreadId, driver: decided.driver, occurredAt: now };
  yield* input.emit({
    ...common,
    type: "subagent.updated",
    runId: command.parentRunId,
    nodeId: decided.id,
    providerInstanceId: decided.providerInstanceId,
    payload: decided,
  });
  const node = isRemote ? rows.nodes[0] : undefined;
  if (node !== undefined) {
    yield* input.emit({
      ...common,
      type: "node.updated",
      ...(node.runId === null ? {} : { runId: node.runId }),
      nodeId: node.id,
      payload: { ...node, status: decided.status, completedAt: null },
    });
  }
  // The reopened row is what marks the parent Waiting once its own run ends.
  const turnItem = rows.turnItems.find(
    (candidate) => candidate.type === "subagent" && candidate.subagentId === decided.id,
  );
  if (turnItem !== undefined) {
    yield* input.emit({
      ...common,
      type: "turn-item.updated",
      ...(turnItem.runId === null ? {} : { runId: turnItem.runId }),
      ...(turnItem.nodeId === null ? {} : { nodeId: turnItem.nodeId }),
      payload: {
        ...turnItem,
        status: decided.status,
        completedAt: null,
        updatedAt: now,
        ...(decided.remoteChild === undefined
          ? {}
          : { remoteChild: decided.remoteChild, result: null }),
      },
    });
  }
  if (isRemote) return;
  if (child === undefined) return yield* input.refuse(`Task ${decided.id} has no child thread.`);
  yield* input.sendToChild({
    type: "message.dispatch",
    createdBy: input.command.createdBy,
    creationSource: input.command.creationSource,
    commandId: command.commandId,
    threadId: child.thread.id,
    senderThreadId: parentThreadId,
    messageId: input.childMessageId,
    text: command.task,
    attachments: [],
    modelSelection: child.thread.modelSelection,
    dispatchMode: { type: "start_immediately" },
  });
});
