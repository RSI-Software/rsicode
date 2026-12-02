// Fork-only: pull-request attachment RPC registrations, spread into upstream `rpc.ts` through
// marked hooks. The method names are literals rather than `WS_METHODS`, because importing
// `rpc.ts` from a top-level sibling would read `WS_METHODS` before its initialisation.
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { AttachmentCreateUploadUrlResult } from "./assets.ts";
import { EnvironmentAuthorizationError } from "./auth.ts";
import {
  PullRequestAttachmentCreateUploadUrlInput,
  PullRequestAttachmentUploadInput,
  PullRequestAttachmentUploadResult,
  PullRequestOperationError,
  PullRequestUnavailableError,
} from "./pullRequest.ts";

import { EnvironmentId, NonNegativeInt, ThreadId } from "./baseSchemas.ts";
import { IssueOperationError, IssueRef, IssueSummary, IssueUnavailableError } from "./issue.ts";

/** A chat chip's title and state; the server batches every chip's read into one tracker call. */
export const issueSummaryRpcFork = {
  methodNames: { issuesSummaryFork: "issues.summaryFork" } as const,
  rpcs: [
    Rpc.make("issues.summaryFork", {
      payload: IssueRef,
      success: IssueSummary,
      error: Schema.Union([
        IssueUnavailableError,
        IssueOperationError,
        EnvironmentAuthorizationError,
      ]),
    }),
  ] as const,
};

/** Activity readers observe edits without subscribing to turn-only revisions. */
export const pullRequestActivityRpcFork = {
  methodNames: {
    pullRequestsSubscribeActivityRefreshesFork: "pullRequests.subscribeActivityRefreshesFork",
  } as const,
  rpcs: [
    Rpc.make("pullRequests.subscribeActivityRefreshesFork", {
      payload: Schema.Struct({}),
      success: NonNegativeInt,
      error: EnvironmentAuthorizationError,
      stream: true,
    }),
  ] as const,
};

const PullRequestAttachmentRpcErrorFork = Schema.Union([
  PullRequestUnavailableError,
  PullRequestOperationError,
  EnvironmentAuthorizationError,
]);

const WsPullRequestsCreateAttachmentUploadUrlRpcFork = Rpc.make(
  "pullRequests.createAttachmentUploadUrl",
  {
    payload: PullRequestAttachmentCreateUploadUrlInput,
    success: AttachmentCreateUploadUrlResult,
    error: PullRequestAttachmentRpcErrorFork,
  },
);

const WsPullRequestsUploadAttachmentRpcFork = Rpc.make("pullRequests.uploadAttachment", {
  payload: PullRequestAttachmentUploadInput,
  success: PullRequestAttachmentUploadResult,
  error: PullRequestAttachmentRpcErrorFork,
});

/**
 * Spread into the upstream `WS_METHODS` collection and `WsRpcGroup` through the
 * marked hooks in `rpc.ts` (`upstream-fixes/pr-attachment-rpc-*`).
 */
export const pullRequestAttachmentRpcFork = {
  methodNames: {
    pullRequestsCreateAttachmentUploadUrl: "pullRequests.createAttachmentUploadUrl",
    pullRequestsUploadAttachment: "pullRequests.uploadAttachment",
  } as const,
  rpcs: [
    WsPullRequestsCreateAttachmentUploadUrlRpcFork,
    WsPullRequestsUploadAttachmentRpcFork,
  ] as const,
};

// Server-side sidebar thread groups (thread-ordering); the schemas and the one
// mutation reducer live in `threadGroups.fork.ts`.
import {
  ThreadGroupErrorFork,
  ThreadGroupMutationFork,
  ThreadGroupsSnapshotFork,
} from "./threadGroups.fork.ts";

/**
 * Spread into the upstream `WS_METHODS` collection and `WsRpcGroup` through the
 * marked hooks in `rpc.ts` (`thread-ordering/thread-groups-rpc-*`).
 */
export const threadGroupsRpcFork = {
  methodNames: {
    threadGroupsSubscribeFork: "threadGroups.subscribeFork",
    threadGroupsMutateFork: "threadGroups.mutateFork",
  } as const,
  rpcs: [
    Rpc.make("threadGroups.subscribeFork", {
      payload: Schema.Struct({}),
      success: ThreadGroupsSnapshotFork,
      error: EnvironmentAuthorizationError,
      stream: true,
    }),
    Rpc.make("threadGroups.mutateFork", {
      payload: ThreadGroupMutationFork,
      success: ThreadGroupsSnapshotFork,
      error: Schema.Union([ThreadGroupErrorFork, EnvironmentAuthorizationError]),
    }),
  ] as const,
};

// Collaborators (colleague-collab): share one thread through a pairing link.
import {
  CollaboratorAccessErrorFork,
  CollaboratorMentionFork,
  CollaboratorMentionErrorFork,
  CollaboratorReadMentionInputFork,
  CollaboratorMessageErrorFork,
  CollaboratorMessageFork,
  CollaboratorPresenceFeedFork,
  CollaboratorResolveMessageInputFork,
  CollaboratorSetAccessInputFork,
  CollaboratorSetJoinedInputFork,
  CollaboratorSetTypingInputFork,
  CollaboratorSubmitMessageInputFork,
  CollaboratorShareErrorFork,
  CollaboratorShareThreadInputFork,
  CollaboratorShareThreadResultFork,
  CollaboratorSharesFeedFork,
  CollaboratorThreadSharesInputFork,
  CollaboratorThreadMissingErrorFork,
  CollaboratorThreadSharesResultFork,
  CollaboratorTypingStateFork,
  CollaboratorUnshareErrorFork,
  CollaboratorUnshareThreadInputFork,
  ColleagueClientPairingFork,
  ColleagueConnectInputFork,
  ColleagueClaimMessageInputFork,
  ColleagueErrorFork,
  ColleagueFork,
  ColleagueForkThreadErrorFork,
  ColleagueForkThreadInputFork,
  ColleagueGrantFork,
  ColleagueInviteInputFork,
  ColleagueInviteLinkInputFork,
  ColleagueInviteLinkResultFork,
  ColleagueQueuedMessageFork,
  ColleagueQueueMessageInputFork,
  ColleagueRemoveResultFork,
  ColleagueSaveInputFork,
  ColleagueSaveResultFork,
  ColleagueShareThreadInputFork,
  ColleagueSubjectInputFork,
  ColleagueMachineInputFork,
  ColleagueMarkMineInputFork,
  ColleagueUnqueueMessageInputFork,
} from "./collaborator.fork.ts";

export const collaboratorRpcFork = {
  methodNames: {
    collaboratorSubscribeMentionsFork: "collaborator.subscribeMentionsFork",
    collaboratorReadMentionFork: "collaborator.readMentionFork",
    collaboratorShareThreadFork: "collaborator.shareThreadFork",
    collaboratorThreadSharesFork: "collaborator.subscribeThreadSharesFork",
    collaboratorSubscribeSharesFork: "collaborator.subscribeSharesFork",
    collaboratorUnshareThreadFork: "collaborator.unshareThreadFork",
    collaboratorSetAccessFork: "collaborator.setAccessFork",
    collaboratorSetJoinedFork: "collaborator.setJoinedFork",
    collaboratorSubscribeMessagesFork: "collaborator.subscribeMessagesFork",
    collaboratorSubmitMessageFork: "collaborator.submitMessageFork",
    collaboratorResolveMessageFork: "collaborator.resolveMessageFork",
    collaboratorSetTypingFork: "collaborator.setTypingFork",
    collaboratorSubscribeTypingFork: "collaborator.subscribeTypingFork",
    collaboratorSubscribePresenceFork: "collaborator.subscribePresenceFork",
    colleagueInviteFork: "colleague.inviteFork",
    colleagueInviteLinkFork: "colleague.inviteLinkFork",
    colleagueSaveFork: "colleague.saveFork",
    colleagueConnectFork: "colleague.connectFork",
    colleagueSubscribeFork: "colleague.subscribeFork",
    colleagueRemoveFork: "colleague.removeFork",
    colleaguePairClientFork: "colleague.pairClientFork",
    colleagueShareThreadFork: "colleague.shareThreadFork",
    colleagueSubscribeOutboxFork: "colleague.subscribeOutboxFork",
    colleagueQueueMessageFork: "colleague.queueMessageFork",
    colleagueUnqueueMessageFork: "colleague.unqueueMessageFork",
    colleagueClaimMessageFork: "colleague.claimMessageFork",
    colleagueMarkMineFork: "colleague.markMineFork",
    colleagueMyMachinesFork: "colleague.myMachinesFork",
    colleagueForkThreadFork: "colleague.forkThreadFork",
  } as const,
  rpcs: [
    Rpc.make("collaborator.subscribeMentionsFork", {
      payload: Schema.Struct({}),
      success: Schema.Array(CollaboratorMentionFork),
      error: Schema.Union([CollaboratorMentionErrorFork, EnvironmentAuthorizationError]),
      stream: true,
    }),
    Rpc.make("collaborator.readMentionFork", {
      payload: CollaboratorReadMentionInputFork,
      error: Schema.Union([CollaboratorMentionErrorFork, EnvironmentAuthorizationError]),
    }),
    Rpc.make("collaborator.shareThreadFork", {
      payload: CollaboratorShareThreadInputFork,
      success: CollaboratorShareThreadResultFork,
      error: Schema.Union([
        CollaboratorShareErrorFork,
        CollaboratorThreadMissingErrorFork,
        EnvironmentAuthorizationError,
      ]),
    }),
    // Who the thread is shared with, now and on every change, so the host sees a colleague join.
    Rpc.make("collaborator.subscribeThreadSharesFork", {
      payload: CollaboratorThreadSharesInputFork,
      success: CollaboratorThreadSharesResultFork,
      stream: true,
    }),
    // Guest-link shares on the host, for the sidebar's marks.
    Rpc.make("collaborator.subscribeSharesFork", {
      payload: Schema.Struct({}),
      success: CollaboratorSharesFeedFork,
      error: EnvironmentAuthorizationError,
      stream: true,
    }),
    Rpc.make("collaborator.unshareThreadFork", {
      payload: CollaboratorUnshareThreadInputFork,
      error: Schema.Union([CollaboratorUnshareErrorFork, EnvironmentAuthorizationError]),
    }),
    Rpc.make("collaborator.setAccessFork", {
      payload: CollaboratorSetAccessInputFork,
      error: Schema.Union([CollaboratorAccessErrorFork, EnvironmentAuthorizationError]),
    }),
    Rpc.make("collaborator.setJoinedFork", {
      payload: CollaboratorSetJoinedInputFork,
      error: Schema.Union([CollaboratorShareErrorFork, EnvironmentAuthorizationError]),
    }),
    // Every waiting message this session may see: all of them for the host, its own for a
    // collaborator.
    Rpc.make("collaborator.subscribeMessagesFork", {
      payload: Schema.Struct({}),
      success: Schema.Array(CollaboratorMessageFork),
      error: EnvironmentAuthorizationError,
      stream: true,
    }),
    Rpc.make("collaborator.submitMessageFork", {
      payload: CollaboratorSubmitMessageInputFork,
      error: Schema.Union([CollaboratorMessageErrorFork, EnvironmentAuthorizationError]),
    }),
    Rpc.make("collaborator.resolveMessageFork", {
      payload: CollaboratorResolveMessageInputFork,
      error: Schema.Union([CollaboratorMessageErrorFork, EnvironmentAuthorizationError]),
    }),
    Rpc.make("collaborator.setTypingFork", {
      payload: CollaboratorSetTypingInputFork,
      error: EnvironmentAuthorizationError,
    }),
    // Whether the thread is shared, and who else types in it; every host session is typist `host`.
    Rpc.make("collaborator.subscribeTypingFork", {
      payload: Schema.Struct({ threadId: ThreadId }),
      success: CollaboratorTypingStateFork,
      error: EnvironmentAuthorizationError,
      stream: true,
    }),
    // Who views or types in every thread this session reads, for the sidebar; drafts stay above.
    Rpc.make("collaborator.subscribePresenceFork", {
      payload: Schema.Struct({}),
      success: CollaboratorPresenceFeedFork,
      error: EnvironmentAuthorizationError,
      stream: true,
    }),
    // Saved colleagues: accepting an invite runs invite (own server), save (the sharer's, as the
    // collaborator), then connect (own server). See `docs/fork/user/collaborator-sharing.md`.
    Rpc.make("colleague.inviteFork", {
      payload: ColleagueInviteInputFork,
      success: ColleagueGrantFork,
      error: Schema.Union([ColleagueErrorFork, EnvironmentAuthorizationError]),
    }),
    // A colleague-only link: accepting it runs the three steps above and shares no thread.
    Rpc.make("colleague.inviteLinkFork", {
      payload: ColleagueInviteLinkInputFork,
      success: ColleagueInviteLinkResultFork,
      error: Schema.Union([CollaboratorShareErrorFork, EnvironmentAuthorizationError]),
    }),
    Rpc.make("colleague.saveFork", {
      payload: ColleagueSaveInputFork,
      success: ColleagueSaveResultFork,
      error: Schema.Union([ColleagueErrorFork, EnvironmentAuthorizationError]),
    }),
    Rpc.make("colleague.connectFork", {
      payload: ColleagueConnectInputFork,
      success: ColleagueFork,
      error: Schema.Union([ColleagueErrorFork, EnvironmentAuthorizationError]),
    }),
    Rpc.make("colleague.subscribeFork", {
      payload: Schema.Struct({}),
      success: Schema.Array(ColleagueFork),
      error: EnvironmentAuthorizationError,
      stream: true,
    }),
    Rpc.make("colleague.removeFork", {
      payload: ColleagueSubjectInputFork,
      success: ColleagueRemoveResultFork,
      error: Schema.Union([ColleagueErrorFork, EnvironmentAuthorizationError]),
    }),
    Rpc.make("colleague.pairClientFork", {
      payload: ColleagueMachineInputFork,
      success: ColleagueClientPairingFork,
      error: Schema.Union([ColleagueErrorFork, EnvironmentAuthorizationError]),
    }),
    Rpc.make("colleague.shareThreadFork", {
      payload: ColleagueShareThreadInputFork,
      error: Schema.Union([
        ColleagueErrorFork,
        CollaboratorShareErrorFork,
        CollaboratorThreadMissingErrorFork,
        EnvironmentAuthorizationError,
      ]),
    }),
    // Messages for colleagues' threads, waiting on this server while their machine is offline.
    Rpc.make("colleague.subscribeOutboxFork", {
      payload: Schema.Struct({}),
      success: Schema.Array(ColleagueQueuedMessageFork),
      error: EnvironmentAuthorizationError,
      stream: true,
    }),
    Rpc.make("colleague.queueMessageFork", {
      payload: ColleagueQueueMessageInputFork,
      error: Schema.Union([ColleagueErrorFork, EnvironmentAuthorizationError]),
    }),
    Rpc.make("colleague.unqueueMessageFork", {
      payload: ColleagueUnqueueMessageInputFork,
      error: Schema.Union([ColleagueErrorFork, EnvironmentAuthorizationError]),
    }),
    // True when this sender may deliver the message now; withdraws wait out its claim.
    Rpc.make("colleague.claimMessageFork", {
      payload: ColleagueClaimMessageInputFork,
      success: Schema.Boolean,
      error: Schema.Union([ColleagueErrorFork, EnvironmentAuthorizationError]),
    }),
    // "This is my machine": with full-access links both ways, the two share one person.
    Rpc.make("colleague.markMineFork", {
      payload: ColleagueMarkMineInputFork,
      success: Schema.Void,
      error: Schema.Union([ColleagueErrorFork, EnvironmentAuthorizationError]),
    }),
    // The linked environments this server holds marked as the user's own.
    Rpc.make("colleague.myMachinesFork", {
      payload: Schema.Struct({}),
      success: Schema.Array(EnvironmentId),
      error: Schema.Union([ColleagueErrorFork, EnvironmentAuthorizationError]),
    }),
    // Forks a colleague's thread, from this client's copy of it, into a project on this server.
    Rpc.make("colleague.forkThreadFork", {
      payload: ColleagueForkThreadInputFork,
      error: Schema.Union([ColleagueForkThreadErrorFork, EnvironmentAuthorizationError]),
    }),
  ] as const,
};

/** Every fork WS RPC; the server serves them from a handler layer of their own. */
export const wsRpcsFork = [
  ...pullRequestAttachmentRpcFork.rpcs,
  ...pullRequestActivityRpcFork.rpcs,
  ...issueSummaryRpcFork.rpcs,
  ...threadGroupsRpcFork.rpcs,
  ...collaboratorRpcFork.rpcs,
] as const;
