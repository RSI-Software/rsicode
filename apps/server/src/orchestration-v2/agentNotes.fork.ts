import {
  type AgentNoteFork,
  isDelegatedAppThread,
  type MessageId,
  type OrchestrationV2AppThread,
  type OrchestrationV2Command,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2LinkedSender,
  type OrchestrationV2Run,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadProjection,
  type OrchestratorMcpThreadSendInput,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  withMessageSenderNote,
} from "@t3tools/contracts";
import { expandAssistantCitationsForProvider } from "@t3tools/shared/assistantCitations";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { ThreadManagementSendResult } from "./ThreadManagementService.ts";

const NOTE_TIME = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

/** The first line is all a folded message shows. */
const JOINED_INTRO = "Several notes, oldest first:";

const notePart = (note: AgentNoteFork, at: DateTime.Utc, text: string) =>
  `From ${note.from}, ${NOTE_TIME.format(DateTime.toEpochMillis(at))}:\n\n${text}`;

/**
 * How `t3_thread_send` delivers to a thread the caller does not own: it waits its turn unless the
 * caller asked to steer, and may share that turn with other agents' waiting notes.
 */
export const agentNoteSendFork = Effect.fn("agentNoteSendFork")(function* <E>(input: {
  readonly send: OrchestratorMcpThreadSendInput;
  readonly caller: Pick<OrchestrationV2AppThread, "id"> | undefined;
  /** The caller's thread link, or undefined for a client outside any thread. */
  readonly callerLink: string | undefined;
  readonly linkedSender: OrchestrationV2LinkedSender | undefined;
  readonly target: OrchestrationV2AppThread;
  /** An unmarked send to a turn waiting on a question is refused, so a relayed answer is not lost. */
  readonly waitsOnQuestion: Effect.Effect<boolean, E>;
}): Effect.fn.Return<
  {
    readonly mode?: "auto" | "queue" | "steer" | "restart";
    readonly agentNoteFork?: AgentNoteFork;
  },
  E
> {
  const { send, caller, linkedSender, target } = input;
  if (send.mode === "steer" || send.mode === "restart") return {};
  const ownThread =
    caller !== undefined
      ? target.id === caller.id ||
        (target.lineage.relationshipToParent === "subagent" &&
          target.lineage.parentThreadId === caller.id)
      : linkedSender !== undefined &&
        target.delegatedFrom?.threadId === linkedSender.threadId &&
        target.delegatedFrom.environmentId === linkedSender.environmentId;
  if (ownThread) return {};
  if (send.mode !== "queue" && (yield* input.waitsOnQuestion)) return {};
  const joins =
    // Every send to a delegated thread is its own task, so it keeps its own turn.
    !isDelegatedAppThread(target) &&
    send.freshContext !== true &&
    send.outputSchema === undefined &&
    // Slash commands and skill mentions only work at the start of a prompt.
    withMessageSenderNote({ createdBy: "agent", creationSource: "mcp" }, send.message) !==
      send.message;
  if (!joins) return { mode: "queue" };
  const from =
    input.callerLink ??
    (linkedSender === undefined
      ? "an agent outside T3 Code"
      : formatThreadLink(linkedSender, linkedSender.title));
  return { mode: "queue", agentNoteFork: { from } };
});

/**
 * Adds an agent's note to the one already waiting, so one turn reads them all. Runs under the
 * thread lock: a waiting note that has started is no longer queued, and the new one queues itself.
 */
export const joinWaitingNoteFork = Effect.fn("joinWaitingNoteFork")(function* <E1, E2>(input: {
  readonly queues: boolean;
  readonly command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly readMessages: (
    ids: ReadonlyArray<MessageId>,
  ) => Effect.Effect<ReadonlyMap<MessageId, OrchestrationV2ConversationMessage>, E1>;
  readonly emit: (
    event: Omit<Extract<OrchestrationV2DomainEvent, { readonly type: "message.updated" }>, "id">,
  ) => Effect.Effect<unknown, E2>;
}) {
  const { command } = input;
  const note = command.agentNoteFork;
  if (note === undefined || !input.queues) return false;
  const queued = input.runs.filter(
    (run) => run.status === "queued" && run.steerWhenReadyRunId === undefined,
  );
  const messages = yield* input.readMessages(queued.map((run) => run.userMessageId));
  const run = queued.findLast(
    (candidate) => messages.get(candidate.userMessageId)?.agentNoteFork !== undefined,
  );
  const waiting = run === undefined ? undefined : messages.get(run.userMessageId);
  if (run === undefined || waiting?.agentNoteFork === undefined) return false;
  const now = yield* DateTime.now;
  const earlier = waiting.agentNoteFork.joined
    ? waiting.text
    : `${JOINED_INTRO}\n\n${notePart(waiting.agentNoteFork, waiting.createdAt, waiting.text)}`;
  const text = `${earlier}\n\n---\n\n${notePart(note, now, command.text)}`;
  const prompt = withMessageSenderNote(waiting, expandAssistantCitationsForProvider(text));
  if (prompt.length > PROVIDER_SEND_TURN_MAX_INPUT_CHARS) return false;
  const { senderThreadId, linkedSender, ...unsigned } = waiting;
  const sameSender =
    senderThreadId === command.senderThreadId &&
    linkedSender?.environmentId === command.linkedSender?.environmentId &&
    linkedSender?.threadId === command.linkedSender?.threadId;
  yield* input.emit({
    type: "message.updated",
    threadId: command.threadId,
    runId: run.id,
    ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
    providerInstanceId: run.providerInstanceId,
    occurredAt: now,
    payload: {
      // Several senders share it, so it no longer names one of them as the sender of the whole.
      ...(sameSender ? waiting : unsigned),
      text,
      agentNoteFork: { ...waiting.agentNoteFork, joined: true },
      updatedAt: now,
    },
  });
  return true;
});

/** The waiting note a send joined, from the command's own events, so a retry gets the same answer. */
const joinedNote = (events: ReadonlyArray<OrchestrationV2StoredEvent>, messageId: MessageId) =>
  events.flatMap(({ event }) =>
    event.type === "message.updated" &&
    event.payload.agentNoteFork?.joined === true &&
    event.payload.id !== messageId
      ? [event.payload]
      : [],
  )[0];

/** A joined note has no message of its own; its receipt is the turn that will read it. */
export const joinedNoteResultFork = Effect.fn("joinedNoteResultFork")(function* <E>(
  dispatch: ThreadManagementSendResult["dispatch"],
  messageId: MessageId,
  readRuns: Effect.Effect<Pick<OrchestrationV2ThreadProjection, "runs">, E>,
): Effect.fn.Return<ThreadManagementSendResult | undefined, E> {
  const message = joinedNote(dispatch.storedEvents, messageId);
  if (message === undefined) return undefined;
  const run = (yield* readRuns).runs.find((candidate) => candidate.id === message.runId);
  return run === undefined
    ? undefined
    : { dispatch, message, run, turnItem: null, delivery: "queued" };
});

/** Names the waiting message a note joined, in place of the one it would have made. */
export const joinedNoteReceiptFork = (
  messageId: MessageId,
  storedMessageId: MessageId,
): { readonly messageId?: MessageId; readonly joinedWaitingNote?: true } =>
  storedMessageId === messageId ? {} : { messageId: storedMessageId, joinedWaitingNote: true };
