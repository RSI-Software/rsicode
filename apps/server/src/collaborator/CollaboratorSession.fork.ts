// Fork-only (colleague-collab): adapts one session's RPC handlers to the threads shared with it.
// A collaborator session reaches a closed RPC set and command set, attributed to them. Share state
// stays in `CollaboratorShares.fork.ts`. On a team thread (`TeamThreads.fork.ts`) a saved colleague
// joins, or sends, as a hand share the host sees and can raise; their requests wait for the host.
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
} from "@t3tools/contracts/auth";
import {
  type CollaboratorMentionFork,
  type CollaboratorMentionErrorFork,
  type CollaboratorReadMentionInputFork,
  type PersonMentionFork,
  CollaboratorMessageDeliveryErrorFork,
  type CollaboratorMessageErrorFork,
  type CollaboratorMessageFork,
  type CollaboratorPresenceFeedFork,
  type CollaboratorResolveMessageInputFork,
  type CollaboratorSetJoinedInputFork,
  type CollaboratorSetTypingInputFork,
  CollaboratorShareErrorFork,
  type CollaboratorSubmitMessageInputFork,
  type CollaboratorTypingStateFork,
  type CollaboratorTypistFork,
  CollaboratorUnshareErrorFork,
  collaboratorAgentNameFork,
} from "@t3tools/contracts/collaborator.fork";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ArchivedShellSnapshot,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ShellStreamItem,
  type OrchestrationV2SubscribeShellInput,
  type OrchestrationV2ThreadLaunchInput,
  type OrchestrationV2CommandOutputFrame,
  type OrchestrationV2SubscribeCommandOutputInput,
  type OrchestrationV2SubscribeThreadInput,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ThreadStreamItem,
  OrchestrationV2DispatchCommandError,
} from "@t3tools/contracts/orchestrationV2";
import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { RpcScopeAuthorization, WS_METHODS } from "@t3tools/contracts/rpc";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { attachmentIsPendingUpload } from "../orchestration-v2/AttachmentClaims.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import { withoutParentSpan } from "../serverActivation.ts";
import type { CollaboratorShare, CollaboratorSharesFork } from "./CollaboratorShares.fork.ts";
import {
  collaboratorAttribution,
  type GrantAccessFork,
  hostAttribution,
  makeCollaboratorMessages,
} from "./CollaboratorMessages.fork.ts";
import { makeCollaboratorArtifacts } from "./CollaboratorArtifacts.fork.ts";
import { HOST_SUBJECT, makeCollaboratorPresence } from "./CollaboratorPresence.fork.ts";
import { isCollaboratorSubject } from "./collaboratorSubject.fork.ts";
import { makeOwnNameFork } from "./ownName.fork.ts";
import { markdownLinkExclusionRanges } from "@t3tools/shared/composerContextReferences";
import { sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import {
  personMentionRecordsFromTransportFork,
  personMentionTransportFork,
  writtenPersonMentionsFork,
} from "@t3tools/shared/personMentions.fork";
import { makeCollaboratorMentions } from "./CollaboratorMentions.fork.ts";
import { followInputRecipientsFork, InputRecipientsFork } from "./inputRecipients.fork.ts";
import { makeTeamThreads } from "./TeamThreads.fork.ts";

// Every host session is one person, so a host never sees their own other device.
const HOST_TYPIST: CollaboratorTypistFork = { subject: HOST_SUBJECT };

type Shares = ReadonlyMap<string, CollaboratorShare>;
type Service = CollaboratorSharesFork["Service"];

/** Everyone a thread was ever shared with, in the order they joined, so each keeps a colour. */
const peopleOf = (shares: Shares, threadId: string) =>
  [...shares.values()]
    .flatMap(({ name, since }) => {
      const at = since.get(threadId);
      return at === undefined ? [] : [{ name, at }];
    })
    .sort((a, b) => a.at - b.at)
    .map(({ name }) => name);

const sameIds = (a: Iterable<string> = [], b: Iterable<string> = []) => {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((id) => right.has(id));
};

const sameShare = (a: CollaboratorShare | undefined, b: CollaboratorShare | undefined) =>
  sameIds(a?.threadIds.keys(), b?.threadIds.keys()) &&
  [...(a?.threadIds ?? [])].every(([id, access]) => b?.threadIds.get(id) === access) &&
  sameIds(a?.frozen.keys(), b?.frozen.keys());

// Pins are the host's own inbox order; a collaborator's inbox never shows them.
const UNPINNED = { pinnedAt: null, pinOrderKey: null } as const;

const frozenShells = ({ share, subject }: ShellView) =>
  [...(share?.frozen.values() ?? [])].map((thread) => ({
    ...thread,
    ...UNPINNED,
    collaboratorFork: "frozen" as const,
    collaboratorSubjectFork: subject,
  }));

/** What one collaborator session reads: its hand shares, and the team projects of a colleague. */
interface ShellView {
  /** The collaborator's own subject, so their client knows its lines. */
  readonly subject: string;
  readonly share: CollaboratorShare | undefined;
  /** Team project ids; empty for a one-time guest. */
  readonly team: ReadonlySet<string>;
}

/** What the session was last sent: a snapshot resets both to what it holds. */
interface ShellVisible {
  readonly projects: Set<string>;
  /** Projects holding a hand-shared or frozen thread, so they stay visible outside the team. */
  readonly shareProjects: Set<string>;
  /** Live threads only; a frozen copy never updates. */
  readonly threads: Set<string>;
}

/**
 * The thread with its access in this view, or none: a hand share keeps its access, a team
 * thread's messages wait for the host. The collaborator's client reads its access from the thread,
 * and sorts a team-only thread out of their own inbox.
 */
const readableIn =
  ({ share, team, subject }: ShellView) =>
  <T extends OrchestrationV2ThreadShell>(thread: T) => {
    const shared = share?.threadIds.get(thread.id);
    const access = shared ?? (team.has(thread.projectId) ? ("approve" as const) : undefined);
    return access === undefined
      ? []
      : [
          {
            ...thread,
            ...UNPINNED,
            collaboratorFork: access,
            collaboratorSubjectFork: subject,
            ...(shared === undefined && { collaboratorViaTeamFork: true }),
          },
        ];
  };

/** Narrows one shell item; an authoritative snapshot resets `visible` to the readable threads'. */
const filterShellItem = (
  view: ShellView,
  visible: ShellVisible,
  item: OrchestrationV2ShellStreamItem,
): OrchestrationV2ShellStreamItem | undefined => {
  const { share, team } = view;
  const { projects, shareProjects } = visible;
  // A project item passes while the project is team now or holds a hand-shared thread.
  const projectReadable = (id: string) =>
    projects.has(id) && (team.has(id) || shareProjects.has(id));
  const readable = readableIn(view);
  const handShared = (id: string) =>
    share?.threadIds.has(id) === true || share?.frozen.has(id) === true;
  switch (item.kind) {
    case "synchronized":
      return item;
    case "snapshot": {
      const { olderSettled: _olderSettled, ...snapshot } = item.snapshot;
      // An enrichment snapshot only refreshes project metadata and carries no threads.
      if (item.resolvedRepositoryIdentityRoots !== undefined) {
        const readableProjects = snapshot.projects.filter((project) => projectReadable(project.id));
        const roots = new Set(readableProjects.map((project) => project.workspaceRoot));
        return {
          ...item,
          snapshot: { ...snapshot, projects: readableProjects },
          resolvedRepositoryIdentityRoots: item.resolvedRepositoryIdentityRoots.filter((root) =>
            roots.has(root),
          ),
        };
      }
      const live = snapshot.threads.flatMap(readable);
      const liveArchived = snapshot.archivedThreads.flatMap(readable);
      visible.threads.clear();
      for (const thread of [...live, ...liveArchived]) visible.threads.add(thread.id);
      // A frozen copy stands in for the live thread, so it never reveals later changes.
      const frozen = frozenShells(view).filter((thread) => !visible.threads.has(thread.id));
      const threads = [...live, ...frozen.filter((thread) => thread.archivedAt === null)];
      const archivedThreads = [
        ...liveArchived,
        ...frozen.filter((thread) => thread.archivedAt !== null),
      ];
      projects.clear();
      shareProjects.clear();
      for (const id of team) projects.add(id);
      for (const thread of [...threads, ...archivedThreads]) {
        projects.add(thread.projectId);
        if (handShared(thread.id)) shareProjects.add(thread.projectId);
      }
      return {
        ...item,
        snapshot: {
          ...snapshot,
          threads,
          archivedThreads,
          projects: snapshot.projects.filter((project) => projects.has(project.id)),
        },
      };
    }
    case "project.updated":
      return projectReadable(item.project.id) ? item : undefined;
    case "project.removed":
      return projectReadable(item.projectId) ? item : undefined;
    case "thread.updated": {
      const [thread] = readable(item.thread);
      if (thread !== undefined) {
        visible.threads.add(thread.id);
        if (handShared(thread.id)) shareProjects.add(thread.projectId);
        return { ...item, thread };
      }
      // A team thread moved to another project leaves the view.
      if (!visible.threads.delete(item.thread.id)) return undefined;
      const { sequence, location } = item;
      return { kind: "thread.removed", sequence, location, threadId: item.thread.id };
    }
    case "thread.removed":
      return visible.threads.delete(item.threadId) ? item : undefined;
  }
};

const {
  getArchivedShellSnapshot: ARCHIVE,
  dispatchCommand: DISPATCH,
  launchThread: LAUNCH,
  subscribeShell: SHELL,
  subscribeThread: THREAD,
  subscribeCommandOutput: OUTPUT,
} = ORCHESTRATION_V2_WS_METHODS;
const {
  collaboratorSubscribeMentionsFork: MENTIONS,
  collaboratorReadMentionFork: READ_MENTION,
  collaboratorSubscribeMessagesFork: MESSAGES,
  collaboratorSubmitMessageFork: SUBMIT,
  collaboratorResolveMessageFork: RESOLVE,
  collaboratorSetJoinedFork: SET_JOINED,
  collaboratorSetTypingFork: SET_TYPING,
  collaboratorSubscribeTypingFork: TYPING,
  collaboratorSubscribePresenceFork: PRESENCE,
} = WS_METHODS;

type MessageError = CollaboratorMessageErrorFork | EnvironmentAuthorizationError;

/** The waiting-message RPCs, answered per session: `null` is the host, who sees and sends all. */
export interface CollaboratorMessageHandlersFork {
  readonly [MENTIONS]: () => Stream.Stream<
    ReadonlyArray<CollaboratorMentionFork>,
    CollaboratorMentionErrorFork | EnvironmentAuthorizationError
  >;
  readonly [READ_MENTION]: (
    input: CollaboratorReadMentionInputFork,
  ) => Effect.Effect<void, CollaboratorMentionErrorFork | EnvironmentAuthorizationError>;
  readonly [MESSAGES]: () => Stream.Stream<
    ReadonlyArray<CollaboratorMessageFork>,
    EnvironmentAuthorizationError
  >;
  readonly [SUBMIT]: (
    input: CollaboratorSubmitMessageInputFork,
  ) => Effect.Effect<void, MessageError>;
  readonly [RESOLVE]: (
    input: CollaboratorResolveMessageInputFork,
  ) => Effect.Effect<void, MessageError>;
  readonly [SET_JOINED]: (
    input: CollaboratorSetJoinedInputFork,
  ) => Effect.Effect<void, CollaboratorShareErrorFork | EnvironmentAuthorizationError>;
}

/** The presence RPCs, answered per session: `null` is the host. */
export interface CollaboratorTypingHandlersFork {
  readonly [SET_TYPING]: (
    input: CollaboratorSetTypingInputFork,
  ) => Effect.Effect<void, EnvironmentAuthorizationError>;
  readonly [TYPING]: (input: {
    readonly threadId: ThreadId;
  }) => Stream.Stream<CollaboratorTypingStateFork, EnvironmentAuthorizationError>;
  readonly [PRESENCE]: () => Stream.Stream<
    CollaboratorPresenceFeedFork,
    EnvironmentAuthorizationError
  >;
}

// `options: never` accepts each upstream handler whatever its RPC options type.
export interface CollaboratorHandlersFork<A, E, R, SE, SR, TE, TR, LA, LE, LR, OE, OR, AE, AR> {
  readonly [DISPATCH]: (command: OrchestrationV2Command, options: never) => Effect.Effect<A, E, R>;
  readonly [LAUNCH]: (
    input: OrchestrationV2ThreadLaunchInput,
    options: never,
  ) => Effect.Effect<LA, LE, LR>;
  readonly [SHELL]: (
    input: OrchestrationV2SubscribeShellInput,
    options: never,
  ) => Stream.Stream<OrchestrationV2ShellStreamItem, SE, SR>;
  readonly [THREAD]: (
    input: OrchestrationV2SubscribeThreadInput,
    options: never,
  ) => Stream.Stream<OrchestrationV2ThreadStreamItem, TE, TR>;
  readonly [OUTPUT]: (
    input: OrchestrationV2SubscribeCommandOutputInput,
    options: never,
  ) => Stream.Stream<OrchestrationV2CommandOutputFrame, OE, OR>;
  readonly [ARCHIVE]: (
    input: object,
    options: never,
  ) => Effect.Effect<OrchestrationV2ArchivedShellSnapshot, AE, AR>;
}

const itemSequence = (item: OrchestrationV2ThreadStreamItem) =>
  item.kind === "snapshot"
    ? item.snapshotSequence
    : item.kind === "synchronized"
      ? 0
      : item.sequence;

const commandThreadId = (command: OrchestrationV2Command) =>
  command.type === "thread.fork" || command.type === "thread.merge_back"
    ? command.targetThreadId
    : command.type === "delegated_task.request" ||
        command.type === "delegated_task.wake-policy" ||
        command.type === "delegated_task.completion-delivery.acknowledge" ||
        command.type === "delegated_task.completion-delivery.dispose" ||
        command.type === "thread.created.record"
      ? command.parentThreadId
      : command.threadId;

/** The sender chose "Ask the agent", so the agent answers without judging who the line is for. */
const forcedReply = (command: { readonly context?: OrchestrationMessageContext | undefined }) =>
  command.context?.forceReplyFork === true;

/** An agent's line names it as the collaborator's; claiming that only lowers the author. */
const agentName = (name: string, agent: boolean | undefined) =>
  agent === true ? collaboratorAgentNameFork(name) : name;

/** Names the collaborator in the text the agent reads; their own words ride the context. */
const attributed = <Command extends Extract<OrchestrationV2Command, { readonly text: string }>>(
  author: { readonly name: string; readonly subject: string; readonly agent?: true | undefined },
  command: Command,
): Command => {
  const agent = author.agent ?? command.context?.collaboratorFork?.agent;
  const attribution = collaboratorAttribution(
    { subject: author.subject, name: agentName(author.name, agent) },
    command.text,
    forcedReply(command),
  );
  // Kept on the line, so an edit of the agent's queued message stays the agent's.
  const collaboratorFork = { ...attribution.context.collaboratorFork, ...(agent && { agent }) };
  return {
    ...command,
    text: attribution.text,
    context: { version: 1, records: [], ...command.context, collaboratorFork },
  };
};

/** Only the server attributes a message to a collaborator; a client's claim is dropped. */
const withoutCollaboratorAttribution = (
  command: OrchestrationV2Command,
): OrchestrationV2Command => {
  if (
    (command.type !== "message.dispatch" && command.type !== "queued-run.edit") ||
    command.context?.collaboratorFork === undefined
  ) {
    return command;
  }
  const { collaboratorFork: _claimed, ...context } = command.context;
  return { ...command, context };
};

const launchWithoutAttribution = (
  input: OrchestrationV2ThreadLaunchInput,
): OrchestrationV2ThreadLaunchInput => {
  const context = input.initialMessage?.context;
  if (input.initialMessage === undefined || context?.collaboratorFork === undefined) return input;
  const { collaboratorFork: _claimed, ...rest } = context;
  return { ...input, initialMessage: { ...input.initialMessage, context: rest } };
};

const notShared = (
  requiredScope: typeof AuthOrchestrationReadScope | typeof AuthOrchestrationOperateScope,
) =>
  new EnvironmentAuthorizationError({
    message: "This thread is no longer shared with you.",
    requiredScope,
  });

const notCollaboratorRpc = new EnvironmentAuthorizationError({
  message: "A collaborator session reaches only the threads shared with it.",
  requiredScope: AuthOrchestrationReadScope,
});

const needsApproval = new EnvironmentAuthorizationError({
  message: "The host approves your messages before they run. Send them from the composer.",
  requiredScope: AuthOrchestrationOperateScope,
});

// A `send` collaborator takes part in the conversation; managing the thread, its queued
// messages, its runtime mode, and its checkpoints stays the host's. Their own queued messages
// are the exception: they may edit or remove them.
const COLLABORATOR_COMMANDS: ReadonlySet<OrchestrationV2Command["type"]> = new Set([
  "message.dispatch",
  "queue.resume",
  "prepared-run.retry",
  "run.interrupt",
  "thread.stop",
  "subagent.stop",
  "runtime-request.respond",
  "thread.user-input.dismiss",
  "thread.model-selection.set",
  "thread.interaction-mode.set",
  "thread.visit",
  "thread.mark-unread",
]);

const hostOnly = new EnvironmentAuthorizationError({
  message: "Only the host can change this thread.",
  requiredScope: AuthOrchestrationOperateScope,
});

/** Other threads a message names, which it may change: a plan it completes, a sender to wake. */
const referencedThreadIds = (command: OrchestrationV2Command): ReadonlyArray<string> => {
  if (command.type !== "message.dispatch") return [];
  const source = command.notification?.source;
  return [
    command.sourcePlanRef?.threadId,
    command.senderThreadId,
    source !== undefined && "childThreadId" in source ? source.childThreadId : undefined,
  ].filter((id): id is ThreadId => id !== undefined && id !== command.threadId);
};

const notCollaborator = new EnvironmentAuthorizationError({
  message: "Only a collaborator submits messages for approval.",
  requiredScope: AuthOrchestrationOperateScope,
});

// The closed set a collaborator session may call. `wrapHandlers` narrows the shell, archive,
// thread, and dispatch handlers; every other listed RPC names one thread, which must be shared live.
const COLLABORATOR_OPEN_RPCS: ReadonlySet<string> = new Set([
  WS_METHODS.serverGetConfig,
  WS_METHODS.subscribeServerConfig,
  WS_METHODS.subscribeServerLifecycle,
  WS_METHODS.serverProbe,
  WS_METHODS.serverReportClientActivity,
  DISPATCH,
  SHELL,
  ARCHIVE,
  THREAD,
  MESSAGES,
  MENTIONS,
  PRESENCE,
  // Accepting a colleague invite saves the host; `ColleaguesFork.save` refuses any other caller.
  WS_METHODS.colleagueSaveFork,
]);
// A pending upload names no thread; whoever may send or request somewhere may upload, or drop
// their own upload, which its unguessable id alone reaches.
const UPLOAD_RPCS: ReadonlySet<string> = new Set([
  WS_METHODS.attachmentsCreateUploadUrl,
  WS_METHODS.attachmentsDelete,
]);
const COLLABORATOR_THREAD_RPCS: ReadonlySet<string> = new Set([
  SET_TYPING,
  READ_MENTION,
  SUBMIT,
  RESOLVE,
  SET_JOINED,
  TYPING,
  WS_METHODS.collaboratorThreadSharesFork,
  ORCHESTRATION_V2_WS_METHODS.getTurnDiff,
  ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff,
  ORCHESTRATION_V2_WS_METHODS.getTurnItem,
  ORCHESTRATION_V2_WS_METHODS.getThreadProjection,
  ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput,
  ORCHESTRATION_V2_WS_METHODS.searchThread,
  ORCHESTRATION_V2_WS_METHODS.searchThreadStream,
]);

const payloadThreadId = (payload: unknown): string | undefined => {
  const threadId = Predicate.isObject(payload)
    ? (payload as { threadId?: unknown }).threadId
    : undefined;
  return typeof threadId === "string" ? threadId : undefined;
};

/** The thread an asset URL request reads, or `null` for an unguessable upload id. */
const assetThreadId = (payload: unknown): string | null | undefined => {
  const resource = Predicate.isObject(payload)
    ? (payload as { resource?: { _tag?: unknown; threadId?: unknown } }).resource
    : undefined;
  if (resource?._tag === "attachment") return null;
  return resource?._tag === "tool-output-image" && typeof resource.threadId === "string"
    ? resource.threadId
    : undefined;
};

/** `rpcRefusal`'s pass for a linked artifact, which skips the file-read scope the grant lacks. */
const LINKED_ARTIFACT = "linked-artifact" as const;

export const makeCollaboratorSession = Effect.fn("makeCollaboratorSession")(function* (state: {
  /** The shares as they are now. */
  readonly current: () => Shares;
  /** The shares now and on every change. */
  readonly changes: Stream.Stream<Shares>;
  readonly isShared: (subject: string, threadId: string) => boolean;
  /** Joins a team thread at `approve`, even over a share the host stopped. */
  readonly join: (
    subject: string,
    threadId: ThreadId,
    name: string,
  ) => Effect.Effect<void, CollaboratorShareErrorFork>;
  /** Deletes the share, so team access alone remains; `setJoined` withdraws a waiting ask. */
  readonly leave: (
    subject: string,
    threadId: ThreadId,
  ) => Effect.Effect<void, CollaboratorShareErrorFork>;
  readonly grant: GrantAccessFork;
}) {
  const { current, changes, isShared } = state;
  /** Who can see a thread now, which the host's messages there name for the agent. */
  const sharedNames = (threadId: string) =>
    [...current().values()]
      .filter((share) => share.threadIds.has(threadId))
      .map((share) => share.name);
  const presence = yield* makeCollaboratorPresence;
  const teamThreads = yield* makeTeamThreads;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const ownName = yield* makeOwnNameFork;
  const hostName = ownName.current;
  const mentions = yield* makeCollaboratorMentions;
  const providers = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const eventSink = yield* EventSink.EventSinkV2;
  /** Who may be mentioned in a thread: the host and each live share, by subject. */
  const participants = Effect.fn("CollaboratorSharesFork.participants")(function* (
    threadId: string,
  ) {
    const names = new Map(
      [...current()].flatMap(([subject, share]) =>
        share.threadIds.has(threadId) ? [[subject, share.name] as const] : [],
      ),
    );
    return names.set("host", (yield* hostName) ?? "Owner");
  });
  /** Everyone of `people` an agent's text names with `@Name`, outside code and links. */
  const writtenSubjects = (people: ReadonlyMap<string, string>, text: string) => {
    const written = writtenPersonMentionsFork(
      [...people].map(([subject, name]) => ({ subject, name })),
    )(text);
    if (written.length === 0) return new Set<string>();
    const excluded = markdownLinkExclusionRanges(text);
    return new Set(
      written
        .filter(({ index }) => !excluded.some(({ start, end }) => start <= index && index < end))
        .map(({ subject }) => subject),
    );
  };
  const inputRecipients = yield* InputRecipientsFork;
  inputRecipients.resolve = Effect.fnUntraced(function* (threadId, text) {
    if (text !== undefined && !text.includes("@")) return undefined;
    const people = yield* participants(threadId);
    if (text === undefined) return people.size > 1 ? [] : undefined;
    const named = writtenSubjects(people, text);
    const needed = [...people].flatMap(([subject, name]) =>
      named.has(subject) &&
      (subject === HOST_SUBJECT || current().get(subject)?.threadIds.get(threadId) === "send")
        ? [{ subject, name }]
        : [],
    );
    return needed.some(({ subject }) => subject !== HOST_SUBJECT) ? needed : undefined;
  });
  yield* followInputRecipientsFork({
    sql: yield* SqlClient.SqlClient,
    eventSink,
    changes,
  }).pipe(withoutParentSpan, Effect.forkScoped);
  /** Marks everyone an agent's finished text names with `@Name`, at its message or tool item. */
  const markWrittenMentions = Effect.fn("CollaboratorSharesFork.markWrittenMentions")(function* (
    source: { readonly threadId: ThreadId; readonly id: string; readonly text: string },
    providerInstanceId: ProviderInstanceId,
  ) {
    const recipients = writtenSubjects(yield* participants(source.threadId), source.text);
    if (recipients.size === 0) return;
    const instance = yield* providers.getInstance(providerInstanceId);
    if (instance === undefined) return;
    const senderName =
      instance.displayName ??
      (yield* instance.snapshot.getSnapshot).displayName ??
      instance.driverKind;
    for (const recipient of recipients) {
      yield* mentions.mentionAsAgent({
        threadId: source.threadId,
        messageId: source.id,
        recipient,
        providerInstanceId,
        driver: instance.driverKind,
        senderName,
      });
    }
  });
  /** The finished text an event shows as the agent's own words, and the row that shows it. */
  const agentText = ({ type, payload, threadId }: OrchestrationV2DomainEvent) => {
    if (type === "message.updated")
      return payload.role === "assistant" && !payload.streaming
        ? { threadId, id: payload.id, text: payload.text }
        : undefined;
    if (
      type !== "turn-item.updated" ||
      payload.type !== "dynamic_tool" ||
      payload.status !== "completed"
    )
      return undefined;
    const text = sentMessageFromToolItem(payload);
    return text === undefined ? undefined : { threadId, id: payload.id, text };
  };
  for (const eventType of ["message.updated", "turn-item.updated"] as const) {
    yield* Stream.unwrap(
      Effect.map(eventSink.latestSequence(), (afterSequence) =>
        eventSink.stream({ afterSequence, eventType }),
      ),
    ).pipe(
      Stream.runForEach(({ event }) => {
        const source = agentText(event);
        return source?.text.includes("@") && event.providerInstanceId !== undefined
          ? markWrittenMentions(source, event.providerInstanceId).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Could not record an agent's mentions", {
                  threadId: event.threadId,
                  cause,
                }),
              ),
            )
          : Effect.void;
      }),
      Effect.catchCause((cause) =>
        Effect.logWarning("Agent mentions stopped", { eventType, cause }),
      ),
      withoutParentSpan,
      Effect.forkScoped,
    );
  }
  const validateMentions = Effect.fn("CollaboratorSharesFork.validateMentions")(function* (
    threadId: string,
    sender: string,
    selected: readonly PersonMentionFork[] | undefined,
  ) {
    if (selected === undefined || selected.length === 0) return [];
    const names = yield* participants(threadId);
    const result: PersonMentionFork[] = [];
    for (const mention of selected) {
      if (mention.subject === sender) continue;
      const name = names.get(mention.subject);
      if (name === undefined) return yield* notShared(AuthOrchestrationReadScope);
      result.push({ ...mention, name: name.slice(0, 200) });
    }
    return result;
  });
  const validateCommandMentions = Effect.fn("CollaboratorSharesFork.validateCommandMentions")(
    function* (
      command: Extract<OrchestrationV2Command, { type: "message.dispatch" | "queued-run.edit" }>,
      sender: string,
    ) {
      const selected = personMentionTransportFork(command.text, command.context?.records);
      const validated = yield* validateMentions(command.threadId, sender, selected);
      if (command.context === undefined) return command;
      return {
        ...command,
        context: {
          ...command.context,
          records: [
            ...command.context.records.filter((record) => record.kind !== "person-fork"),
            ...personMentionRecordsFromTransportFork(validated),
          ],
        },
      };
    },
  );
  const messages = yield* makeCollaboratorMessages(
    (threadId) => hostName.pipe(Effect.map((host) => ({ host, others: sharedNames(threadId) }))),
    state.grant,
    validateMentions,
  );

  const shell = <SE, SR>(
    subject: string,
    input: OrchestrationV2SubscribeShellInput,
    open: (
      input: OrchestrationV2SubscribeShellInput,
    ) => Stream.Stream<OrchestrationV2ShellStreamItem, SE, SR>,
  ) => {
    // Always a full, untrimmed snapshot: a resume could skip a thread shared since the last
    // connection, and the omissions could hide a shared thread. Full rows only: the filter redacts
    // a whole thread, so a sparse patch would be dropped and leave the guest's row stale.
    const {
      afterSequence: _resume,
      omitIdleSubagents: _idle,
      omitOlderSettled: _settled,
      acceptShellDeltas: _deltas,
      ...fresh
    } = input;
    // A shared thread moving to a project the collaborator cannot see re-snapshots to bring it in.
    const narrowed = (view: ShellView): Stream.Stream<OrchestrationV2ShellStreamItem, SE, SR> =>
      Stream.suspend(() => {
        const visible: ShellVisible = {
          projects: new Set(),
          shareProjects: new Set(),
          threads: new Set(),
        };
        let moved = false;
        return open(fresh).pipe(
          // Team access rereads the committed marks, so no item leaves after an unmark.
          Stream.mapEffect((item) =>
            (view.team.size === 0
              ? Effect.succeed(view)
              : Effect.map(teamThreads.marksOf(subject), (team) => ({ ...view, team }))
            ).pipe(Effect.map((current) => filterShellItem(current, visible, item))),
          ),
          Stream.filter(Predicate.isNotUndefined),
          Stream.takeUntil(
            (item) =>
              (moved =
                item.kind === "thread.updated" && !visible.projects.has(item.thread.projectId)),
            { excludeLast: true },
          ),
          Stream.concat(Stream.suspend(() => (moved ? narrowed(view) : Stream.empty))),
        );
      });
    // A colleague's view also re-snapshots when a project is marked or unmarked team.
    return Stream.zipLatest(
      changes.pipe(
        Stream.map((shares) => shares.get(subject)),
        Stream.changesWith(sameShare),
      ),
      teamMarks(subject).pipe(Stream.changesWith<ReadonlySet<string>>(sameIds)),
    ).pipe(
      Stream.map(([share, team]): ShellView => ({ subject, share, team })),
      Stream.switchMap(narrowed),
    );
  };

  // The one access rule. Untraced: it gates every command output frame.
  const accessWith = Effect.fnUntraced(function* (
    subject: string,
    threadId: string,
    inTeam: Effect.Effect<boolean>,
  ) {
    const shared = current().get(subject)?.threadIds.get(threadId);
    if (shared !== undefined) return shared;
    return (yield* inTeam) ? ("approve" as const) : undefined;
  });
  const sendAccess: Service["sendAccess"] = (subject, threadId) =>
    accessWith(subject, threadId, teamThreads.readable(subject, threadId));
  const canRead: Service["canRead"] = (subject, threadId) =>
    Effect.map(sendAccess(subject, threadId), (access) => access !== undefined);
  const readableOf: Service["readableOf"] = Effect.fn("CollaboratorSharesFork.readableOf")(
    function* (subject, listed) {
      const team = yield* teamThreads.marksOf(subject);
      return yield* Effect.filter(listed, ({ id, projectId }) =>
        Effect.map(
          accessWith(subject, id, Effect.succeed(team.has(projectId))),
          (access) => access !== undefined,
        ),
      );
    },
  );

  // A share or team mark changing hides or reveals waiting requests with no message changing.
  const accessTouched = Stream.zipLatest(changes, teamThreads.changes);

  const NO_TEAM: ReadonlySet<string> = new Set();
  /** The team projects a subject reads, now and on every touch; none for a one-time guest. */
  const teamMarks = (subject: string) =>
    teamThreads.changes.pipe(
      // A failed watcher publishes none, and lists none until it reads fresh marks.
      Stream.mapEffect((marks) =>
        marks.size === 0 ? Effect.succeed(NO_TEAM) : teamThreads.marksOf(subject),
      ),
    );

  // Each touch rechecks access; `team` is read access through a team project, which every
  // frame rechecks too, so none leaves once the thread or project leaves the team.
  const accessOf = (subject: string, threadId: string, shares: Shares) => {
    const share = shares.get(subject);
    if (share?.threadIds.has(threadId)) return Effect.succeed("live" as const);
    const stopped = share?.frozen.has(threadId) ? ("frozen" as const) : ("none" as const);
    return teamThreads
      .readable(subject, threadId)
      .pipe(Effect.map((read) => (read ? ("team" as const) : stopped)));
  };
  const accessChanges = (subject: string, threadId: string) =>
    Stream.zipLatest(changes, teamMarks(subject)).pipe(
      Stream.mapEffect(([shares]) => accessOf(subject, threadId, shares)),
      Stream.changes,
    );

  const readsArtifact = yield* makeCollaboratorArtifacts({
    sharedThreadIds: (subject) => current().get(subject)?.threadIds.keys() ?? [],
    teamProjects: teamThreads.marksOf,
    canRead,
  });

  const rpcRefusal = Effect.fn("CollaboratorSharesFork.rpcRefusal")(function* (
    subject: string,
    method: string,
    payload: unknown,
  ) {
    if (COLLABORATOR_OPEN_RPCS.has(method)) return undefined;
    if (UPLOAD_RPCS.has(method)) {
      const live = (current().get(subject)?.threadIds.size ?? 0) > 0;
      return live || (yield* teamThreads.marksOf(subject)).size > 0
        ? undefined
        : notShared(AuthOrchestrationOperateScope);
    }
    const artifact = yield* readsArtifact(subject, method, payload);
    if (artifact !== undefined) return artifact ? LINKED_ARTIFACT : notCollaboratorRpc;
    const threadId = COLLABORATOR_THREAD_RPCS.has(method)
      ? payloadThreadId(payload)
      : method === WS_METHODS.assetsCreateUrl
        ? assetThreadId(payload)
        : undefined;
    if (threadId === null) return undefined;
    if (threadId === undefined) return notCollaboratorRpc;
    return (yield* canRead(subject, threadId)) ? undefined : notShared(AuthOrchestrationReadScope);
  });

  const guardRpc: Service["guardRpc"] = (subject) =>
    Effect.updateService(RpcScopeAuthorization, (authorize) =>
      isCollaboratorSubject(subject)
        ? (effect, options) =>
            rpcRefusal(subject, options.rpc._tag, options.payload).pipe(
              Effect.flatMap((refusal) =>
                refusal === undefined
                  ? authorize(effect, options)
                  : refusal === LINKED_ARTIFACT
                    ? effect
                    : Effect.fail(refusal),
              ),
            )
        : authorize,
    );

  const messageHandlers: Service["messageHandlers"] = (subject) =>
    subject === null || !isCollaboratorSubject(subject)
      ? {
          [MENTIONS]: () => mentions.subscribe("host", () => Effect.succeed(true), accessTouched),
          [READ_MENTION]: (input) => mentions.read("host", input),
          [MESSAGES]: () =>
            // The host's work is what still waits; a dismissed message is its author's to clear.
            messages.visible(
              (message) =>
                message.outcome === undefined
                  ? canRead(message.subject, message.threadId)
                  : Effect.succeed(false),
              accessTouched,
            ),
          [SUBMIT]: () => Effect.fail(notCollaborator),
          [RESOLVE]: (input) => messages.resolve(input, null),
          [SET_JOINED]: () => Effect.fail(notCollaborator),
        }
      : collaboratorMessageHandlers(subject);

  // A collaborator with `send` access dispatches like the host; this path is for `approve`,
  // and for a team thread, never shared by hand, from a saved colleague.
  const submitRequest = Effect.fn("CollaboratorSharesFork.submitRequest")(function* (
    subject: string,
    input: CollaboratorSubmitMessageInputFork,
  ) {
    const agentFork = "agentFork" in input ? input.agentFork : undefined;
    if ((yield* sendAccess(subject, input.threadId)) !== "approve") {
      return yield* notShared(AuthOrchestrationOperateScope);
    }
    const share = current().get(subject);
    const handShared = share?.threadIds.has(input.threadId) === true;
    const name = handShared
      ? share.name
      : yield* teamThreads.colleagueName(subject, input.threadId);
    if (name === undefined) return yield* notShared(AuthOrchestrationOperateScope);
    // Sending in a team thread joins it, so the host sees who asked.
    if (!handShared) {
      yield* state
        .join(subject, input.threadId, name)
        .pipe(
          Effect.mapError(
            (cause) =>
              new CollaboratorMessageDeliveryErrorFork({ threadId: input.threadId, cause }),
          ),
        );
    }
    yield* messages.submit({ ...input, subject, name: agentName(name, agentFork) });
  });

  // A team thread joins and leaves; a hand share only leaves, as only the host shares it again.
  // Only a saved colleague leaves a hand share: the host's share list never offers a one-time guest again.
  const setJoined = Effect.fn("CollaboratorSharesFork.setJoined")(function* (
    subject: string,
    { threadId, joined }: CollaboratorSetJoinedInputFork,
  ) {
    const name = yield* teamThreads.colleagueName(subject, threadId);
    const handLeave = !joined && isShared(subject, threadId);
    if (name === undefined && !(handLeave && (yield* teamThreads.savedName(subject)))) {
      return yield* notShared(AuthOrchestrationOperateScope);
    }
    if (joined === isShared(subject, threadId)) return;
    if (joined && name !== undefined) return yield* state.join(subject, threadId, name);
    // Inside `exclusive`, so the host's grant of the ask lands before the leave or not at all.
    // A team reader keeps reading, so only their ask goes; a hand share's leave drops all, as unshare does.
    yield* messages.exclusive(
      messages.drop(subject, threadId, name !== undefined).pipe(
        Effect.mapError(
          (cause) =>
            new CollaboratorShareErrorFork({
              operation: name === undefined ? "drop-messages" : "drop-ask",
              threadId,
              cause,
            }),
        ),
        Effect.andThen(state.leave(subject, threadId)),
      ),
    );
    yield* presence.drop(threadId, subject);
  });

  const collaboratorMessageHandlers = (subject: string): CollaboratorMessageHandlersFork => ({
    [MENTIONS]: () =>
      mentions.subscribe(subject, (threadId) => canRead(subject, threadId), accessTouched),
    [READ_MENTION]: Effect.fn("CollaboratorSharesFork.readMention")(function* (input) {
      if (!(yield* canRead(subject, input.threadId)))
        return yield* notShared(AuthOrchestrationReadScope);
      yield* mentions.read(subject, input);
    }),
    [MESSAGES]: () =>
      messages.visible(
        (message) =>
          message.subject === subject ? canRead(subject, message.threadId) : Effect.succeed(false),
        accessTouched,
      ),
    // Checked inside `exclusive`, so an unshare in flight finishes first.
    [SUBMIT]: (input) => messages.exclusive(submitRequest(subject, input)),
    // A collaborator can withdraw or clear a message, never send it past the host.
    [RESOLVE]: (input) =>
      input.decision === "dismiss"
        ? messages.resolve(input, subject)
        : Effect.fail(notShared(AuthOrchestrationOperateScope)),
    [SET_JOINED]: (input) => setJoined(subject, input),
  });

  // A hand share, or the host's with one, passes drafts; team access passes only who types.
  // One stream of touches, so no frame pairs new shares with old access.
  const typingContext = (
    threadId: string,
    touches: Stream.Stream<readonly [Shares, unknown]>,
    seenOf: (shares: Shares) => Effect.Effect<"draft" | "presence" | undefined>,
    you: (shares: Shares) => string | undefined,
  ) =>
    touches.pipe(
      Stream.mapEffect(([shares]) =>
        Effect.map(seenOf(shares), (seen) => ({
          seen,
          people: peopleOf(shares, threadId),
          you: you(shares),
        })),
      ),
      Stream.changesWith((a, b) => JSON.stringify(a) === JSON.stringify(b)),
    );

  /** Each visible shared thread's people by subject: the host, and everyone it is shared with. */
  const sharedPeople = (shares: Shares, visible: (threadId: string) => boolean) => {
    const threads = new Map<ThreadId, Map<string, string | undefined>>();
    for (const [subject, share] of shares) {
      for (const id of share.threadIds.keys()) {
        if (!visible(id)) continue;
        // Share maps key by the `ThreadId` each share was made with.
        const threadId = id as ThreadId;
        const people = threads.get(threadId) ?? new Map([[HOST_SUBJECT, undefined]]);
        people.set(subject, share.name);
        threads.set(threadId, people);
      }
    }
    return threads;
  };
  const presenceFeed = (
    viewer: string,
    touches: Stream.Stream<readonly [Shares, unknown]>,
    visible: (shares: Shares) => (threadId: string) => boolean,
    reads: (threadId: ThreadId) => Effect.Effect<boolean>,
  ) =>
    presence.feed(
      viewer,
      touches.pipe(
        Stream.mapEffect(([shares]) =>
          Effect.map(hostName, (name) => ({
            participants: sharedPeople(shares, visible(shares)),
            hostName: name,
          })),
        ),
      ),
      reads,
    );

  /**
   * A composer heartbeat from `subject`, or the host for `null`: neither typing nor viewing
   * leaves. Untraced: one every 2s per typist; a span each would flood traces.
   */
  const heartbeat = Effect.fnUntraced(function* (
    subject: string | null,
    { threadId, typing, viewing, draft, ...slot }: CollaboratorSetTypingInputFork,
  ) {
    const who = subject ?? HOST_SUBJECT;
    if (!typing && viewing !== true)
      return yield* presence.stop(threadId, { subject: who, ...slot });
    const state = { typing, viewing };
    const drafted = draft === undefined ? {} : { draft };
    if (subject === null) {
      return yield* presence.set(threadId, { ...HOST_TYPIST, ...slot, ...drafted }, state);
    }
    const share = current().get(subject);
    if (share?.threadIds.has(threadId)) {
      return yield* presence.set(
        threadId,
        { subject, name: share.name, ...slot, ...drafted },
        state,
      );
    }
    // Team access shows only that they are there; their draft waits until they join.
    const name = yield* teamThreads.colleagueName(subject, threadId);
    if (name === undefined) return yield* notShared(AuthOrchestrationOperateScope);
    yield* presence.set(threadId, { subject, name, ...slot }, state);
  });

  const typingHandlers: Service["typingHandlers"] = (subject) => {
    if (subject === null || !isCollaboratorSubject(subject)) {
      return {
        [SET_TYPING]: (input) => heartbeat(null, input),
        [TYPING]: ({ threadId }) =>
          presence.state(
            threadId,
            HOST_TYPIST.subject,
            typingContext(
              threadId,
              accessTouched,
              (shares) =>
                [...shares.values()].some((share) => share.threadIds.has(threadId))
                  ? Effect.succeed("draft" as const)
                  : teamThreads
                      .teamRead(threadId)
                      .pipe(Effect.map((read) => (read ? ("presence" as const) : undefined))),
              () => undefined,
            ),
          ),
        // The host reads every thread; a colleague present on a team thread shows too.
        [PRESENCE]: () =>
          presenceFeed(
            HOST_SUBJECT,
            accessTouched,
            () => () => true,
            () => Effect.succeed(true),
          ),
      };
    }
    return {
      [SET_TYPING]: (input) => heartbeat(subject, input),
      [TYPING]: ({ threadId }) =>
        presence.state(
          threadId,
          subject,
          typingContext(
            threadId,
            Stream.zipLatest(changes, teamMarks(subject)),
            (shares) =>
              Effect.map(accessOf(subject, threadId, shares), (access) =>
                access === "live" ? "draft" : access === "team" ? "presence" : undefined,
              ),
            (shares) => shares.get(subject)?.name,
          ),
        ),
      // Only the threads shared with them; on a team thread, whoever is present.
      [PRESENCE]: () =>
        presenceFeed(
          subject,
          Stream.zipLatest(changes, teamMarks(subject)),
          (shares) => (threadId) => shares.get(subject)?.threadIds.has(threadId) === true,
          (threadId) => canRead(subject, threadId),
        ),
    };
  };

  /**
   * A queued run's message attribution, as the server wrote it. A failed read refuses the
   * command, since guessing would drop a reply's quote or an author's claim.
   */
  const queuedAttribution = Effect.fn("CollaboratorSharesFork.queuedAttribution")(
    function* (
      command: Extract<
        OrchestrationV2Command,
        { readonly type: "queued-run.edit" | "queued-run.cancel" }
      >,
    ) {
      const { threadId, runId } = command;
      const { runs } = yield* threads.getThreadRecords(threadId, ["runs"], { runIds: [runId] });
      const run = runs.find((candidate) => candidate.id === runId);
      if (run === undefined) return undefined;
      const messages = yield* threads.getMessagesById(threadId, [run.userMessageId]);
      return messages.get(run.userMessageId)?.context?.collaboratorFork;
    },
    (effect, command) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationV2DispatchCommandError({
              commandId: command.commandId,
              commandType: command.type,
              message: "Could not read the queued message. Try again.",
              cause,
            }),
        ),
      ),
  );

  /**
   * The host's line as the agent reads it; an edit keeps the waiting message a reply answers,
   * even once nobody shares the thread, and names its writer, who may read only through a team.
   * Undefined sends the line as typed.
   */
  const hostLine = Effect.fn("CollaboratorSharesFork.hostLine")(function* (
    command: Extract<
      OrchestrationV2Command,
      { readonly type: "message.dispatch" | "queued-run.edit" }
    >,
  ) {
    const replyTo =
      command.type === "queued-run.edit" ? (yield* queuedAttribution(command))?.replyTo : undefined;
    const shared = sharedNames(command.threadId);
    const others = replyTo === undefined ? shared : [...new Set([...shared, replyTo.name])];
    if (others.length === 0) return undefined;
    const host = yield* hostName;
    const attribution = hostAttribution(host, others, command.text, forcedReply(command), replyTo);
    const attributed: OrchestrationV2Command = {
      ...command,
      text: attribution.text,
      context: { version: 1, records: [], ...command.context, ...attribution.context },
    };
    return attributed;
  });

  const wrapHandlers: Service["wrapHandlers"] = (subject, handlers) => {
    // The caller assigns the result back onto `handlers`, so capture the originals now.
    const { [DISPATCH]: dispatch, [SHELL]: subscribeShell, [THREAD]: subscribeThread } = handlers;
    const { [LAUNCH]: launch, [OUTPUT]: subscribeOutput, [ARCHIVE]: archive } = handlers;
    if (!isCollaboratorSubject(subject)) {
      return {
        ...handlers,
        [DISPATCH]: (command, options) => {
          const clean = withoutCollaboratorAttribution(command);
          if (clean.type !== "message.dispatch" && clean.type !== "queued-run.edit") {
            return dispatch(clean, options);
          }
          // A prefix would hide a native command such as /compact from the provider.
          return validateCommandMentions(clean, "host").pipe(
            Effect.flatMap((validated) =>
              validated.text.trimStart().startsWith("/")
                ? dispatch(validated, options)
                : hostLine(validated).pipe(
                    Effect.flatMap((attributed) => dispatch(attributed ?? validated, options)),
                  ),
            ),
          );
        },
        [LAUNCH]: (input, options) => launch(launchWithoutAttribution(input), options),
      };
    }
    return {
      ...messageHandlers(subject),
      ...typingHandlers(subject),
      // Outside the collaborator's closed RPC set, so `guardRpc` refuses it first.
      [LAUNCH]: launch,
      [DISPATCH]: (command, options) =>
        sendAccess(subject, commandThreadId(command)).pipe(
          Effect.flatMap((access) => {
            const share = current().get(subject);
            if (access === "approve") return Effect.fail(needsApproval);
            if (access === undefined || share === undefined) {
              return Effect.fail(notShared(AuthOrchestrationOperateScope));
            }
            if (command.type === "queued-run.edit" || command.type === "queued-run.cancel") {
              return queuedAttribution(command).pipe(
                // A line with no subject predates it; its author is unknown, so it stays the host's.
                Effect.filterOrFail(
                  (author) => author?.subject === subject,
                  () => hostOnly,
                ),
                Effect.flatMap((author) =>
                  command.type === "queued-run.edit"
                    ? validateCommandMentions(command, subject).pipe(
                        Effect.flatMap((validated) =>
                          dispatch(
                            attributed(
                              { name: share.name, subject, agent: author?.agent },
                              validated,
                            ),
                            options,
                          ),
                        ),
                      )
                    : dispatch(command, options),
                ),
              );
            }
            if (!COLLABORATOR_COMMANDS.has(command.type)) return Effect.fail(hostOnly);
            if (referencedThreadIds(command).some((id) => share.threadIds.get(id) !== "send")) {
              return Effect.fail(notShared(AuthOrchestrationOperateScope));
            }
            if (command.type !== "message.dispatch") return dispatch(command, options);
            // A stored attachment id would hand the agent, and so them, another thread's file.
            if (!(command.attachments ?? []).every(attachmentIsPendingUpload)) {
              return Effect.fail(hostOnly);
            }
            return validateCommandMentions(command, subject).pipe(
              Effect.flatMap((validated) =>
                dispatch(attributed({ name: share.name, subject }, validated), options),
              ),
            );
          }),
        ),
      [SHELL]: (input, options) => shell(subject, input, (fresh) => subscribeShell(fresh, options)),
      // The archive lists the archived threads the shell would show, and only their projects.
      [ARCHIVE]: (input, options) =>
        Effect.all([archive(input, options), teamThreads.marksOf(subject)]).pipe(
          Effect.map(([snapshot, team]) => {
            const threads = snapshot.threads.flatMap(
              readableIn({ subject, share: current().get(subject), team }),
            );
            const projectIds = new Set(threads.map((thread) => thread.projectId));
            const projects = snapshot.projects.filter((project) => projectIds.has(project.id));
            return { ...snapshot, threads, projects };
          }),
        ),
      // Unshared pauses silently, since the client retries a failed stream every 250ms.
      // A frozen thread reports its cached copy current; a re-share resumes after the last
      // sequence sent.
      // Output is live only; it ends at the first frame after read access ends.
      [OUTPUT]: (input, options) =>
        subscribeOutput(input, options).pipe(
          Stream.takeWhileEffect(() => canRead(subject, input.threadId)),
        ),
      [THREAD]: (input, options) => {
        let afterSequence = input.afterSequence;
        return accessChanges(subject, input.threadId).pipe(
          Stream.switchMap((access) =>
            access === "live" || access === "team"
              ? subscribeThread(
                  afterSequence === undefined ? input : { ...input, afterSequence },
                  options,
                ).pipe(
                  Stream.filterEffect(() =>
                    access === "team"
                      ? teamThreads.readable(subject, input.threadId)
                      : Effect.succeed(true),
                  ),
                  Stream.tap((item) =>
                    Effect.sync(() => {
                      afterSequence = Math.max(afterSequence ?? 0, itemSequence(item));
                    }),
                  ),
                )
              : access === "frozen"
                ? Stream.make<[OrchestrationV2ThreadStreamItem]>({ kind: "synchronized" })
                : Stream.empty,
          ),
        );
      },
    };
  };

  // A frozen copy cannot follow up, so its waiting messages go first, and no submit lands
  // between them and `persist`. A failure leaves the share live, and a retry repeats every step.
  const endShare = Effect.fn("CollaboratorSharesFork.endShare")(function* (
    subject: string,
    threadId: ThreadId,
    persist: Effect.Effect<void, CollaboratorUnshareErrorFork>,
  ) {
    yield* messages.exclusive(
      messages.drop(subject, threadId).pipe(
        Effect.mapError(
          (cause) =>
            new CollaboratorUnshareErrorFork({ operation: "freeze-share", threadId, cause }),
        ),
        Effect.andThen(persist),
      ),
    );
    yield* presence.drop(threadId, subject);
  });

  return {
    handlers: {
      messageHandlers,
      typingHandlers,
      guardRpc,
      wrapHandlers,
      canRead,
      readableOf,
      sendAccess,
      colleaguesChanged: teamThreads.touch,
      hostName,
      hostNameDefault: ownName.fallback,
      hostNameChanges: ownName.changes,
    },
    endShare,
    moveMessages: messages.move,
  };
});
