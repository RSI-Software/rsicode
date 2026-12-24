import * as Schema from "effect/Schema";

import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthSessionState,
} from "./auth.ts";
import { AssistantCitation } from "./assistantCitations.ts";
import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ChatAttachment, PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "./chatAttachment.ts";
import { ModelSelection } from "./modelSelection.ts";
import { ProviderInteractionMode, RuntimeMode } from "./providerPolicy.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";

/** The whole grant a collaborator link pairs; the server narrows it further to shared threads. */
export const COLLABORATOR_SCOPES = [AuthOrchestrationReadScope, AuthOrchestrationOperateScope];

/** Sharing or widening a share hands that grant out, so the sharer must hold it, as for a pairing link. */
export const COLLABORATOR_SHARE_SCOPES = [AuthAccessWriteScope, ...COLLABORATOR_SCOPES];

/**
 * A share link's session, as its server says; a pairing with the same scopes is not one. A server
 * too old to say leaves every session the host's, and still refuses a collaborator host actions.
 */
export const isCollaboratorSessionFork = (
  session: Pick<AuthSessionState, "collaboratorFork"> | null | undefined,
) => session?.collaboratorFork === true;

// A letter or digit keeps every name a distinct identity once punctuation folds away.
export const CollaboratorNameFork = TrimmedNonEmptyString.check(Schema.isPattern(/[\p{L}\p{N}]/u));

/** A collaborator's agent's lines carry this name, so readers tell it from the person. */
export const collaboratorAgentNameFork = (name: string) => `${name}'s agent`;

/** A GitHub login a person links for their picture; a label only, nothing keys on it. */
export const GitHubLoginFork = Schema.String.check(
  Schema.isPattern(/^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i),
);

/** `send`: messages run as the host's would. `approve`: each waits for the host to send it. */
export const CollaboratorAccessFork = Schema.Literals(["send", "approve"]);
export type CollaboratorAccessFork = typeof CollaboratorAccessFork.Type;

export const CollaboratorShareThreadInputFork = Schema.Struct({
  threadId: ThreadId,
  collaboratorName: CollaboratorNameFork,
  /** Someone shared with before, for another link; absent is a new person, whatever the name. */
  subject: Schema.optional(Schema.String),
  /** Applies to this thread only; absent keeps a re-share's access, else `approve`. */
  access: Schema.optional(CollaboratorAccessFork),
  /** The origin the sharing client reached the server on; the link's base when public. */
  linkBaseUrl: Schema.optional(Schema.String),
  /** "Also save as colleague": the link also carries a colleague invite. */
  colleague: Schema.optional(Schema.Literal(true)),
});
export type CollaboratorShareThreadInputFork = typeof CollaboratorShareThreadInputFork.Type;

export const CollaboratorShareThreadResultFork = Schema.Struct({
  /** An https link when the server has a public address; its page offers the app or the browser. */
  pairingUrl: Schema.String,
  /** No public address was found, so the link reaches this server only from its own network. */
  localOnly: Schema.Boolean,
  /** The collaborator already had a share, so their paired app shows this thread without the link. */
  knownCollaborator: Schema.Boolean,
  /** The name the share went to: a picked collaborator's saved spelling, else the name as typed. */
  collaboratorName: Schema.String,
});
export type CollaboratorShareThreadResultFork = typeof CollaboratorShareThreadResultFork.Type;

export const CollaboratorFork = Schema.Struct({ subject: Schema.String, name: Schema.String });
export type CollaboratorFork = typeof CollaboratorFork.Type;

/**
 * Whose answer an open question waits for: everyone its text names who can answer now, the host as
 * `host`. Absent when it names no collaborator who can: it then waits for the host alone. Empty
 * for the moment between a shared thread's request and its text, when nobody is asked yet.
 */
export const NeededPeopleFork = Schema.Array(CollaboratorFork);

export const CollaboratorShareFork = Schema.Struct({
  ...CollaboratorFork.fields,
  access: CollaboratorAccessFork,
  /** A saved colleague on the host, not a one-time guest; absent from an older host. */
  colleague: Schema.optional(Schema.Literal(true)),
});
export type CollaboratorShareFork = typeof CollaboratorShareFork.Type;

export const PersonMentionFork = Schema.Struct({
  contextId: TrimmedNonEmptyString.check(
    Schema.isMaxLength(128),
    Schema.isPattern(/^[a-z0-9_-]+$/i),
  ),
  subject: TrimmedNonEmptyString,
  name: Schema.String.check(Schema.isMaxLength(200)),
});
export type PersonMentionFork = typeof PersonMentionFork.Type;
const PersonMentionsFork = Schema.Array(PersonMentionFork).check(Schema.isMaxLength(20));

/** Who mentioned: a person, or a thread's agent and the provider instance it ran on. */
export const CollaboratorMentionSenderFork = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("person") }),
  Schema.Struct({
    kind: Schema.Literal("agent"),
    providerInstanceId: ProviderInstanceId,
    driver: ProviderDriverKind,
  }),
]);
export type CollaboratorMentionSenderFork = typeof CollaboratorMentionSenderFork.Type;

export const CollaboratorMentionFork = Schema.Struct({
  threadId: ThreadId,
  messageId: TrimmedNonEmptyString,
  /** The person's name, or the agent's provider name. */
  senderName: Schema.String,
  createdAt: IsoDateTime,
  /** Absent from a server older than agent mentions: a person. */
  sender: Schema.optional(CollaboratorMentionSenderFork),
});
export type CollaboratorMentionFork = typeof CollaboratorMentionFork.Type;
export const CollaboratorReadMentionInputFork = Schema.Struct({
  threadId: ThreadId,
  messageId: TrimmedNonEmptyString,
});
export type CollaboratorReadMentionInputFork = typeof CollaboratorReadMentionInputFork.Type;
export class CollaboratorMentionErrorFork extends Schema.TaggedError<CollaboratorMentionErrorFork>()(
  "CollaboratorMentionErrorFork",
  {
    operation: Schema.Literals(["read-mentions", "read-receipt", "stream-events"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return {
      "read-mentions": "Could not read mentions.",
      "read-receipt": "Could not mark the mention as read.",
      "stream-events": "Could not follow mention updates.",
    }[this.operation];
  }
}

export const CollaboratorThreadSharesInputFork = Schema.Struct({ threadId: ThreadId });

export const CollaboratorThreadSharesResultFork = Schema.Struct({
  sharedWith: Schema.Array(CollaboratorShareFork),
  /** Everyone the host has shared with; empty when a collaborator asks. */
  collaborators: Schema.Array(CollaboratorFork),
  /** The host's display name, else git's user.name; absent when neither is set. */
  host: Schema.optional(Schema.String),
  /** An agent's written `@Name` mentions that person; absent from an older host. */
  marksWrittenNames: Schema.optional(Schema.Literal(true)),
});
export type CollaboratorThreadSharesResultFork = typeof CollaboratorThreadSharesResultFork.Type;

/** Who has the host's threads by guest link, not as a saved colleague: the sidebar's guest marks. */
export const CollaboratorSharesFeedFork = Schema.Struct({
  guests: Schema.Array(
    Schema.Struct({ ...CollaboratorFork.fields, threadIds: Schema.Array(ThreadId) }),
  ),
});
export type CollaboratorSharesFeedFork = typeof CollaboratorSharesFeedFork.Type;

export const CollaboratorUnshareThreadInputFork = Schema.Struct({
  threadId: ThreadId,
  subject: Schema.String,
});
export type CollaboratorUnshareThreadInputFork = typeof CollaboratorUnshareThreadInputFork.Type;

export const CollaboratorSetAccessInputFork = Schema.Struct({
  ...CollaboratorUnshareThreadInputFork.fields,
  access: CollaboratorAccessFork,
});
export type CollaboratorSetAccessInputFork = typeof CollaboratorSetAccessInputFork.Type;

/** A saved colleague joins a team thread, as a hand share the host sees, or leaves a team or hand share. */
export const CollaboratorSetJoinedInputFork = Schema.Struct({
  threadId: ThreadId,
  joined: Schema.Boolean,
});
export type CollaboratorSetJoinedInputFork = typeof CollaboratorSetJoinedInputFork.Type;

/**
 * A collaborator's message waiting for the host, or one the host answered, until its author clears
 * it. `granted` answers only an ask for access.
 */
export const CollaboratorMessageFork = Schema.Struct({
  id: TrimmedNonEmptyString,
  threadId: ThreadId,
  subject: Schema.String,
  name: Schema.String,
  /** Empty for an ask for access. */
  text: Schema.String,
  submittedAt: IsoDateTime,
  outcome: Schema.optional(Schema.Literals(["dismissed", "granted"])),
  /** "Ask the agent": once the host sends it, the agent answers it. */
  forceReplyFork: Schema.optional(Schema.Literal(true)),
  /** An ask for Can send on this thread, not a message; the host's send grants it. */
  asksAccessFork: Schema.optional(Schema.Literal("send")),
  /** Stored as the thread's own until the host sends it; a dismissed message has none. */
  attachments: Schema.optional(Schema.Array(ChatAttachment)),
  mentionsFork: Schema.optional(PersonMentionsFork),
});
export type CollaboratorMessageFork = typeof CollaboratorMessageFork.Type;

// As long as the host may send, less room for the attribution the agent reads with it.
const COLLABORATOR_MESSAGE_MAX_LENGTH = PROVIDER_SEND_TURN_MAX_INPUT_CHARS - 1_000;

export const CollaboratorMessageText = TrimmedNonEmptyString.check(
  Schema.isMaxLength(COLLABORATOR_MESSAGE_MAX_LENGTH),
);

export const CollaboratorSubmitMessageInputFork = Schema.Union([
  Schema.Struct({
    threadId: ThreadId,
    text: CollaboratorMessageText,
    /** Set by a flush from the sender's queue, so a repeat delivery waits once. */
    id: Schema.optional(TrimmedNonEmptyString),
    forceReplyFork: Schema.optional(Schema.Literal(true)),
    /** Pending uploads to the host; the host stores them with the message. */
    attachments: Schema.optional(Schema.Array(ChatAttachment)),
    mentionsFork: Schema.optional(PersonMentionsFork),
    /** The collaborator's agent wrote it; the host names it as theirs. */
    agentFork: Schema.optional(Schema.Literal(true)),
  }),
  /** Asks the host for Can send on the thread; it waits once, as a message does. */
  Schema.Struct({ threadId: ThreadId, asksAccessFork: Schema.Literal("send") }),
]);
export type CollaboratorSubmitMessageInputFork = typeof CollaboratorSubmitMessageInputFork.Type;

const ResolvedMessage = { threadId: ThreadId, messageId: TrimmedNonEmptyString };

/**
 * The host sends, dismisses, or replies in the thread with `text`, which the agent reads as said
 * to the person; sending an ask for access grants it, and it takes no reply. A collaborator may
 * only dismiss, withdrawing or clearing their own.
 */
export const CollaboratorResolveMessageInputFork = Schema.Union([
  Schema.Struct({ ...ResolvedMessage, decision: Schema.Literals(["send", "dismiss"]) }),
  Schema.Struct({
    ...ResolvedMessage,
    decision: Schema.Literal("reply"),
    text: CollaboratorMessageText,
    attachments: Schema.optional(Schema.Array(ChatAttachment)),
    mentionsFork: Schema.optional(PersonMentionsFork),
  }),
]);
export type CollaboratorResolveMessageInputFork = typeof CollaboratorResolveMessageInputFork.Type;

export const COLLABORATOR_DRAFT_TEXT_MAX_CHARS = 4_000;
export const COLLABORATOR_DRAFT_CHIPS_MAX = 20;
// Matches composer context labels; `composerContext.ts` imports this file, so it cannot be shared.
const COLLABORATOR_DRAFT_CHIP_LABEL_MAX_CHARS = 200;

/** A read-only copy of an unsent draft: its text, and a kind and label for each context in it. */
export const CollaboratorDraftFork = Schema.Struct({
  /** The draft's end when it runs past the cap, the part the writer is working on. */
  text: Schema.String.check(Schema.isMaxLength(COLLABORATOR_DRAFT_TEXT_MAX_CHARS)),
  truncated: Schema.Boolean,
  chips: Schema.Array(
    Schema.Struct({
      kind: Schema.String.check(Schema.isMaxLength(40)),
      label: Schema.String.check(Schema.isMaxLength(COLLABORATOR_DRAFT_CHIP_LABEL_MAX_CHARS)),
    }),
  ).check(Schema.isMaxLength(COLLABORATOR_DRAFT_CHIPS_MAX)),
  /** Where `text` holds a context's generated label, so others can show it in their language. */
  inline: Schema.optional(
    Schema.Array(
      Schema.Struct({
        start: NonNegativeInt,
        end: NonNegativeInt,
        kind: Schema.String.check(Schema.isMaxLength(40)),
      }),
    ).check(Schema.isMaxLength(COLLABORATOR_DRAFT_CHIPS_MAX)),
  ),
  /** Passages of this thread the draft cites, so others see them marked inline. */
  citations: Schema.optional(
    Schema.Array(AssistantCitation).check(Schema.isMaxLength(COLLABORATOR_DRAFT_CHIPS_MAX)),
  ),
});
export type CollaboratorDraftFork = typeof CollaboratorDraftFork.Type;

/** Someone writing in a shared thread's composer: a collaborator, or the host, who has no name. */
export const CollaboratorTypistFork = Schema.Struct({
  subject: Schema.String,
  name: Schema.optional(Schema.String),
  /** Absent from an older client, which shows only that they are typing. */
  draft: Schema.optional(CollaboratorDraftFork),
  device: Schema.optional(Schema.String),
});
export type CollaboratorTypistFork = typeof CollaboratorTypistFork.Type;

/** `shared`: someone else can see this thread, so its composer heartbeats with its draft. */
export const CollaboratorTypingStateFork = Schema.Struct({
  shared: Schema.Boolean,
  /** A team thread this viewer has not joined: it heartbeats with no draft and sees none. */
  presenceOnly: Schema.optional(Schema.Literal(true)),
  typists: Schema.Array(CollaboratorTypistFork),
  /** A collaborator's own name, so their client knows which sent messages are theirs. */
  you: Schema.optional(Schema.String),
  /** A collaborator's own subject, so their client offers edits only on lines they wrote. */
  yourSubject: Schema.optional(Schema.String),
  /** Everyone the thread is shared with, in the order they joined, so every client colours them alike. */
  people: Schema.optional(Schema.Array(Schema.String)),
});
export type CollaboratorTypingStateFork = typeof CollaboratorTypingStateFork.Type;

/**
 * A presence heartbeat: while a draft is open (`typing`), or while the thread is open in a
 * focused window its user recently used (`viewing`). Neither leaves; the server also forgets a
 * person it stops hearing from.
 */
export const CollaboratorSetTypingInputFork = Schema.Struct({
  threadId: ThreadId,
  typing: Schema.Boolean,
  /** Absent from an older client, which reports only typing. */
  viewing: Schema.optional(Schema.Boolean),
  draft: Schema.optional(CollaboratorDraftFork),
  /** One per open composer, so a person's devices never replace or stop each other's draft. */
  device: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
});
export type CollaboratorSetTypingInputFork = typeof CollaboratorSetTypingInputFork.Type;

/** `typing` implies viewing; `away` is a participant not looking now. */
export const CollaboratorPresenceStateFork = Schema.Literals(["typing", "viewing", "away"]);
export type CollaboratorPresenceStateFork = typeof CollaboratorPresenceStateFork.Type;

/** One other person in a thread: the host's subject is `host`, and may carry no name. */
export const CollaboratorParticipantFork = Schema.Struct({
  subject: Schema.String,
  name: Schema.optional(Schema.String),
  state: CollaboratorPresenceStateFork,
});
export type CollaboratorParticipantFork = typeof CollaboratorParticipantFork.Type;

/** Every thread this session reads that has another participant; never a draft. */
export const CollaboratorPresenceFeedFork = Schema.Array(
  Schema.Struct({ threadId: ThreadId, people: Schema.Array(CollaboratorParticipantFork) }),
);
export type CollaboratorPresenceFeedFork = typeof CollaboratorPresenceFeedFork.Type;

/** Who wrote a user message the host's agent got in a shared thread. Only the server sets it. */
export const CollaboratorAttributionFork = Schema.Struct({
  name: Schema.String,
  /** The collaborator's own words; the message text carries the attributed form the agent reads. */
  text: Schema.String,
  /** The signed-in author, who alone may change the line; absent on the host's and older lines. */
  subject: Schema.optional(Schema.String),
  /** Set when the message waited for approval and the host sent it. */
  sentByHost: Schema.optional(Schema.Literal(true)),
  /** The host's own message in a shared thread: named for the agent, shown as the host's. */
  host: Schema.optional(Schema.Literal(true)),
  /** The host's reply to a waiting message, which the agent never got: its author and words. */
  replyTo: Schema.optional(Schema.Struct({ name: Schema.String, text: Schema.String })),
  /** A collaborator's client claims its agent wrote it; the server names that agent instead. */
  agent: Schema.optional(Schema.Literal(true)),
});
export type CollaboratorAttributionFork = typeof CollaboratorAttributionFork.Type;

export class CollaboratorThreadMissingErrorFork extends Schema.TaggedError<CollaboratorThreadMissingErrorFork>()(
  "CollaboratorThreadMissingErrorFork",
  { threadId: ThreadId },
) {
  override get message(): string {
    return "This thread no longer exists.";
  }
}

export class CollaboratorShareErrorFork extends Schema.TaggedError<CollaboratorShareErrorFork>()(
  "CollaboratorShareErrorFork",
  {
    operation: Schema.Literals([
      "read-thread",
      "pair",
      "record-share",
      "remove-share",
      "drop-ask",
      "drop-messages",
      "read-shares",
    ]),
    /** Absent for a colleague-only invite link. */
    threadId: Schema.optional(ThreadId),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Could not share the thread.";
  }
}

export class CollaboratorUnshareErrorFork extends Schema.TaggedError<CollaboratorUnshareErrorFork>()(
  "CollaboratorUnshareErrorFork",
  {
    operation: Schema.Literals(["freeze-share", "read-shares"]),
    threadId: ThreadId,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Could not stop sharing.";
  }
}

export class CollaboratorAccessErrorFork extends Schema.TaggedError<CollaboratorAccessErrorFork>()(
  "CollaboratorAccessErrorFork",
  /** No cause when the thread is not shared live with the subject. */
  { threadId: ThreadId, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return "Could not change access.";
  }
}

export class CollaboratorMessageMissingErrorFork extends Schema.TaggedError<CollaboratorMessageMissingErrorFork>()(
  "CollaboratorMessageMissingErrorFork",
  { messageId: Schema.String },
) {
  override get message(): string {
    return "That message was already sent or dismissed.";
  }
}

export class CollaboratorAskReplyErrorFork extends Schema.TaggedError<CollaboratorAskReplyErrorFork>()(
  "CollaboratorAskReplyErrorFork",
  { messageId: Schema.String },
) {
  override get message(): string {
    return "An ask for access takes no reply.";
  }
}

export class CollaboratorMessageBusyErrorFork extends Schema.TaggedError<CollaboratorMessageBusyErrorFork>()(
  "CollaboratorMessageBusyErrorFork",
  { threadId: ThreadId },
) {
  override get message(): string {
    return "Wait for the host to answer your earlier messages.";
  }
}

export class CollaboratorMessageDeliveryErrorFork extends Schema.TaggedError<CollaboratorMessageDeliveryErrorFork>()(
  "CollaboratorMessageDeliveryErrorFork",
  {
    operation: Schema.optional(
      Schema.Literals([
        "grant-access",
        "record-outcome",
        "record-message",
        "read-receipt",
        "drop-messages",
        "dispatch-message",
        "read-messages",
        "claim-attachments",
      ]),
    ),
    threadId: ThreadId,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Could not deliver the message.";
  }
}

export const CollaboratorMessageErrorFork = Schema.Union([
  CollaboratorMessageMissingErrorFork,
  CollaboratorAskReplyErrorFork,
  CollaboratorMessageBusyErrorFork,
  CollaboratorMessageDeliveryErrorFork,
]);
export type CollaboratorMessageErrorFork = typeof CollaboratorMessageErrorFork.Type;

/**
 * A saved colleague: their server and this one each hold a collaborator grant for the other, so
 * either side shares a thread with no link. Access stays per thread, as for any collaborator.
 */
export const ColleagueFork = Schema.Struct({
  /** Their collaborator subject here: what shares, sessions, and removal key on. */
  subject: Schema.String,
  name: Schema.String,
  /** Their environment; a client attaches it and reads its shared threads as theirs. */
  environmentId: EnvironmentId,
  /** Where their server answered when they were saved. */
  url: Schema.String,
  savedAt: IsoDateTime,
  /** The threads shared live with them from here. */
  threadIds: Schema.Array(ThreadId),
  /** The GitHub login they linked, for their picture; absent when they linked none. */
  githubLogin: Schema.optional(GitHubLoginFork),
  /** The subject their server holds this one under; a merge there changes it. */
  theirSubject: Schema.optional(Schema.String),
  /** When their last app session here closed; absent until one has. */
  lastSeenAt: Schema.optional(IsoDateTime),
});
export type ColleagueFork = typeof ColleagueFork.Type;

/** One server's collaborator grant for the other's, carried once by the accepting client. */
export const ColleagueGrantFork = Schema.Struct({
  environmentId: EnvironmentId,
  /** The issuing server's http(s) origin, as public as it knows. */
  url: Schema.String,
  /** The subject the token carries on the issuing server. */
  subject: Schema.String,
  token: Schema.RedactedFromValue(TrimmedNonEmptyString),
  /** The name the issuing server's owner goes by; absent from older servers. */
  name: Schema.optional(CollaboratorNameFork),
  /** Step 1 only: this grant's id on the issuing server, for the client to hand to `connect`. */
  grantId: Schema.optional(Schema.String),
});
export type ColleagueGrantFork = typeof ColleagueGrantFork.Type;

/** Accept step 1, on the accepting client's own server: a grant for the sharer. */
export const ColleagueInviteInputFork = Schema.Struct({
  /** The sharer's environment, from the descriptor of the host the client just paired with. */
  environmentId: EnvironmentId,
  /** What this side calls the sharer. */
  name: CollaboratorNameFork,
  linkBaseUrl: Schema.optional(Schema.String),
  /** A copy from another of my environments: the subject this server holds this person under. */
  subject: Schema.optional(Schema.String),
  /** A copy: when that environment saved the machine; a removal here since then refuses it. */
  savedAt: Schema.optional(IsoDateTime),
});
export type ColleagueInviteInputFork = typeof ColleagueInviteInputFork.Type;

/** Settings → Colleagues → Invite colleague: a link that saves both sides and shares no thread. */
export const ColleagueInviteLinkInputFork = Schema.Struct({
  name: CollaboratorNameFork,
  linkBaseUrl: Schema.optional(Schema.String),
});
export type ColleagueInviteLinkInputFork = typeof ColleagueInviteLinkInputFork.Type;

export const ColleagueInviteLinkResultFork = Schema.Struct({
  pairingUrl: Schema.String,
  localOnly: Schema.Boolean,
});
export type ColleagueInviteLinkResultFork = typeof ColleagueInviteLinkResultFork.Type;

/** Accept step 2, on the sharer's server over the collaborator session: answers with its grant. */
export const ColleagueSaveInputFork = Schema.Struct({
  grant: ColleagueGrantFork,
  linkBaseUrl: Schema.optional(Schema.String),
  /** The link's colleague invite; it binds to the first machine that saves with it. */
  invite: Schema.optional(TrimmedNonEmptyString),
});
export type ColleagueSaveInputFork = typeof ColleagueSaveInputFork.Type;

/** Step 2's answer: the sharer's grant, and whether the sharer's server reached the caller's. */
export const ColleagueSaveResultFork = Schema.Struct({
  ...ColleagueGrantFork.fields,
  /** False when the step 1 grant's address did not answer as its environment; absent from older servers. */
  returnReachable: Schema.optional(Schema.Boolean),
});
export type ColleagueSaveResultFork = typeof ColleagueSaveResultFork.Type;

/** Accept step 3, on the accepting client's own server: keeps the sharer's grant. */
export const ColleagueConnectInputFork = Schema.Struct({
  /** The `subject` of step 1's grant. */
  subject: Schema.String,
  name: CollaboratorNameFork,
  grant: ColleagueGrantFork,
  /** Step 1's `grantId`; a server that keeps colleagues refuses a connect without it. */
  grantId: Schema.optional(Schema.String),
});
export type ColleagueConnectInputFork = typeof ColleagueConnectInputFork.Type;

export const ColleagueRemoveInputFork = Schema.Struct({ subject: Schema.String });
export type ColleagueRemoveInputFork = typeof ColleagueRemoveInputFork.Type;

/**
 * A copy's removal: each machine and the save its refusal was about. Removes only while no machine
 * of the person here was saved since. Its own method, so an older server rejects it, never removes.
 */
export const ColleagueRemoveIfStaleInputFork = Schema.Struct({
  subject: Schema.String,
  refused: Schema.Array(Schema.Struct({ environmentId: Schema.String, savedAt: IsoDateTime })),
});
export type ColleagueRemoveIfStaleInputFork = typeof ColleagueRemoveIfStaleInputFork.Type;

/** One machine of a colleague; `environmentId` may go only while they have one. */
export const ColleagueMachineInputFork = Schema.Struct({
  subject: Schema.String,
  environmentId: Schema.optional(EnvironmentId),
});
export type ColleagueMachineInputFork = typeof ColleagueMachineInputFork.Type;

export const ColleagueRemoveResultFork = Schema.Struct({
  /** At least one of their machines confirmed it dropped this side; false when none did. */
  endedThere: Schema.Boolean,
});
export type ColleagueRemoveResultFork = typeof ColleagueRemoveResultFork.Type;

/** A one-time code for this client to pair with a colleague's server as the saved colleague. */
export const ColleagueClientPairingFork = Schema.Struct({
  environmentId: EnvironmentId,
  url: Schema.String,
  credential: TrimmedNonEmptyString,
  expiresAt: IsoDateTime,
});
export type ColleagueClientPairingFork = typeof ColleagueClientPairingFork.Type;

export const ColleagueShareThreadInputFork = Schema.Struct({
  threadId: ThreadId,
  subject: Schema.String,
  access: Schema.optional(CollaboratorAccessFork),
});
export type ColleagueShareThreadInputFork = typeof ColleagueShareThreadInputFork.Type;

/** A message for a colleague's thread, kept on this server until their machine is back. */
export const ColleagueQueuedMessageFork = Schema.Struct({
  id: TrimmedNonEmptyString,
  /** The colleague's environment, which hosts the thread. */
  environmentId: EnvironmentId,
  threadId: ThreadId,
  text: Schema.String,
  queuedAt: IsoDateTime,
  /** Stored on this server; a flush copies them to the colleague's. */
  attachments: Schema.optional(Schema.Array(ChatAttachment)),
  mentionsFork: Schema.optional(PersonMentionsFork),
  /** Queued by the user's agent (`t3_colleague_thread_send`), so it goes out as theirs. */
  agentFork: Schema.optional(Schema.Literal(true)),
  /** Leaves the thread instead of sending; its text is empty. */
  leaveFork: Schema.optional(Schema.Literal(true)),
});
export type ColleagueQueuedMessageFork = typeof ColleagueQueuedMessageFork.Type;

export const ColleagueQueueMessageInputFork = Schema.Union([
  Schema.Struct({
    environmentId: EnvironmentId,
    threadId: ThreadId,
    text: CollaboratorMessageText,
    /** Pending uploads to this server. */
    attachments: Schema.optional(Schema.Array(ChatAttachment)),
    mentionsFork: Schema.optional(PersonMentionsFork),
  }),
  Schema.Struct({
    environmentId: EnvironmentId,
    threadId: ThreadId,
    leaveFork: Schema.Literal(true),
  }),
]);
export type ColleagueQueueMessageInputFork = typeof ColleagueQueueMessageInputFork.Type;

export const ColleagueUnqueueMessageInputFork = Schema.Struct({
  id: TrimmedNonEmptyString,
  /** Its sender's removal after delivery, which a claim does not stop. */
  delivered: Schema.optional(Schema.Literal(true)),
});
export type ColleagueUnqueueMessageInputFork = typeof ColleagueUnqueueMessageInputFork.Type;

/** Claims a queued message for one sender. */
export const ColleagueClaimMessageInputFork = Schema.Struct({
  id: TrimmedNonEmptyString,
  /** The sender knows a queued leave; an older one would send its empty text. */
  leaveFork: Schema.optional(Schema.Literal(true)),
});
export type ColleagueClaimMessageInputFork = typeof ColleagueClaimMessageInputFork.Type;

/** One id for a collaborator message on either path, so the thread's receipt sees it once. */
export const collaboratorMessageCommandId = (id: string) => `collaborator-message:${id}`;

export class ColleagueMissingErrorFork extends Schema.TaggedError<ColleagueMissingErrorFork>()(
  "ColleagueMissingErrorFork",
  { subject: Schema.String },
) {
  override get message(): string {
    return "That colleague is not saved here.";
  }
}

export class ColleagueStorageErrorFork extends Schema.TaggedError<ColleagueStorageErrorFork>()(
  "ColleagueStorageErrorFork",
  {
    operation: Schema.optional(
      Schema.Literals([
        "claim-attachments",
        "queue-message",
        "claim-message",
        "remove-message",
        "read-outbox",
        "rename",
        "rename-colleague",
        "link-colleague-github",
        "read-own-github",
        "read-shares",
        "read-removals",
        "read-saved-at",
        "read-sessions",
        "read-colleagues",
        "read-step-one-grants",
        "end-step-one-grant",
        "clear-step-one-grant",
        "merge-shares",
        "move-messages",
      ]),
    ),
    threadId: Schema.optional(ThreadId),
    subject: Schema.optional(Schema.String),
    /** The queued message or colleague environment a removal targeted. */
    queueId: Schema.optional(Schema.String),
    environmentId: Schema.optional(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Could not read or save colleagues.";
  }
}

export class ColleagueSelfErrorFork extends Schema.TaggedError<ColleagueSelfErrorFork>()(
  "ColleagueSelfErrorFork",
  {},
) {
  override get message(): string {
    return "That is this environment.";
  }
}

export class ColleagueOwnGrantErrorFork extends Schema.TaggedError<ColleagueOwnGrantErrorFork>()(
  "ColleagueOwnGrantErrorFork",
  {},
) {
  override get message(): string {
    return "That grant is from this environment.";
  }
}

export class ColleagueNotCollaboratorErrorFork extends Schema.TaggedError<ColleagueNotCollaboratorErrorFork>()(
  "ColleagueNotCollaboratorErrorFork",
  {},
) {
  override get message(): string {
    return "That subject is not a collaborator's.";
  }
}

export class ColleagueNotInvitedErrorFork extends Schema.TaggedError<ColleagueNotInvitedErrorFork>()(
  "ColleagueNotInvitedErrorFork",
  {},
) {
  override get message(): string {
    return "This link does not invite you as a colleague, or its invite was already used.";
  }
}

/** Refused because this server's user removed that machine; only this tells a client to drop it. */
export class ColleagueRemovedErrorFork extends Schema.TaggedError<ColleagueRemovedErrorFork>()(
  "ColleagueRemovedErrorFork",
  { environmentId: Schema.String },
) {
  // The not-invited copy: an HTTP refusal reads the same to a caller on an older build.
  override get message(): string {
    return new ColleagueNotInvitedErrorFork().message;
  }
}

/** The calling grant holds none of the collaborator scopes. */
export class ColleagueNoScopeErrorFork extends Schema.TaggedError<ColleagueNoScopeErrorFork>()(
  "ColleagueNoScopeErrorFork",
  {},
) {
  override get message(): string {
    return "That grant cannot attach a client.";
  }
}

export class ColleagueSavedAsAnotherErrorFork extends Schema.TaggedError<ColleagueSavedAsAnotherErrorFork>()(
  "ColleagueSavedAsAnotherErrorFork",
  {},
) {
  override get message(): string {
    return "That environment is saved here as another colleague.";
  }
}

export class ColleagueNotHttpErrorFork extends Schema.TaggedError<ColleagueNotHttpErrorFork>()(
  "ColleagueNotHttpErrorFork",
  {},
) {
  override get message(): string {
    return "Their address is not an http or https address.";
  }
}

/** `origin` is the address's scheme and host only. */
export class ColleaguePublicHttpErrorFork extends Schema.TaggedError<ColleaguePublicHttpErrorFork>()(
  "ColleaguePublicHttpErrorFork",
  { origin: Schema.String },
) {
  override get message(): string {
    return `${this.origin} is public plain http.`;
  }
}

export class ColleagueSilentErrorFork extends Schema.TaggedError<ColleagueSilentErrorFork>()(
  "ColleagueSilentErrorFork",
  { colleague: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `${this.colleague}'s server did not answer.`;
  }
}

/** Their server answered 401 or 403 to this side's grant. */
export class ColleagueRevokedErrorFork extends Schema.TaggedError<ColleagueRevokedErrorFork>()(
  "ColleagueRevokedErrorFork",
  { colleague: Schema.String },
) {
  override get message(): string {
    return `${this.colleague}'s server no longer accepts this one.`;
  }
}

export class ColleagueRemoteErrorFork extends Schema.TaggedError<ColleagueRemoteErrorFork>()(
  "ColleagueRemoteErrorFork",
  { colleague: Schema.String, status: Schema.Number },
) {
  override get message(): string {
    return `${this.colleague}'s server answered ${this.status}.`;
  }
}

/** Their T3 Code predates what this side asked of it. */
export class ColleagueOutdatedErrorFork extends Schema.TaggedError<ColleagueOutdatedErrorFork>()(
  "ColleagueOutdatedErrorFork",
  { colleague: Schema.String },
) {
  override get message(): string {
    return `${this.colleague}'s T3 Code is too old for this. Ask ${this.colleague} to update it.`;
  }
}

export class ColleagueUnknownShapeErrorFork extends Schema.TaggedError<ColleagueUnknownShapeErrorFork>()(
  "ColleagueUnknownShapeErrorFork",
  { colleague: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `${this.colleague}'s server answered in an unknown shape.`;
  }
}

/** A withdraw that came after a sender claimed the message. */
export class ColleagueMessageSendingErrorFork extends Schema.TaggedError<ColleagueMessageSendingErrorFork>()(
  "ColleagueMessageSendingErrorFork",
  { queueId: Schema.String },
) {
  override get message(): string {
    return "That message is already sending.";
  }
}

export const ColleagueErrorFork = Schema.Union([
  ColleagueMissingErrorFork,
  ColleagueMessageSendingErrorFork,
  ColleagueStorageErrorFork,
  ColleagueSelfErrorFork,
  ColleagueOwnGrantErrorFork,
  ColleagueNotCollaboratorErrorFork,
  ColleagueNotInvitedErrorFork,
  ColleagueRemovedErrorFork,
  ColleagueNoScopeErrorFork,
  ColleagueSavedAsAnotherErrorFork,
  ColleagueNotHttpErrorFork,
  ColleaguePublicHttpErrorFork,
  ColleagueSilentErrorFork,
  ColleagueRevokedErrorFork,
  ColleagueRemoteErrorFork,
  ColleagueOutdatedErrorFork,
  ColleagueUnknownShapeErrorFork,
]);
export type ColleagueErrorFork = typeof ColleagueErrorFork.Type;

/** A colleague's thread on their environment, which a thread forked from it links back to. */
export const ColleagueThreadOriginFork = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
});
export type ColleagueThreadOriginFork = typeof ColleagueThreadOriginFork.Type;

/** One message of a colleague's thread, as this device read it. */
export const ColleagueThreadMessageFork = Schema.Struct({
  role: Schema.Literals(["user", "assistant"]),
  /** What the thread showed: a person's own words, never the attributed form the agent read. */
  text: Schema.String,
  createdAt: IsoDateTime,
  /** Copies of the message's images and files, as pending uploads on this server. */
  attachments: Schema.optional(Schema.Array(ChatAttachment)),
  /** Who wrote a user message, when not the person forking it. */
  author: Schema.optional(TrimmedNonEmptyString),
  /** The waiting message a user message replies to. */
  replyTo: CollaboratorAttributionFork.fields.replyTo,
});
export type ColleagueThreadMessageFork = typeof ColleagueThreadMessageFork.Type;

/** Forks a colleague's thread into a project here: a new thread holding its messages. */
export const ColleagueForkThreadInputFork = Schema.Struct({
  /** The new thread's id, which the client mints. */
  threadId: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  origin: ColleagueThreadOriginFork,
  hostName: TrimmedNonEmptyString,
  originTitle: TrimmedNonEmptyString,
  /** Empty when this device holds no copy: the new thread then only links to the original. */
  messages: Schema.Array(ColleagueThreadMessageFork).check(Schema.isMaxLength(10_000)),
  /** The copy lacks the thread's oldest messages. */
  partial: Schema.Boolean,
  /** Names of the images and files this device could not copy, which the notice lists. */
  missingAttachments: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
});
export type ColleagueForkThreadInputFork = typeof ColleagueForkThreadInputFork.Type;

export class ColleagueForkThreadErrorFork extends Schema.TaggedError<ColleagueForkThreadErrorFork>()(
  "ColleagueForkThreadErrorFork",
  {
    stage: Schema.Literals(["create-thread", "write-history"]),
    threadId: ThreadId,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Could not fork the thread to this machine.";
  }
}

/** Server-to-server routes a colleague's server calls with its grant here. */
export const COLLEAGUE_PAIR_CLIENT_ROUTE_FORK = "/api/fork/colleague/pair-client";
export const COLLEAGUE_FORGET_ROUTE_FORK = "/api/fork/colleague/forget";
/** Each side tells the other the name it goes by, and hears theirs back. */
export const COLLEAGUE_NAME_ROUTE_FORK = "/api/fork/colleague/name";

/**
 * A saved machine vouches for another machine of its owner's person: the body is that machine's
 * grant for the called server, which probes it before filing it under the caller's subject.
 */
export const COLLEAGUE_ADD_MACHINE_ROUTE_FORK = "/api/fork/colleague/add-machine";
/** Answers who a grant's token is on this server, so a vouched grant can be checked. */
export const COLLEAGUE_PROBE_ROUTE_FORK = "/api/fork/colleague/probe";
/**
 * Set to `removed` on the probe's 401 when this server's user removed the calling machine: its own
 * record, which no proxy or race can send.
 */
export const COLLEAGUE_REFUSED_HEADER_FORK = "t3-colleague-refused";

/** The probing machine names itself, so a refusal can say whether this server removed it. */
export const ColleagueProbeInputFork = Schema.Struct({ environmentId: EnvironmentId });

export const ColleagueAddMachineInputFork = Schema.Struct({ grant: ColleagueGrantFork });
export type ColleagueAddMachineInputFork = typeof ColleagueAddMachineInputFork.Type;

export const ColleagueProbeAnswerFork = Schema.Struct({
  environmentId: EnvironmentId,
  subject: Schema.String,
  /** The machine a join minted the grant for; null for any other token. */
  recipient: Schema.NullOr(EnvironmentId),
});

/** My app carries another of my environments' grant to a colleague machine saved here. */
export const ColleagueVouchInputFork = Schema.Struct({
  /** The colleague machine to carry the grant to. */
  environmentId: EnvironmentId,
  grant: ColleagueGrantFork,
});
export type ColleagueVouchInputFork = typeof ColleagueVouchInputFork.Type;

/**
 * The caller's name on the way in; the answering server's on the way back. An absent login means
 * none is linked, which is all an older server can say.
 */
export const ColleagueNameFork = Schema.Struct({
  name: Schema.optional(CollaboratorNameFork),
  githubLogin: Schema.optional(GitHubLoginFork),
  /** In an answer: the subject the answering server holds the caller under. */
  subject: Schema.optional(Schema.String),
});
export type ColleagueNameFork = typeof ColleagueNameFork.Type;

/** Query param on a `t3code://pair` link naming the thread to open after pairing. */
export const COLLABORATOR_THREAD_LINK_PARAM = "thread";

/** Query param on a `t3code://pair` link holding a colleague invite: accepting saves both sides. */
export const COLLEAGUE_INVITE_LINK_PARAM = "colleague";

/** Query param on a collaborator link: the name its host goes by, for the accept question. */
export const COLLABORATOR_HOST_LINK_PARAM = "from";
