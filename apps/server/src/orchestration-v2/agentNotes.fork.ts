import type {
  AgentNoteFork,
  AgentNotePart,
  AgentNoteSender,
} from "@t3tools/contracts/agentNote.fork";
import {
  isDelegatedAppThread,
  type OrchestrationV2AppThread,
  type OrchestrationV2Command,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2LinkedSender,
  type OrchestrationV2Run,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadProjection,
  withMessageSenderNote,
} from "@t3tools/contracts/orchestrationV2";
import type { MessageId } from "@t3tools/contracts/baseSchemas";
import type { OrchestratorMcpThreadSendInput } from "@t3tools/contracts/orchestratorMcp";
import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@t3tools/contracts/chatAttachment";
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

const headingOf = (note: AgentNoteFork, at: DateTime.Utc) =>
  `From ${note.from}, ${NOTE_TIME.format(DateTime.toEpochMillis(at))}:`;

const sameSender = (left: AgentNoteSender, right: AgentNoteSender) =>
  left.senderThreadId === right.senderThreadId &&
  left.linkedSender?.environmentId === right.linkedSender?.environmentId &&
  left.linkedSender?.threadId === right.linkedSender?.threadId;

const senderOf = ({ senderThreadId, linkedSender }: AgentNoteSender): AgentNoteSender => ({
  ...(senderThreadId === undefined ? {} : { senderThreadId }),
  ...(linkedSender === undefined ? {} : { linkedSender }),
});

const partsOf = (
  message: OrchestrationV2ConversationMessage,
  note: AgentNoteFork,
): ReadonlyArray<AgentNotePart> =>
  note.parts ?? [
    { ...senderOf(message), heading: headingOf(note, message.createdAt), text: message.text },
  ];

/** The waiting message holding `parts`, or undefined when a provider would refuse its length. */
const withParts = (
  { senderThreadId: _, linkedSender: __, ...message }: OrchestrationV2ConversationMessage,
  note: AgentNoteFork,
  parts: readonly [AgentNotePart, ...ReadonlyArray<AgentNotePart>],
  now: DateTime.Utc,
): OrchestrationV2ConversationMessage | undefined => {
  const [first, ...rest] = parts;
  const next = {
    ...message,
    // Shared by several senders, it no longer names one of them as the sender of the whole.
    ...(rest.every((part) => sameSender(part, first)) ? senderOf(first) : {}),
    text:
      rest.length === 0
        ? first.text
        : `${JOINED_INTRO}\n\n${parts
            .map(({ heading, text }) => `${heading}\n\n${text}`)
            .join("\n\n---\n\n")}`,
    agentNoteFork: { ...note, parts },
    updatedAt: now,
  };
  const prompt = withMessageSenderNote(next, expandAssistantCitationsForProvider(next.text));
  return prompt.length > PROVIDER_SEND_TURN_MAX_INPUT_CHARS ? undefined : next;
};

/** Slash commands and skill mentions only work at the start of a prompt, so they never share one. */
const mayShare = (text: string) =>
  withMessageSenderNote({ createdBy: "agent", creationSource: "mcp" }, text) !== text;

type NoteCaller = {
  readonly caller: Pick<OrchestrationV2AppThread, "id"> | undefined;
  readonly linkedSender: OrchestrationV2LinkedSender | undefined;
  readonly target: Pick<OrchestrationV2AppThread, "id" | "lineage" | "delegatedFrom">;
};

/** Its own thread, or a child it delegated to. */
const ownsThread = ({ caller, linkedSender, target }: NoteCaller) =>
  caller !== undefined
    ? target.id === caller.id ||
      (target.lineage.relationshipToParent === "subagent" &&
        target.lineage.parentThreadId === caller.id)
    : linkedSender !== undefined &&
      target.delegatedFrom?.threadId === linkedSender.threadId &&
      target.delegatedFrom.environmentId === linkedSender.environmentId;

/** Names the agent acting on a queue it does not own, so it reaches only its own notes there. */
export const agentNoteActorFork = (
  input: NoteCaller,
): { readonly agentNoteActor?: AgentNoteSender } =>
  ownsThread(input)
    ? {}
    : {
        agentNoteActor: senderOf(
          input.caller === undefined
            ? { linkedSender: input.linkedSender }
            : { senderThreadId: input.caller.id },
        ),
      };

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
  const { send, linkedSender, target } = input;
  if (send.mode === "steer" || send.mode === "restart") return {};
  if (ownsThread(input)) return {};
  if (send.mode !== "queue" && (yield* input.waitsOnQuestion)) return {};
  const joins =
    // Every send to a delegated thread is its own task, so it keeps its own turn.
    !isDelegatedAppThread(target) &&
    send.freshContext !== true &&
    send.outputSchema === undefined &&
    mayShare(send.message);
  if (!joins) return { mode: "queue" };
  const from =
    input.callerLink ??
    (linkedSender === undefined
      ? "an agent outside T3 Code"
      : formatThreadLink(linkedSender, linkedSender.title));
  return { mode: "queue", agentNoteFork: { from } };
});

/**
 * Upstream's `next` for a `queue` send says to omit `mode` so a running turn sees the next message.
 * An unmarked send to a thread the caller does not own waits instead, so this names `steer`.
 */
export const agentNoteNextFork = (
  input: NoteCaller & {
    readonly send: OrchestratorMcpThreadSendInput;
    readonly delivery: ThreadManagementSendResult["delivery"];
    readonly joined: boolean;
    readonly promote: {
      readonly environmentId?: string;
      readonly threadId: string;
      readonly queuedRunId: string;
    };
  },
): { readonly next?: string } => {
  const { send } = input;
  if (send.mode !== "queue" || send.freshContext || send.outputSchema !== undefined) return {};
  if (ownsThread(input)) return {};
  const nextTime = "If a running turn must see your next message, send it with `mode: 'steer'`.";
  if (input.delivery !== "queued")
    return { next: `The thread was idle, so this started at once. ${nextTime}` };
  const queue = (action: string) =>
    `call \`t3_queue\` with ${JSON.stringify({ action, ...input.promote })}`;
  return {
    next: `Not delivered yet: the thread is mid-turn and will finish that turn without seeing this. If that turn needs it, ${
      input.joined
        ? `${queue("cancel")}, then send it again with \`mode: 'steer'\` and a new \`clientRequestId\``
        : `${queue("promote_to_steer")} now`
    }. Leave it queued only if it is separate, later work. ${nextTime}`,
  };
};

type EmitNote<E> = (
  event: Omit<Extract<OrchestrationV2DomainEvent, { readonly type: "message.updated" }>, "id">,
) => Effect.Effect<unknown, E>;

const noteUpdated = (
  run: OrchestrationV2Run,
  payload: OrchestrationV2ConversationMessage,
  now: DateTime.Utc,
) => ({
  type: "message.updated" as const,
  threadId: run.threadId,
  runId: run.id,
  ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
  providerInstanceId: run.providerInstanceId,
  occurredAt: now,
  payload,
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
  readonly emit: EmitNote<E2>;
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
  const [first, ...rest] = partsOf(waiting, waiting.agentNoteFork);
  const added = { ...senderOf(command), heading: headingOf(note, now), text: command.text };
  const payload = first && withParts(waiting, waiting.agentNoteFork, [first, ...rest, added], now);
  if (payload === undefined) return false;
  yield* input.emit(noteUpdated(run, payload, now));
  return true;
});

/**
 * Keeps an agent on another thread's queue to its own notes: true when this did the whole command,
 * false when the command may act on the whole message. Runs under the thread lock.
 */
export const actOnOwnNotesFork = Effect.fn("actOnOwnNotesFork")(function* <E1, E2, E3>(input: {
  readonly command: OrchestrationV2ServerCommand;
  readonly readQueue: Effect.Effect<Pick<OrchestrationV2ThreadProjection, "runs" | "messages">, E1>;
  readonly emit: EmitNote<E2>;
  readonly refuse: (reason: string) => Effect.Effect<never, E3>;
}) {
  const { command } = input;
  if (!("agentNoteActor" in command) || command.agentNoteActor === undefined) return false;
  const actor = command.agentNoteActor;
  const runId =
    command.type === "queued-message.promote-to-steer" ? command.queuedRunId : command.runId;
  const { runs, messages } = yield* input.readQueue;
  const run = runs.find((candidate) => candidate.id === runId && candidate.status === "queued");
  const waiting = messages.find((message) => message.id === run?.userMessageId);
  if (run === undefined || waiting?.agentNoteFork === undefined) return false;
  const parts = partsOf(waiting, waiting.agentNoteFork);
  const isOwn = (part: AgentNotePart) => sameSender(part, actor);
  if (parts.every(isOwn)) return false;
  const newest = parts.findLast(isOwn);
  if (newest === undefined)
    return yield* input.refuse("This queued message holds only other agents' notes.");
  if (command.type !== "queued-run.edit" && command.type !== "queued-run.cancel")
    return yield* input.refuse(
      "This queued message also holds other agents' notes, so it cannot move for you alone. Cancel yours, then send it again: `steer` if it is urgent.",
    );
  if (command.type === "queued-run.edit" && command.text.startsWith(JOINED_INTRO))
    return yield* input.refuse(
      "Edit again with `text` set to your new note only. The other agents' notes in this message stay as they are.",
    );
  if (command.type === "queued-run.edit" && !(command.text.trim() && mayShare(command.text)))
    return yield* input.refuse(
      "A note that shares a message with other agents' notes cannot be empty or start with a command.",
    );
  const [first, ...rest] = parts.flatMap((part) =>
    !isOwn(part)
      ? [part]
      : command.type === "queued-run.edit" && part === newest
        ? [{ ...part, text: command.text }]
        : [],
  );
  const now = yield* DateTime.now;
  const payload = first && withParts(waiting, waiting.agentNoteFork, [first, ...rest], now);
  if (payload === undefined)
    return yield* input.refuse("The message these notes share would be too long.");
  yield* input.emit(noteUpdated(run, payload, now));
  return true;
});

/** The waiting note a send joined, from the command's own events, so a retry names the same one. */
const joinedNote = (events: ReadonlyArray<OrchestrationV2StoredEvent>, messageId: MessageId) =>
  events.flatMap(({ event }) =>
    event.type === "message.updated" &&
    event.payload.agentNoteFork?.parts !== undefined &&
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
