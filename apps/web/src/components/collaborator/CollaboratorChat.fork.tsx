// Fork-only (colleague-collab): the collaborator parts of a thread view. Waiting messages, and
// asks for Can send, sit at the timeline's end, answered by the host and withdrawn by their author.
// An `approve` collaborator's composer queues for the host, and joins or leaves a team thread from
// its banner; a thread its host stopped sharing, or an older `read` team thread, stays locked.
import { useAtomValue } from "@effect/atom-react";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import {
  type AtomCommandResult,
  createEnvironmentRpcCommand,
  isAtomCommandInterrupted,
  selectEnvironmentQueryData,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type CollaboratorMessageFork,
  type PersonMentionFork,
  type CollaboratorTypingStateFork,
  type CollaboratorTypistFork,
  isCollaboratorSessionFork,
} from "@t3tools/contracts/collaborator.fork";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
  isAttachmentOnlyBootstrapPrompt,
} from "@t3tools/shared/composerContextReferences";
import { useNavigate, useParams } from "@tanstack/react-router";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useGT, useMessages } from "gt-react";
import {
  ArrowUpIcon,
  Clock3Icon,
  EyeIcon,
  HourglassIcon,
  LogInIcon,
  LogOutIcon,
  KeyRoundIcon,
  MessageCircleQuestionIcon,
  ReplyIcon,
  Undo2Icon,
  UnplugIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import {
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  composerTargetKey,
  useComposerDraftStore,
  type ComposerThreadTarget,
} from "~/composerDraftStore";
import { connectionAtomRuntime } from "~/connection/runtime";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import {
  awaitAttachmentUploads,
  getUploadedAttachments,
  refreshExpiredAttachmentUploads,
  releaseDraftAttachments,
  startAttachmentUpload,
} from "~/lib/attachmentUploadQueue";
import { colleagueNamesAtomFork } from "~/state/colleagues.fork";
import { useEnvironments } from "~/state/environments";
import { useWithColleaguesFork } from "~/state/withColleagues.fork";
import { useProject, useQuietThreadShell, useServerConfigs } from "~/state/entities";
import { useEnvironmentQuery, useEnvironmentQuerySelector } from "~/state/query";
import { environmentSession } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams, resolveThreadRouteTarget } from "~/threadRoutes";
import type { ChatComposerHandle } from "../chat/ChatComposer";
import { draftSendState } from "../chat/chatViewSend";
import type { ComposerBannerStackItem } from "../chat/ComposerBannerStack";
import { composerDraftContentChanged } from "../chat/composerSend.logic";
import { GuestMessageName } from "../chat/guestMessageStyle";
import { TimelineRowTimestamp } from "../chat/TimelineRowParts";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AnsweredMessageFork, useWaitingListLabelFork } from "./CollaboratorMessageOutcome.fork";
import { collaboratorMessages } from "./useCollaboratorRequests.fork";
import { useColleagueOfflineBannerFork } from "./colleagueCopy.fork";
import { useColleagueInboxFork } from "./ColleagueInbox.fork";
import {
  CollaboratorTypingFork,
  HOST_KEY,
  typingServedFork,
  typingSubscription,
} from "./CollaboratorPresence.fork";
import { collaboratorErrorTextFork } from "./collaboratorErrors.fork";
import { type OthersQuestionFork, useOthersQuestionBannerFork } from "./InputRecipient.fork";
import { queuedLeavesAtom } from "./colleagueOutboxState.fork";
import { handLeaveServedFork, joinedFork, setJoinedFork, undoLeaveFork } from "./leaveThread.fork";
import { FrozenNoCopyFork, useFrozenWithoutCopyFork } from "./FrozenNoCopy.fork";
import {
  QueuedForColleagueFork,
  submitMessageCommand,
  useColleagueOutboxFork,
} from "./colleagueOutbox.fork";
import {
  personMentionRecordsFromTransportFork,
  personMentionTransportFork,
  type PersonMentionRecordFork,
} from "@t3tools/shared/personMentions.fork";
import { collaboratorMessageTextFork } from "./mentionTransport.fork";
import { takeForceReplyFork } from "./sendMenu.fork";
import { shareMentionedColleaguesFork } from "./colleagueShare.fork";
import { WaitingAttachmentsFork } from "./WaitingAttachments.fork";

const resolveMessageCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "resolve collaborator message",
  tag: WS_METHODS.collaboratorResolveMessageFork,
});

const NO_MESSAGES: ReadonlyArray<CollaboratorMessageFork> = [];
type ComposerAttachment = ComposerImageAttachment | ComposerFileAttachment;
// Only the shared flag, so a collaborator's typing does not re-render the chat view.
const selectShared = <E,>(result: AsyncResult.AsyncResult<CollaboratorTypingStateFork, E>) =>
  selectEnvironmentQueryData(result)?.shared === true;

/** The waiting messages this session may see; none from a server without collaborators. */
function useWaitingMessages(environmentId: EnvironmentId | null) {
  const configs = useServerConfigs();
  const served =
    environmentId !== null &&
    configs.get(environmentId)?.environment.capabilities.collaboratorsFork === true;
  const { data } = useEnvironmentQuery(
    served ? collaboratorMessages({ environmentId, input: {} }) : null,
  );
  return (served && data) || NO_MESSAGES;
}

const FROZEN_BANNER = {
  id: "collaborator-frozen",
  variant: "warning",
  group: "environment",
  icon: <UnplugIcon />,
  title: msg("Disconnected from host"),
  description: msg("The host stopped sharing this thread. You can still read and copy it."),
} satisfies ComposerBannerStackItem;

const TEAM_BANNER = {
  id: "collaborator-team",
  variant: "info",
  group: "environment",
  icon: <EyeIcon />,
  title: msg("Read only"),
  description: msg("This thread is in a team project. You can read and copy it."),
} satisfies ComposerBannerStackItem;

const JOINED_BANNER = {
  id: "collaborator-joined",
  variant: "info",
  group: "environment",
  icon: <ArrowUpIcon />,
  title: msg("You can send here"),
  description: msg("Your messages go straight to the agent."),
} satisfies ComposerBannerStackItem;

const APPROVAL_BANNER = {
  id: "collaborator-approval",
  variant: "info",
  group: "environment",
  icon: <HourglassIcon />,
  title: msg("The host sends your messages"),
  description: msg("Each message waits for the host to send it to the agent."),
} satisfies ComposerBannerStackItem;

const localizedBanner = (
  banner: ComposerBannerStackItem & { readonly title: string; readonly description: string },
  messages: ReturnType<typeof useMessages>,
): ComposerBannerStackItem => ({
  ...banner,
  title: messages(banner.title),
  description: messages(banner.description),
});

interface CollaboratorChatThread {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  /** Set only on a collaborator's copy of a shared or team thread. */
  readonly collaboratorFork?: OrchestrationV2ThreadShell["collaboratorFork"];
}

/** The thread view's collaborator overrides: its composer, who is typing, and the end of its timeline. */
export function useCollaboratorChatFork(
  thread: CollaboratorChatThread | null | undefined,
  draftTarget: ComposerThreadTarget,
  composerRef: RefObject<ChatComposerHandle | null>,
  followingTimeline: boolean,
  scrollToEnd: (animated: boolean) => void,
) {
  const gt = useGT();
  const messages = useMessages();
  const prompt = () => composerRef.current?.getSendContext().prompt.trim() ?? "";
  const waiting = useWaitingMessages(thread?.environmentId ?? null).filter(
    (message) => message.threadId === thread?.id,
  );
  const threadKey = thread?.id ?? null;
  const [replyingTo, setReplyingTo] = useState<CollaboratorMessageFork | null>(null);
  const waitingIds = waiting.map(({ id }) => id).join(",");
  const previousWaiting = useRef({ threadKey, waitingIds });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the timeline to a new waiting message, which joins the list footer the list does not follow
  useEffect(() => {
    const previous = previousWaiting.current;
    previousWaiting.current = { threadKey, waitingIds };
    if (previous.threadKey !== threadKey) return;
    const seen = new Set(previous.waitingIds.split(","));
    // The follow flag still holds the position from before the footer grew.
    if (followingTimeline && waitingIds.split(",").some((id) => id !== "" && !seen.has(id))) {
      scrollToEnd(true);
    }
  }, [threadKey, waitingIds, followingTimeline, scrollToEnd, previousWaiting]);
  const submit = useAtomCommand(submitMessageCommand);
  const outbox = useColleagueOutboxFork(thread);
  const resolve = useAtomCommand(resolveMessageCommand);
  const clearComposerContent = useComposerDraftStore((store) => store.clearComposerContent);
  const access = thread?.collaboratorFork;
  const othersQuestionBanner = useOthersQuestionBannerFork(thread?.environmentId ?? null);
  const noCopy = useFrozenWithoutCopyFork(thread);
  const configs = useServerConfigs();
  const served =
    thread != null &&
    typingServedFork(access) &&
    configs.get(thread.environmentId)?.environment.capabilities.collaboratorsFork === true;
  const shared = useEnvironmentQuerySelector(
    served
      ? typingSubscription({ environmentId: thread.environmentId, input: { threadId: thread.id } })
      : null,
    selectShared,
  );
  const hostOffline = useColleagueOfflineBannerFork(
    access === undefined ? null : (thread?.environmentId ?? null),
    access === undefined ? null : (thread?.id ?? null),
  );
  const team =
    useProject(thread == null ? null : scopeProjectRef(thread.environmentId, thread.projectId))
      ?.teamFork === true;
  const colleagueNames = useAtomValue(colleagueNamesAtomFork);
  const threadRef = thread == null ? null : scopeThreadRef(thread.environmentId, thread.id);
  const shell = useQuietThreadShell(threadRef);
  const leaving = useAtomValue(queuedLeavesAtom).has(
    threadRef === null ? "" : scopedThreadKey(threadRef),
  );
  // An offline host answers no typing state, so the last shell it sent says whether I joined.
  const joinedHere = shared || (!outbox.online && shell !== null && joinedFork(shell));
  // Only a saved colleague joins or leaves; a team thread is joined and left here, a hand share left.
  const joinAction =
    threadRef !== null &&
    thread != null &&
    (access === "approve" || access === "send") &&
    colleagueNames.has(thread.environmentId) &&
    (team ||
      (joinedHere &&
        handLeaveServedFork(configs.get(thread.environmentId)?.environment.capabilities))) ? (
      <Button
        size="xs"
        variant="ghost"
        onClick={() =>
          void (leaving ? undoLeaveFork(threadRef) : setJoinedFork(threadRef, !joinedHere))
        }
      >
        {leaving ? <Undo2Icon /> : joinedHere ? <LogOutIcon /> : <LogInIcon />}
        {leaving ? gt`Undo leave` : joinedHere ? gt`Leave` : gt`Join`}
      </Button>
    ) : null;
  const inbox = useColleagueInboxFork();
  const browsingName =
    inbox.browsing !== null && thread != null && inbox.browsed.has(thread.environmentId)
      ? inbox.browsing.name
      : null;
  const replying = access === undefined && replyingTo?.threadId === thread?.id ? replyingTo : null;
  // Its author may withdraw it, or another tab answer it; the draft must not then reach the agent.
  const replyGone =
    replying !== null &&
    !waiting.some((message) => message.id === replying.id && message.outcome === undefined);
  // Browsing their inbox withholds operate here; a thread they shared still sends.
  const sends = browsingName === null ? {} : { canOperateThread: true, sendDisabledReason: null };
  // A saved colleague's requests name them; a guest link's host stays "the host".
  const approvalBanner =
    outbox.colleague === null
      ? localizedBanner(APPROVAL_BANNER, messages)
      : {
          ...APPROVAL_BANNER,
          title: gt`${{ name: outbox.colleague }} sends your requests`,
          description: outbox.online
            ? gt`Each request waits for ${{ name: outbox.colleague }} to send it to the agent.`
            : gt`Your request will send when ${{ name: outbox.colleague }} is back.`,
        };

  const failed = (title: string, result: AtomCommandResult<unknown, unknown>) => {
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    toastManager.add({
      type: "error",
      title,
      description:
        collaboratorErrorTextFork(squashAtomCommandFailure(result), messages) ??
        gt`Could not deliver the message.`,
    });
  };
  // Asking needs the host online; while an ask waits, its row in the waiting list stands for it.
  const askForSend =
    access !== "approve" ||
    outbox.queues ||
    thread == null ||
    waiting.some((message) => message.asksAccessFork && message.outcome === undefined)
      ? null
      : {
          children: gt`Ask for Can send`,
          onClick: () =>
            void submit({
              environmentId: thread.environmentId,
              input: { threadId: thread.id, asksAccessFork: "send" },
            }).then((result) => failed(gt`Could not ask for Can send`, result)),
        };

  /** The composer's files, uploaded to the host; null when any did not upload. */
  const hostUploads = async (files: ReadonlyArray<ComposerAttachment>) => {
    if (thread == null) return null;
    const environmentId = thread.environmentId;
    for (const image of files) startAttachmentUpload({ environmentId, image, draftTarget });
    await awaitAttachmentUploads(files.map(({ id }) => id));
    await refreshExpiredAttachmentUploads({ environmentId, images: files, draftTarget });
    const uploaded = getUploadedAttachments({ environmentId, images: files });
    if (uploaded === null) {
      toastManager.add({
        type: "error",
        title: gt`Attachments did not upload`,
        description: gt`Retry or remove failed uploads, then send again.`,
      });
    }
    return uploaded;
  };

  /** Hands the composer's text and files to `deliver`, clearing it once that lands. */
  const sendText =
    (
      deliver: (
        text: string,
        files: ReadonlyArray<ComposerAttachment>,
        mentions: readonly PersonMentionFork[],
        records: ReadonlyArray<PersonMentionRecordFork>,
      ) => Promise<AtomCommandResult<unknown, unknown> | null> | null,
      failure: string,
      sent?: () => void,
    ) =>
    (event?: { preventDefault: () => void }) => {
      event?.preventDefault();
      const context = composerRef.current?.getSendContext();
      if (thread == null || context === undefined) return;
      const typed = context.prompt.trim();
      const files = [...context.images, ...context.files];
      const text = typed || (files.length > 0 ? ATTACHMENT_ONLY_BOOTSTRAP_PROMPT : "");
      if (text.length === 0) return;
      // The composer's own guard: a second Send while files upload would queue the draft twice.
      const { sendInFlight } = draftSendState(
        scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      );
      if (sendInFlight.current) return;
      const draft = useComposerDraftStore.getState().getComposerDraft(draftTarget);
      sendInFlight.current = true;
      void (
        deliver(
          text,
          files,
          personMentionTransportFork(text, context.personMentionsFork),
          context.personMentionsFork ?? [],
        ) ?? Promise.resolve(null)
      )
        .then((result) => {
          if (result === null) return;
          failed(failure, result);
          if (result._tag !== "Success") return;
          sent?.();
          // Keep anything typed or attached while the message was on its way.
          if (
            prompt() !== typed ||
            composerRef.current?.hasPendingAttachments() === true ||
            composerDraftContentChanged(
              draft,
              useComposerDraftStore.getState().getComposerDraft(draftTarget),
            )
          ) {
            return;
          }
          releaseDraftAttachments(files);
          clearComposerContent(draftTarget);
          composerRef.current?.resetCursorState();
        })
        .finally(() => {
          sendInFlight.current = false;
        });
    };
  const submitForApproval = (event?: { preventDefault: () => void }) => {
    const forced = takeForceReplyFork(composerTargetKey(draftTarget));
    sendText(
      async (text, files, mentionsFork) => {
        const attachments = await hostUploads(files);
        return thread == null || attachments === null
          ? null
          : submit({
              environmentId: thread.environmentId,
              input: {
                threadId: thread.id,
                text,
                ...(mentionsFork.length === 0 ? {} : { mentionsFork }),
                ...(attachments.length === 0 ? {} : { attachments }),
                ...(forced ? { forceReplyFork: true } : {}),
              },
            });
      },
      gt`Could not send for approval`,
    )(event);
  };
  const queueOffline = sendText(outbox.queue, gt`Could not queue the message`);
  const editQueued = async (message: {
    readonly id: string;
    readonly text: string;
    readonly mentionsFork?: readonly PersonMentionFork[] | undefined;
  }) => {
    if (!(await outbox.unqueue(message.id))) return;
    const store = useComposerDraftStore.getState();
    const records = store.getComposerDraft(draftTarget)?.personMentionsFork ?? [];
    const merged = new Map(
      [...records, ...personMentionRecordsFromTransportFork(message.mentionsFork)].map((record) => [
        record.contextId,
        record,
      ]),
    );
    store.setPersonMentionsFork(draftTarget, [...merged.values()]);
    composerRef.current?.insertTextAtEnd(message.text, { ensureLeadingBoundary: true });
    composerRef.current?.focusAtEnd();
  };

  const sendReply = (message: CollaboratorMessageFork) =>
    sendText(
      async (text, files, mentionsFork, records) => {
        const attachments = await hostUploads(files);
        if (thread == null || attachments === null) return null;
        const threadRef = scopeThreadRef(thread.environmentId, thread.id);
        const { sendInFlight } = draftSendState(scopedThreadKey(threadRef));
        return !(await shareMentionedColleaguesFork(
          threadRef,
          text,
          records,
          sendInFlight,
          draftTarget,
        ))
          ? null
          : resolve({
              environmentId: thread.environmentId,
              input: {
                threadId: thread.id,
                messageId: message.id,
                decision: "reply",
                text,
                ...(mentionsFork.length === 0 ? {} : { mentionsFork }),
                ...(attachments.length === 0 ? {} : { attachments }),
              },
            });
      },
      gt`Could not send the reply`,
      // A newer reply target chosen while this one was on its way stays.
      () => setReplyingTo((current) => (current?.id === message.id ? null : current)),
    );

  const startReply = (message: CollaboratorMessageFork) => {
    setReplyingTo(message);
    composerRef.current?.focusAtEnd();
  };

  return {
    typing:
      thread == null ? null : <CollaboratorTypingFork thread={thread} draftTarget={draftTarget} />,
    composer: (
      items: ReadonlyArray<ComposerBannerStackItem>,
      othersQuestion: OthersQuestionFork | null,
    ) => {
      const asked =
        othersQuestion === null || access === "frozen"
          ? items
          : [othersQuestionBanner(othersQuestion), ...items];
      const bannerItems = hostOffline(asked);
      if (access === "frozen") {
        const stopped = gt`The host stopped sharing this thread.`;
        const banner = localizedBanner(FROZEN_BANNER, messages);
        return {
          canOperateThread: false,
          sendDisabledReason: stopped,
          bannerItems: [noCopy ? { ...banner, description: stopped } : banner, ...bannerItems],
        };
      }
      // A host on an older build sends team threads as `read` and refuses requests there.
      if (access === "read") {
        return {
          canOperateThread: false,
          sendDisabledReason: gt`Team project threads are read only.`,
          bannerItems: [localizedBanner(TEAM_BANNER, messages), ...bannerItems],
        };
      }
      if (replying !== null) {
        const gone = gt`${{ name: replying.name }}'s message is no longer waiting`;
        return {
          onSend: sendReply(replying),
          ...(replyGone ? { sendDisabledReason: gone } : {}),
          bannerItems: [
            {
              id: "collaborator-reply",
              variant: replyGone ? "warning" : "info",
              group: "attention",
              icon: <ReplyIcon />,
              title: replyGone ? gone : gt`Replying to ${{ name: replying.name }}`,
              description: (
                <span className="line-clamp-2">{collaboratorMessageTextFork(replying.text)}</span>
              ),
              dismissLabel: gt`Cancel reply`,
              onDismiss: () => setReplyingTo(null),
            } satisfies ComposerBannerStackItem,
            ...bannerItems,
          ],
        };
      }
      // While a saved colleague's machine is away, a send waits here for it. The reconnect
      // banner stays; the composer's gates lift, and its submit skips the host's session scopes,
      // which a reload leaves unread until they return.
      const offline = outbox.queues
        ? {
            queueSendFork: (event?: { preventDefault: () => void }) => {
              queueOffline(event);
              return true;
            },
            environmentUnavailable: null,
            canOperateThread: true,
            sendDisabledReason: null,
          }
        : { onSend: submitForApproval };
      const joined =
        joinAction === null
          ? []
          : [{ ...localizedBanner(JOINED_BANNER, messages), actions: joinAction }];
      if (outbox.queues && access === "send") {
        return { ...sends, ...offline, bannerItems: [...joined, ...bannerItems] };
      }
      if (access === "approve") {
        // The server refuses an approve collaborator's interrupt, so no Stop button.
        return {
          ...sends,
          ...offline,
          canInterrupt: false,
          // The offline queue keeps no send choice, so "Ask the agent" waits for the host to return.
          ...(outbox.queues ? {} : { sendMenuFork: { askAgent: true } }),
          bannerItems: [
            {
              ...approvalBanner,
              actions:
                askForSend === null ? (
                  joinAction
                ) : (
                  <>
                    {joinAction}
                    <Button size="xs" variant="ghost" onClick={askForSend.onClick}>
                      <KeyRoundIcon />
                      {askForSend.children}
                    </Button>
                  </>
                ),
            },
            ...bannerItems,
          ],
        };
      }
      // Offered to the host and to collaborators who send directly; approval sends text only.
      const sendMenu = shared ? { sendMenuFork: { askAgent: true } } : {};
      if (access === "send") {
        return { ...sends, ...sendMenu, bannerItems: [...joined, ...bannerItems] };
      }
      if (browsingName !== null) {
        const readOnly = gt`Read-only here. Switch to My inbox to reply.`;
        return {
          canOperateThread: false,
          sendDisabledReason: readOnly,
          bannerItems: [
            {
              id: "colleague-inbox",
              variant: "info",
              group: "environment",
              icon: <EyeIcon />,
              title: gt`${{ name: browsingName }}'s inbox`,
              description: readOnly,
            } satisfies ComposerBannerStackItem,
            ...bannerItems,
          ],
        };
      }
      return asked === items ? sendMenu : { ...sendMenu, bannerItems: asked };
    },
    /** Nothing will load into a frozen thread this device never kept. */
    footerStatus: noCopy ? { footerStatus: null } : {},
    footer: (footer: ReactNode) =>
      thread == null || (!noCopy && waiting.length === 0 && outbox.queued.length === 0)
        ? {}
        : {
            footer: (
              <>
                {footer}
                {noCopy ? <FrozenNoCopyFork /> : null}
                {waiting.length === 0 ? null : (
                  <WaitingMessages
                    environmentId={thread.environmentId}
                    messages={waiting}
                    asAuthor={access !== undefined}
                    replyingTo={replying?.id ?? null}
                    onReply={startReply}
                  />
                )}
                {outbox.queued.length === 0 ? null : (
                  <QueuedForColleagueFork
                    environmentId={thread.environmentId}
                    server={outbox.server}
                    messages={outbox.queued}
                    name={outbox.name}
                    online={outbox.online}
                    held={outbox.held}
                    unshared={outbox.unshared}
                    onEdit={(message) => void editQueued(message)}
                    onWithdraw={(message) => void outbox.unqueue(message.id)}
                  />
                )}
              </>
            ),
          },
  };
}

/** Waiting messages wear the queued-message look: a dashed bubble, then a row of quiet controls. */
function WaitingMessages({
  environmentId,
  messages,
  asAuthor,
  replyingTo,
  onReply,
}: {
  readonly environmentId: EnvironmentId;
  readonly messages: ReadonlyArray<CollaboratorMessageFork>;
  /** The collaborator sees their own, to withdraw; the host sends, replies or dismisses. */
  readonly asAuthor: boolean;
  readonly replyingTo: string | null;
  readonly onReply: (message: CollaboratorMessageFork) => void;
}) {
  const gt = useGT();
  const timestampFormat = useEnvironmentSettings(environmentId).timestampFormat;
  const resolve = useAtomCommand(resolveMessageCommand);
  const label = useWaitingListLabelFork(messages);
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
  const run = async (message: CollaboratorMessageFork, decision: "send" | "dismiss") => {
    setBusyIds((ids) => new Set(ids).add(message.id));
    await resolve({
      environmentId,
      input: { threadId: message.threadId, messageId: message.id, decision },
    });
    setBusyIds((ids) => {
      const next = new Set(ids);
      next.delete(message.id);
      return next;
    });
  };

  return (
    <section
      aria-label={label}
      className="relative mx-auto flex w-full max-w-(--chat-content-max-width) flex-col pb-4"
    >
      <ol className="flex flex-col items-end gap-3" aria-live="polite">
        {messages.map((message) => {
          const busy = busyIds.has(message.id);
          if (message.outcome !== undefined) {
            return (
              <AnsweredMessageFork
                key={message.id}
                message={message}
                timestampFormat={timestampFormat}
                busy={busy}
                onClear={() => void run(message, "dismiss")}
              />
            );
          }
          return (
            <li key={message.id} className="group/queued flex w-full flex-col items-end gap-1">
              {asAuthor ? null : <GuestMessageName name={message.name} />}
              <div className="flex min-w-0 max-w-[80%] flex-col gap-2 rounded-2xl border border-dashed border-guest/50 px-3 py-2 text-muted-foreground text-sm">
                {message.attachments === undefined ? null : (
                  <WaitingAttachmentsFork
                    environmentId={environmentId}
                    threadRef={{ environmentId, threadId: message.threadId }}
                    attachments={message.attachments}
                  />
                )}
                {message.asksAccessFork ? (
                  <p className="flex items-center gap-1.5">
                    <KeyRoundIcon aria-hidden className="size-3.5" />
                    {asAuthor ? gt`You asked for Can send` : gt`Asks for Can send`}
                  </p>
                ) : isAttachmentOnlyBootstrapPrompt(message.text) ? null : (
                  <p className="whitespace-pre-wrap wrap-anywhere">
                    {collaboratorMessageTextFork(message.text)}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-0.5 pe-1 text-muted-foreground text-xs">
                {message.forceReplyFork ? (
                  <span className="flex items-center gap-1 px-1">
                    <MessageCircleQuestionIcon aria-hidden className="size-3" />
                    {gt`Asks the agent`}
                  </span>
                ) : null}
                <span className="me-1 flex items-center px-1 opacity-0 transition-opacity duration-200 pointer-coarse:opacity-100 focus-within:opacity-100 group-hover/queued:opacity-100">
                  <TimelineRowTimestamp
                    createdAt={message.submittedAt}
                    timestampFormat={timestampFormat}
                    alwaysVisible
                  />
                </span>
                {asAuthor ? (
                  <span className="flex items-center gap-1 px-1">
                    <Clock3Icon aria-hidden className="size-3" />
                    {gt`Waiting for the host`}
                  </span>
                ) : message.asksAccessFork ? (
                  <Tooltip>
                    <TooltipTrigger render={<span className="flex shrink-0" />}>
                      <Button
                        size="xs"
                        variant="ghost-muted"
                        disabled={busy}
                        aria-label={gt`Give ${{ name: message.name }} Can send`}
                        onClick={() => void run(message, "send")}
                      >
                        <KeyRoundIcon />
                        {gt`Grant`}
                      </Button>
                    </TooltipTrigger>
                    <TooltipPopup>
                      {gt`Their messages reach the agent at once; full access to this thread`}
                    </TooltipPopup>
                  </Tooltip>
                ) : (
                  <Tooltip>
                    <TooltipTrigger render={<span className="flex shrink-0" />}>
                      <Button
                        size="xs"
                        variant="ghost-muted"
                        disabled={busy}
                        aria-label={gt`Send ${{ name: message.name }}'s message`}
                        onClick={() => void run(message, "send")}
                      >
                        <ArrowUpIcon />
                        {gt`Send`}
                      </Button>
                    </TooltipTrigger>
                    <TooltipPopup>{gt`Send to the agent`}</TooltipPopup>
                  </Tooltip>
                )}
                {asAuthor || message.asksAccessFork ? null : (
                  <Tooltip>
                    <TooltipTrigger render={<span className="flex shrink-0" />}>
                      <Button
                        size="xs"
                        variant="ghost-muted"
                        disabled={busy}
                        aria-pressed={replyingTo === message.id}
                        aria-label={gt`Reply to ${{ name: message.name }}`}
                        onClick={() => onReply(message)}
                      >
                        <ReplyIcon />
                        {gt({ context: "verb, answer a person's message" })`Reply`}
                      </Button>
                    </TooltipTrigger>
                    <TooltipPopup>
                      {gt`Answer ${{ name: message.name }} in the thread`}
                    </TooltipPopup>
                  </Tooltip>
                )}
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        disabled={busy}
                        aria-label={
                          asAuthor
                            ? gt`Withdraw message`
                            : message.asksAccessFork
                              ? gt`Decline ${{ name: message.name }}'s ask`
                              : gt`Dismiss ${{ name: message.name }}'s message`
                        }
                        onClick={() => void run(message, "dismiss")}
                      />
                    }
                  >
                    <XIcon />
                  </TooltipTrigger>
                  <TooltipPopup>
                    {asAuthor ? gt`Withdraw` : message.asksAccessFork ? gt`Decline` : gt`Dismiss`}
                  </TooltipPopup>
                </Tooltip>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** Tells the host about each new message a collaborator leaves for approval, wherever they are. */
function EnvironmentMessageToasts({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const session = useAtomValue(environmentSession.sessionStateAtom(environmentId));
  const asCollaborator = session._tag === "Success" && isCollaboratorSessionFork(session.value);
  const messages = useWaitingMessages(asCollaborator ? null : environmentId);
  const navigate = useNavigate();
  const route = resolveThreadRouteTarget(useParams({ strict: false }));
  const openThreadId = route?.kind === "server" ? route.threadRef.threadId : null;
  const seen = useRef<ReadonlySet<string> | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- raises a toast, outside React, for each message that arrived since the last render.
  useEffect(() => {
    const previous = seen.current;
    seen.current = new Set(messages.map(({ id }) => id));
    // The first answer holds what was already waiting, not news.
    if (previous === null) return;
    for (const message of messages) {
      // The thread already open shows the message where the host answers it.
      if (previous.has(message.id) || message.threadId === openThreadId) continue;
      const text = isAttachmentOnlyBootstrapPrompt(message.text)
        ? ""
        : collaboratorMessageTextFork(message.text);
      const toastId = toastManager.add({
        type: "info",
        ...(message.asksAccessFork
          ? { title: gt`${{ name: message.name }} asks for Can send` }
          : {
              title: gt`${{ name: message.name }} sent a message for approval`,
              description: text.length > 120 ? `${text.slice(0, 120)}…` : text,
            }),
        actionProps: {
          children: gt`Review`,
          onClick: () => {
            toastManager.close(toastId);
            void navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(scopeThreadRef(environmentId, message.threadId)),
            });
          },
        },
      });
    }
  }, [messages, environmentId, navigate, openThreadId, gt]);
  return null;
}

export function CollaboratorMessageToastsFork() {
  const { environments } = useWithColleaguesFork(useEnvironments());
  return environments.map(({ environmentId }) => (
    <EnvironmentMessageToasts key={environmentId} environmentId={environmentId} />
  ));
}

const NO_TYPISTS: ReadonlyArray<CollaboratorTypistFork> = [];

/** Who else cites what in a shared thread, so the transcript can mark it as theirs. */
export function useCollaboratorCitationsFork(threadRef: ScopedThreadRef | null) {
  const thread = useQuietThreadShell(threadRef);
  const configs = useServerConfigs();
  const served =
    threadRef !== null &&
    configs.get(threadRef.environmentId)?.environment.capabilities.collaboratorsFork === true &&
    typingServedFork(thread?.collaboratorFork);
  const typing = useEnvironmentQuery(
    served
      ? typingSubscription({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null,
  ).data;
  const typists = typing?.typists ?? NO_TYPISTS;
  const waiting = useWaitingMessages(threadRef?.environmentId ?? null);
  const asCollaborator = thread?.collaboratorFork !== undefined;
  return {
    /** Who wrote an unattributed message: you as the host, else the host. */
    hostName: asCollaborator ? HOST_KEY : null,
    /** A collaborator's own name, which their sent messages carry; null for the host. */
    you: typing?.you ?? null,
    /** A collaborator's own subject, which their queued lines carry; null for the host. */
    yourSubject: typing?.yourSubject ?? null,
    /** Everyone in the order they joined the thread, the host first, which orders their hues. */
    people: [HOST_KEY, ...(typing?.people ?? [])],
    peers: typists.flatMap(({ subject, device, name, draft }) =>
      draft?.citations?.length
        ? [
            {
              key: `${subject}:${device ?? ""}`,
              owner: name ?? HOST_KEY,
              citations: draft.citations,
            },
          ]
        : [],
    ),
    // A collaborator sees only their own waiting messages.
    waiting: waiting.flatMap((message) =>
      message.threadId === threadRef?.threadId && !message.asksAccessFork
        ? [
            {
              id: `waiting:${message.id}`,
              text: message.text,
              owner: asCollaborator ? null : message.name,
            },
          ]
        : [],
    ),
  };
}
