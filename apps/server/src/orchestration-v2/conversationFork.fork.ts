import type {
  OrchestrationV2AppThread,
  OrchestrationV2ThreadProjection,
  RunId,
} from "@t3tools/contracts";
import type { ProviderAdapterV2TurnInput } from "@t3tools/provider-core/server/ProviderAdapter";

/** A fork copies conversation and checkout settings, not the source's live controls. */
export function freshConversationForkMetadataFork() {
  return {
    issues: [],
    unsettledAt: null,
    limitRecovery: null,
    rollbackRequestId: undefined,
    rollbackFailure: null,
  } satisfies Partial<OrchestrationV2AppThread>;
}

// A subagent thread also records `forkedFrom` (its parent node); only lineage marks a conversation fork.
// Side chats are forks too, but carry their own side-chat context instead of the notice.
// Turn-start harnesses pass partial threads without lineage, so read it defensively.
function isConversationForkFork(thread: OrchestrationV2AppThread) {
  const lineage = thread.lineage as OrchestrationV2AppThread["lineage"] | undefined;
  return lineage?.relationshipToParent === "fork" && lineage.sideChat !== true;
}

/**
 * Tells a fork's agent who it is once per native conversation: on its first turn, and again
 * whenever T3 replaces the native thread. Later turns already carry it in native history.
 */
export function conversationForkContextFork(
  thread: OrchestrationV2AppThread,
  freshNativeThread: boolean,
) {
  if (!isConversationForkFork(thread) || !freshNativeThread) return "";
  const origin = thread.forkedFrom;
  const sourceThreadId = origin?.type === "run" ? origin.threadId : thread.lineage.parentThreadId;
  const cutoff =
    origin == null
      ? "not recorded"
      : origin.type === "run"
        ? `source run ${origin.runId}`
        : origin.type === "node"
          ? `source node ${origin.nodeId}`
          : `source provider thread ${origin.providerThreadId}${origin.providerTurnId ? `, turn ${origin.providerTurnId}` : ""}`;
  return [
    "[T3 Code conversation fork: authoritative current-thread context]",
    `Current thread ID: ${thread.id}`,
    `Source thread ID: ${sourceThreadId ?? "not recorded"}`,
    `Copied history cutoff: ${cutoff}. Later source activity is not part of this fork.`,
    "Copied messages and tool results describe historical source activity. Their thread, run, task and child IDs are not the current thread's identity or owned work.",
    "New children belong to the thread that creates them. Do not resume, poll, steer, interrupt or claim a source-owned child/task as this fork's work. Inspect current ownership before acting on historical IDs.",
    "Conversation state is separate, but the filesystem is not cloned: the fork initially shares the source checkout and branch. Coordinate file and Git changes with other threads using that checkout.",
    "Explicit issue/PR links and watches are not inherited; a PR discovered from the shared branch is a separate association.",
    "[/T3 Code conversation fork]",
  ].join("\n");
}

/**
 * The notice is owed until a non-compact turn on the current native thread carried it: a native
 * `/compact` takes its command unchanged, so the notice waits for the next turn.
 */
export function conversationForkNoticeOwedFork(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
  input: {
    readonly sameNativeThread: boolean;
    readonly acceptedAttempts: ReadonlyArray<{ readonly nativeThreadId?: string | undefined }>;
    readonly nativeInputRunIds: ReadonlySet<RunId>;
    readonly legacyInputRunIds: ReadonlySet<RunId>;
  },
) {
  // Legacy runs (no recorded native id) count only as ProviderTurnStartService's
  // `nativeThreadHasTurns` counts them: on an unreplaced thread with no recorded native ids.
  const held = new Set(
    input.sameNativeThread &&
      !input.acceptedAttempts.some((attempt) => attempt.nativeThreadId !== undefined)
      ? [...input.nativeInputRunIds, ...input.legacyInputRunIds]
      : input.nativeInputRunIds,
  );
  // Turn-start projections load every `/compact` message, not every message.
  const compactMessageIds = new Set(
    projection.messages
      .filter(
        (message) =>
          message.attachments.length === 0 && message.text.trim().toLowerCase() === "/compact",
      )
      .map((message) => message.id),
  );
  return !projection.runs.some(
    (run) => held.has(run.id) && !compactMessageIds.has(run.userMessageId),
  );
}

export function appendConversationForkContextFork(
  context: string,
  notice: string,
  compact: boolean,
) {
  // Native compact adapters need the original command unchanged.
  return [context, compact ? "" : notice].filter((part) => part !== "").join("\n\n");
}

export function conversationForkBudgetFork(context: string, notice: string, compact: boolean) {
  const userText = appendConversationForkContextFork(context, notice, compact);
  if (userText === context) return {};
  return { userText };
}

export function conversationForkTurnInputFork(
  message: ProviderAdapterV2TurnInput["message"],
  missedAttachments: ProviderAdapterV2TurnInput["message"]["attachments"],
  text: string,
  userText: string,
) {
  if (text === userText) return {};
  return {
    message: {
      ...message,
      text,
      ...(missedAttachments.length === 0
        ? {}
        : { attachments: [...missedAttachments, ...message.attachments] }),
    },
    inlineContextLength: text.length - userText.length,
  };
}

/**
 * Replay normalizers use this: recorded transcripts predate the notice, so a frame compares
 * as the turn text without it. Returns `undefined` when the text carries no notice.
 */
export function withoutConversationForkNoticeFork(text: string) {
  const start = text.indexOf("[T3 Code conversation fork:");
  const closing = "[/T3 Code conversation fork]";
  const end = text.indexOf(closing, start);
  if (start === -1 || end === -1) return undefined;
  const before = text.slice(0, start);
  const after = text.slice(end + closing.length);
  // A notice that opens the inline context drops the "User message:" label with it, even
  // inside a wrapper such as `<user_request>`; one appended to context drops its separator.
  return before === "" || !before.endsWith("\n\n")
    ? `${before}${after.replace(/^\n\nUser message:\n/, "")}`
    : `${before.replace(/\n\n$/, "")}${after}`;
}

/** Story stubs record a turn's text without the notice, as upstream specs expect. */
export function noticeFreeTurnTextFork(text: string) {
  const noticeFree = withoutConversationForkNoticeFork(text);
  return noticeFree === undefined ? {} : { text: noticeFree };
}
