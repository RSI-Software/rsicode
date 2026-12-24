// Fork-only (colleague-collab): messages for an offline colleague's thread, and every one the
// user's agent leaves, wait on this app's own server and go out once their environment connects:
// a send where the share allows it, else a request for approval. Each keeps its id, so a repeat
// lands once. Their files wait here too, and copy over as each one goes out. A leave waits in line.
import { useAtomValue } from "@effect/atom-react";
import { MarkedText, translatableMessage } from "@t3tools/client-runtime/errors";
import { deletePendingAttachmentUpload } from "@t3tools/client-runtime/state/attachments";
import {
  createEnvironmentRpcCommand,
  createRuntimeCommand,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  EnvironmentAuthorizationError,
} from "@t3tools/contracts/auth";
import { type ChatAttachment, ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import {
  collaboratorMessageCommandId,
  type ColleagueQueuedMessageFork,
  type PersonMentionFork,
} from "@t3tools/contracts/collaborator.fork";
import {
  CommandId,
  type EnvironmentId,
  MessageId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { isAttachmentOnlyBootstrapPrompt } from "@t3tools/shared/composerContextReferences";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { msg, useGT, useMessages } from "gt-react";
import * as Atom from "effect/reactivity/Atom";
import { CircleAlertIcon, Clock3Icon, PencilIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { ComposerFileAttachment, ComposerImageAttachment } from "~/composerDraftStore";
import { connectionAtomRuntime } from "~/connection/runtime";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { attachmentEnvironment } from "~/state/attachments";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useEnvironments } from "~/state/environments";
import { useWithColleaguesFork } from "~/state/withColleagues.fork";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentsWithScope } from "~/state/session";
import { environmentThreadShells, threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { MessageCopyButton } from "../chat/MessageCopyButton";
import { TimelineRowTimestamp } from "../chat/TimelineRowParts";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { collaboratorErrorTextFork } from "./collaboratorErrors.fork";
import { colleagueKeepersAtomFork, colleaguePeopleAtomFork } from "~/state/colleagues.fork";
import {
  copyColleagueAttachmentFork,
  uploadColleagueAttachmentFork,
} from "./colleagueForkAttachments.fork";
import { useSharerNamesFork } from "./SharedThreadCard.fork";
import { personMentionRecordsFromTransportFork } from "@t3tools/shared/personMentions.fork";
import { collaboratorMessageTextFork } from "./mentionTransport.fork";
import { WaitingAttachmentsFork } from "./WaitingAttachments.fork";
import {
  colleagueOutboxReadyFork,
  flushColleagueOutboxFork,
  type OutboxRouteFork,
} from "./colleagueOutbox.logic.fork";
import {
  outboxAtom,
  queueCommand,
  queueServersAtom,
  unqueueCommand,
} from "./colleagueOutboxState.fork";
import { joinedFork, leaveToastId, setJoinedCommand } from "./leaveThread.fork";

/** @public A message left for the host of a shared thread to send. */
export const submitMessageCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "send message for approval",
  tag: WS_METHODS.collaboratorSubmitMessageFork,
});
const claimCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "colleagues:claim-message",
  tag: WS_METHODS.colleagueClaimMessageFork,
});

type ComposerAttachment = ComposerImageAttachment | ComposerFileAttachment;

/** A queued message's file that did not reach its server; `message` is the sender's copy. */
class QueuedAttachmentErrorFork extends Schema.TaggedError<QueuedAttachmentErrorFork>()(
  "QueuedAttachmentErrorFork",
  { message: Schema.String, i18nMessage: MarkedText, cause: Schema.optional(Schema.Defect()) },
) {}

/** Uploads every attachment's bytes to `to`, or fails with what to tell the sender. */
const uploadAllCommand = createRuntimeCommand(connectionAtomRuntime, {
  label: "colleagues:queue-attachments",
  execute: (
    input: { readonly to: EnvironmentId; readonly attachments: ReadonlyArray<ComposerAttachment> },
    registry,
  ) => {
    const upload = uploadColleagueAttachmentFork(registry, input.to);
    return uploadEach(input.to, input.attachments, (attachment) => {
      const { file, type, name, mimeType, sizeBytes } = attachment;
      const missing = translatableMessage(msg`Attach ${{ name }} again to queue it.`);
      return file === null
        ? Effect.fail(new QueuedAttachmentErrorFork(missing))
        : Effect.tryPromise({
            try: () => file.arrayBuffer(),
            catch: (cause) => new QueuedAttachmentErrorFork({ ...missing, cause }),
          }).pipe(
            Effect.flatMap((bytes) =>
              upload(
                { type, id: ChatAttachmentId.make(attachment.id), name, mimeType, sizeBytes },
                new Uint8Array(bytes),
              ),
            ),
            Effect.filterOrFail(
              (copy): copy is ChatAttachment => copy !== null,
              () => new QueuedAttachmentErrorFork(missing),
            ),
          );
    });
  },
});

/** Copies a queued message's files to the colleague's server; fails when any will not copy. */
const copyAllCommand = createRuntimeCommand(connectionAtomRuntime, {
  label: "colleagues:send-queued-attachments",
  execute: (
    input: {
      readonly from: EnvironmentId;
      readonly to: EnvironmentId;
      readonly attachments: ReadonlyArray<ChatAttachment>;
    },
    registry,
  ) => {
    const copy = copyColleagueAttachmentFork(registry, input.from, input.to);
    return uploadEach(input.to, input.attachments, (attachment) =>
      copy(attachment).pipe(
        Effect.filterOrFail(
          (copied): copied is ChatAttachment => copied !== null,
          () =>
            new QueuedAttachmentErrorFork(
              translatableMessage(msg`Could not copy ${{ name: attachment.name }}.`),
            ),
        ),
      ),
    );
  },
});

/** Makes one upload to `to` per item, or none: a failure deletes the uploads made before it. */
function uploadEach<A, E, R>(
  to: EnvironmentId,
  items: ReadonlyArray<A>,
  each: (item: A) => Effect.Effect<ChatAttachment, E, R>,
) {
  const made: Array<ChatAttachment> = [];
  return Effect.forEach(items, (item) =>
    each(item).pipe(Effect.tap((upload) => Effect.sync(() => made.push(upload)))),
  ).pipe(Effect.tapError(() => Effect.sync(() => dropUploads(to, made))));
}

/** Deletes pending uploads; a server that accepts a send keeps its own copies. */
function dropUploads(environmentId: EnvironmentId, attachments: ReadonlyArray<ChatAttachment>) {
  for (const { id } of attachments) {
    deletePendingAttachmentUpload({
      registry: appAtomRegistry,
      remove: attachmentEnvironment.remove,
      environmentId,
      attachmentId: id,
    });
  }
}

const NO_QUEUED: ReadonlyArray<ColleagueQueuedMessageFork> = [];
const isEnvironmentAuthorizationError = Schema.is(EnvironmentAuthorizationError);
const FIRST_RETRY_MS = 30_000;
const LAST_RETRY_MS = 10 * 60_000;
const quiet = { reportFailure: false } as const;

// Messages that failed to send or leave the queue: each waits twice as long as before it tries
// again while their colleague stays connected, and a reconnect tries it at once. Their rows say
// they could not send meanwhile.
const heldAtom = Atom.make<
  ReadonlyMap<string, { readonly tries: number; readonly retryAt: number }>
>(new Map()).pipe(Atom.keepAlive, Atom.withLabel("colleagues:outbox-held"));

/**
 * Holds a message after a failure; true the first time, when the sender should hear of it. One
 * another window sends, or one withdrawn, waits without counting as a failure.
 */
function hold(id: string, failed = true) {
  const held = appAtomRegistry.get(heldAtom);
  const tries = (held.get(id)?.tries ?? 0) + (failed ? 1 : 0);
  const wait = Math.min(FIRST_RETRY_MS * 2 ** Math.max(tries - 1, 0), LAST_RETRY_MS);
  appAtomRegistry.set(heldAtom, new Map(held).set(id, { tries, retryAt: Date.now() + wait }));
  return failed && tries === 1;
}

function release(ids: ReadonlyArray<string>) {
  const held = new Map(appAtomRegistry.get(heldAtom));
  if (ids.filter((id) => held.delete(id)).length > 0) appAtomRegistry.set(heldAtom, held);
}

function useOutbox(server: EnvironmentId | null) {
  const { data } = useEnvironmentQuery(server === null ? null : outboxAtom(server));
  return data ?? NO_QUEUED;
}

/**
 * A colleague's thread: what waits for it here, whether a send now queues (their environment is
 * not connected), and the queue's changes.
 */
export function useColleagueOutboxFork(
  thread:
    | {
        readonly environmentId: EnvironmentId;
        readonly id: ThreadId;
        readonly collaboratorFork?: OrchestrationV2ThreadShell["collaboratorFork"];
      }
    | null
    | undefined,
) {
  const colleague = useAtomValue(colleaguePeopleAtomFork)
    .flatMap((person) => person.machines)
    .find((machine) => machine.environmentId === thread?.environmentId);
  const queueServers = useAtomValue(queueServersAtom);
  const server = (thread && queueServers.get(thread.environmentId)) ?? null;
  const { environments } = useWithColleaguesFork(useEnvironments());
  const queue = useAtomCommand(queueCommand, quiet);
  const uploadAll = useAtomCommand(uploadAllCommand, quiet);
  const gt = useGT();
  const messages = useMessages();
  const unqueue = useAtomCommand(unqueueCommand, quiet);
  const queued = useOutbox(server).filter(
    (message) =>
      message.environmentId === thread?.environmentId &&
      message.threadId === thread.id &&
      !message.leaveFork,
  );
  const environment = environments.find(
    (candidate) => candidate.environmentId === thread?.environmentId,
  );
  const online = environment?.connection.phase === "connected";
  return {
    /** The environment of mine that keeps the queue and its files. */
    server,
    queued,
    online,
    held: useAtomValue(heldAtom),
    /** The host took the share away, so what waits here can never send. */
    unshared: thread?.collaboratorFork === "frozen" || thread?.collaboratorFork === "read",
    name: colleague?.name ?? environment?.label ?? "",
    /** A saved colleague's name; null on a guest link. */
    colleague: colleague?.name ?? null,
    /** Only a saved colleague's thread queues, and only while their machine is away. */
    queues: server !== null && thread != null && colleague !== undefined && !online,
    queue: async (
      text: string,
      files: ReadonlyArray<ComposerAttachment>,
      mentionsFork: readonly PersonMentionFork[] = [],
    ) => {
      if (server === null || thread == null) return null;
      const uploaded =
        files.length === 0 ? null : await uploadAll({ to: server, attachments: files });
      if (uploaded !== null && uploaded._tag !== "Success") return uploaded;
      const attachments = uploaded?.value ?? [];
      const result = await queue({
        environmentId: server,
        input: {
          environmentId: thread.environmentId,
          threadId: thread.id,
          text,
          ...(mentionsFork.length === 0 ? {} : { mentionsFork }),
          ...(attachments.length === 0 ? {} : { attachments }),
        },
      });
      if (result._tag !== "Success") dropUploads(server, attachments);
      // The message cancelled any waiting leave.
      else
        toastManager.close(
          leaveToastId({ environmentId: thread.environmentId, threadId: thread.id }),
        );
      return result;
    },
    /** Resolves true once the message left the queue. */
    unqueue: async (id: string) => {
      if (server === null) return false;
      const result = await unqueue({ environmentId: server, input: { id } });
      if (result._tag === "Success") return true;
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt`Could not withdraw the message`,
          description:
            collaboratorErrorTextFork(squashAtomCommandFailure(result), messages) ??
            gt`Try again in a moment.`,
        });
      }
      return false;
    },
  };
}

/** Queued messages wear the waiting-message look, with Edit and Withdraw while they wait. */
export function QueuedForColleagueFork({
  environmentId,
  server,
  messages,
  name,
  online,
  held,
  unshared,
  onEdit,
  onWithdraw,
}: {
  readonly environmentId: EnvironmentId;
  /** This app's own server, which keeps the queued files. */
  readonly server: EnvironmentId | null;
  readonly messages: ReadonlyArray<ColleagueQueuedMessageFork>;
  readonly name: string;
  readonly online: boolean;
  /** Messages waiting to try again; those with tries failed to send. */
  readonly held: ReadonlyMap<string, { readonly tries: number }>;
  /** The share is gone: each message says it was not sent, and offers its text to copy. */
  readonly unshared: boolean;
  readonly onEdit: (message: ColleagueQueuedMessageFork) => void;
  readonly onWithdraw: (message: ColleagueQueuedMessageFork) => void;
}) {
  const gt = useGT();
  const timestampFormat = useEnvironmentSettings(environmentId).timestampFormat;
  return (
    <section
      aria-label={gt`Sends when ${{ name }} is back`}
      className="relative mx-auto flex w-full max-w-(--chat-content-max-width) flex-col pb-4"
    >
      <ol className="flex flex-col items-end gap-3" aria-live="polite">
        {messages.map((message) => (
          <li key={message.id} className="group/queued flex w-full flex-col items-end gap-1">
            <div className="flex min-w-0 max-w-[80%] flex-col gap-2 rounded-2xl border border-dashed border-border px-3 py-2 text-muted-foreground text-sm">
              {server === null || message.attachments === undefined ? null : (
                <WaitingAttachmentsFork
                  environmentId={server}
                  threadRef={message}
                  attachments={message.attachments}
                />
              )}
              {isAttachmentOnlyBootstrapPrompt(message.text) ? null : (
                <p className="whitespace-pre-wrap wrap-anywhere">
                  {collaboratorMessageTextFork(message.text)}
                </p>
              )}
            </div>
            <div className="flex items-center gap-0.5 pe-1 text-muted-foreground text-xs">
              <span className="me-1 flex items-center px-1 opacity-0 transition-opacity duration-200 pointer-coarse:opacity-100 focus-within:opacity-100 group-hover/queued:opacity-100">
                <TimelineRowTimestamp
                  createdAt={message.queuedAt}
                  timestampFormat={timestampFormat}
                  alwaysVisible
                />
              </span>
              {unshared ? (
                <span className="flex items-center gap-1 px-1 text-warning">
                  <CircleAlertIcon aria-hidden className="size-3" />
                  {gt`Not sent: no longer shared`}
                </span>
              ) : online && (held.get(message.id)?.tries ?? 0) > 0 ? (
                <span className="flex items-center gap-1 px-1 text-warning">
                  <CircleAlertIcon aria-hidden className="size-3" />
                  {gt`Could not send, retrying`}
                </span>
              ) : (
                <span className="flex items-center gap-1 px-1">
                  <Clock3Icon aria-hidden className="size-3" />
                  {online ? gt`Sending…` : gt`Sends when ${{ name }} is back`}
                </span>
              )}
              {/* An edit takes back only the text, so a message with files is withdrawn instead. */}
              {message.attachments !== undefined && !unshared ? null : unshared ? (
                <MessageCopyButton
                  text={collaboratorMessageTextFork(message.text)}
                  size="icon-xs"
                  variant="ghost"
                />
              ) : (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={gt`Edit queued message`}
                        onClick={() => onEdit(message)}
                      />
                    }
                  >
                    <PencilIcon />
                  </TooltipTrigger>
                  <TooltipPopup>{gt`Edit`}</TooltipPopup>
                </Tooltip>
              )}
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={unshared ? gt`Remove message` : gt`Withdraw message`}
                      onClick={() => onWithdraw(message)}
                    />
                  }
                >
                  <XIcon />
                </TooltipTrigger>
                <TooltipPopup>
                  {unshared
                    ? gt({ context: "verb, removes a message that was not sent" })`Remove`
                    : gt`Withdraw`}
                </TooltipPopup>
              </Tooltip>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

/**
 * Delivers queued messages as each colleague's environment connects; mounted once per app. An agent
 * queues on the machine of mine it runs on, so every machine that keeps colleagues is flushed.
 */
export function ColleagueOutboxFlushFork() {
  const keepers = useAtomValue(colleagueKeepersAtomFork);
  return [...keepers].flatMap(([server, keeps]) =>
    keeps === "yes" ? [<OutboxFlush key={server} server={server} />] : [],
  );
}

const noShells = Atom.make([] as const);

function OutboxFlush({ server }: { readonly server: EnvironmentId }) {
  const gt = useGT();
  const messages = useMessages();
  const queued = useOutbox(server);
  const { environments } = useWithColleaguesFork(useEnvironments());
  const colleagueNames = useSharerNamesFork();
  // The complete list: a thread the host's tag filter hides from the sidebar still takes its messages.
  const shells = useAtomValue(
    queued.length > 0 ? environmentThreadShells.threadShellsAtom : noShells,
  );
  const submit = useAtomCommand(submitMessageCommand, quiet);
  // Only `send` and `approve` threads route here, which browsing their inbox never blocks
  // (`readSendPermittedFork`); the host's server checks each one.
  const startTurn = useAtomCommand(threadEnvironment.startTurn, quiet);
  const copyAll = useAtomCommand(copyAllCommand, quiet);
  const unqueue = useAtomCommand(unqueueCommand, quiet);
  const claim = useAtomCommand(claimCommand, quiet);
  const setJoined = useAtomCommand(setJoinedCommand, quiet);
  const flushing = useRef(false);
  // Bumped after each flush, so messages that became ready during it get their turn.
  const [, setRound] = useState(0);
  // After a reload the session's scopes arrive after the socket connects, and a send before them
  // is refused, so a colleague counts as back once both have.
  const operable = useEnvironmentsWithScope(environments, AuthOrchestrationOperateScope);
  const connected = new Set(
    environments
      .filter(
        (environment) =>
          environment.connection.phase === "connected" && operable.has(environment.environmentId),
      )
      .map((environment) => environment.environmentId),
  );
  const shellOf = (message: ColleagueQueuedMessageFork) =>
    shells.find(
      (shell) => shell.environmentId === message.environmentId && shell.id === message.threadId,
    );
  const route = (message: ColleagueQueuedMessageFork): OutboxRouteFork => {
    if (!connected.has(message.environmentId)) return null;
    if ((appAtomRegistry.get(heldAtom).get(message.id)?.retryAt ?? 0) > Date.now()) return null;
    if (message.leaveFork) return "leave";
    const access = shellOf(message)?.collaboratorFork;
    return access === "send" || access === "approve" ? access : null;
  };
  const leave = async (message: ColleagueQueuedMessageFork) => {
    const claimed = await claim({
      environmentId: server,
      input: { id: message.id, leaveFork: true },
    });
    if (claimed._tag === "Success" && claimed.value === false) {
      hold(message.id, false);
      return false;
    }
    const result =
      claimed._tag !== "Success"
        ? claimed
        : await setJoined({
            environmentId: message.environmentId,
            input: { threadId: message.threadId, joined: false },
          });
    if (result._tag === "Success") return true;
    // The host refuses to leave a thread it stopped sharing, so there is nothing left to do.
    const shell = shellOf(message);
    if (
      isEnvironmentAuthorizationError(squashAtomCommandFailure(result)) &&
      (shell === undefined || !joinedFork(shell))
    ) {
      return true;
    }
    if (hold(message.id) && !isAtomCommandInterrupted(result)) {
      toastManager.add({ type: "error", title: gt`Could not leave the thread` });
    }
    return false;
  };
  const deliver = async (
    message: ColleagueQueuedMessageFork,
    how: NonNullable<OutboxRouteFork>,
  ) => {
    if (how === "leave") return leave(message);
    const shell = shellOf(message);
    if (shell === undefined) return false;
    const target = collaboratorMessageCommandId(message.id);
    const copied =
      message.attachments === undefined
        ? null
        : await copyAll({
            from: server,
            to: message.environmentId,
            attachments: message.attachments,
          });
    const attachments = copied?._tag === "Success" ? copied.value : [];
    // A failed copy sent nothing, so it claims nothing: a withdraw or the next try may take it.
    // Otherwise this app's server hands each message to one window, and to none once withdrawn.
    const claimed =
      copied !== null && copied._tag !== "Success"
        ? copied
        : await claim({ environmentId: server, input: { id: message.id } });
    if (claimed._tag === "Success" && claimed.value === false) {
      dropUploads(message.environmentId, attachments);
      hold(message.id, false);
      return false;
    }
    const result =
      claimed._tag !== "Success"
        ? claimed
        : how === "approve"
          ? await submit({
              environmentId: message.environmentId,
              input: {
                threadId: message.threadId,
                text: message.text,
                id: message.id,
                ...(message.mentionsFork?.length ? { mentionsFork: message.mentionsFork } : {}),
                ...(attachments.length === 0 ? {} : { attachments }),
                ...(message.agentFork ? { agentFork: true } : {}),
              },
            })
          : await startTurn({
              environmentId: message.environmentId,
              input: {
                threadId: message.threadId,
                commandId: CommandId.make(target),
                message: {
                  messageId: MessageId.make(target),
                  role: "user",
                  text: message.text,
                  attachments,
                  ...(message.mentionsFork?.length || message.agentFork
                    ? {
                        context: {
                          version: 1 as const,
                          records: personMentionRecordsFromTransportFork(message.mentionsFork),
                          // The host replaces the rest of this claim with who sent it.
                          ...(message.agentFork
                            ? { collaboratorFork: { name: "", text: "", agent: true as const } }
                            : {}),
                        },
                      }
                    : {}),
                },
                runtimeMode: shell.runtimeMode,
                interactionMode: shell.interactionMode,
                dispatchMode: "queue",
                resendAfterSocketLoss: false,
              },
            });
    // The colleague's server keeps its own copies of what it took, and takes none on a repeat.
    dropUploads(message.environmentId, attachments);
    if (result._tag === "Success") return true;
    if (hold(message.id) && !isAtomCommandInterrupted(result)) {
      const environment = environments.find(
        (candidate) => candidate.environmentId === message.environmentId,
      );
      toastManager.add({
        type: "error",
        title: gt`Could not send your queued message to ${{
          name:
            colleagueNames.get(message.environmentId) ??
            environment?.label ??
            message.environmentId,
        }}`,
        description:
          collaboratorErrorTextFork(squashAtomCommandFailure(result), messages) ??
          gt`Could not deliver the message.`,
      });
    }
    return false;
  };
  // A failed removal holds the message too; its retry lands once, as the host skips a repeat.
  const remove = async (message: ColleagueQueuedMessageFork) => {
    const input = { id: message.id, delivered: true } as const;
    if ((await unqueue({ environmentId: server, input }))._tag === "Success") {
      release([message.id]);
      if (message.leaveFork) toastManager.close(leaveToastId(message));
      return true;
    }
    hold(message.id);
    return false;
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- delivers to a colleague's server, an external system, once its environment connects.
  useEffect(() => {
    const held = appAtomRegistry.get(heldAtom);
    release(
      [...held.keys()].filter((id) => {
        const message = queued.find((candidate) => candidate.id === id);
        return message === undefined || !connected.has(message.environmentId);
      }),
    );
    if (flushing.current) return;
    if (!colleagueOutboxReadyFork(queued, route)) {
      // A retry already due waits on what else holds it, such as the share, which re-renders.
      const now = Date.now();
      const due = [...appAtomRegistry.get(heldAtom).values()].map(({ retryAt }) => retryAt);
      const next = Math.min(...due.filter((retryAt) => retryAt > now));
      if (!Number.isFinite(next)) return;
      const retry = setTimeout(() => setRound((value) => value + 1), next - now);
      return () => clearTimeout(retry);
    }
    flushing.current = true;
    void flushColleagueOutboxFork(queued, { route, deliver, remove }).finally(() => {
      flushing.current = false;
      setRound((value) => value + 1);
    });
  });
  return null;
}
