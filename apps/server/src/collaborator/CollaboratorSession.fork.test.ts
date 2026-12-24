// oxlint-disable-next-line effecttsgo/node-builtin-import -- FileSystem cannot create a FIFO.
import * as NodeChildProcess from "node:child_process";

import { assert } from "@effect/vitest";
import { type ChatAttachment, ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import {
  COLLABORATOR_DRAFT_TEXT_MAX_CHARS,
  type CollaboratorDraftFork,
  type CollaboratorPresenceFeedFork,
  type CollaboratorTypingStateFork,
} from "@t3tools/contracts/collaborator.fork";
import { DEFAULT_SERVER_SETTINGS, ServerSettingsError } from "@t3tools/contracts/settings";
import { EnvironmentAuthenticatedPrincipal } from "@t3tools/contracts/environmentHttp";
import {
  type OrchestrationV2Command,
  type OrchestrationV2CommandOutputFrame,
  type OrchestrationV2ShellStreamItem,
  type OrchestrationV2ThreadLaunchInput,
  type OrchestrationV2ThreadStreamItem,
  ORCHESTRATION_V2_WS_METHODS,
} from "@t3tools/contracts/orchestrationV2";
import { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { RpcScopeAuthorization, WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import {
  ServerConfig as ServerConfigContract,
  ServerConfigStreamEvent,
  ServerLifecycleStreamEvent,
} from "@t3tools/contracts/server";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import type * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import * as TestClock from "effect/testing/TestClock";

import { createPendingAttachmentId, resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import { guardWsRpcHandlersFork } from "../wsRpcHandlers.fork.ts";
import { personMentionRecordsFromTransportFork } from "@t3tools/shared/personMentions.fork";
import { collaboratorAttribution, hostAttribution } from "./CollaboratorMessages.fork.ts";
import * as CollaboratorShares from "./CollaboratorShares.fork.ts";
import { InputRecipientsFork } from "./inputRecipients.fork.ts";
import {
  HOST,
  agentMessages,
  database,
  decodeSetTyping,
  decodeSubmitMessage,
  hostDispatches,
  other,
  otherProject,
  pairedSubjects,
  pairingLabels,
  projectEvents,
  projectOf,
  failReceipts,
  rejectedReceipts,
  shared,
  sharedProject,
  latestRuns,
  threadNotices,
  OTHER_SHOT,
  PNG,
  RELATIVE_SHOTS,
  ROOTED_SHOT,
  SHARED_ROOT,
  SHOWN_LINK,
  threadShell,
  tunnelClient,
  withService,
} from "./CollaboratorShares.fork.testFixtures.ts";

/** Sam as someone already shared with, so every test reaches the same person. */
const shareSam = (
  service: CollaboratorShares.CollaboratorSharesFork["Service"],
  threadId: string,
  access?: "send" | "approve",
) => service.shareWith({ threadId, subject: "colleague:sam", name: "Sam", access });

/** No saved colleagues, for share lists whose marks a test does not read. */
const noneSaved = Stream.succeed<ReadonlySet<string>>(new Set());

/** Who the thread is shared with now: the first answer of its live list. */
const sharesNow = (
  service: CollaboratorShares.CollaboratorSharesFork["Service"],
  threadId: string,
  viewer = "owner",
) =>
  Stream.runHead(service.threadShares(threadId, viewer, noneSaved)).pipe(
    Effect.map(Option.getOrThrow),
  );

const collaboratorPrompt = (name: string, text: string) =>
  collaboratorAttribution({ name, subject: "colleague:sam" }, text).text;

// `outputAfterRevoke` supplies command output.
const commandOutput: { queue?: Queue.Queue<OrchestrationV2CommandOutputFrame, Cause.Done> } = {};

/** Opens command output, revokes access, and counts the frames that still reach the collaborator. */
const outputAfterRevoke = Effect.fnUntraced(function* <OE, E, R>(
  open: (input: never, options: never) => Stream.Stream<OrchestrationV2CommandOutputFrame, OE>,
  threadId: string,
  revoke: Effect.Effect<unknown, E, R>,
) {
  const source = yield* Queue.unbounded<OrchestrationV2CommandOutputFrame, Cause.Done>();
  commandOutput.queue = source;
  const received = yield* Queue.unbounded<OrchestrationV2CommandOutputFrame>();
  const fiber = yield* open({ threadId } as never, undefined as never).pipe(
    Stream.runForEach((frame) => Queue.offer(received, frame)),
    Effect.forkChild,
  );
  const frame = (text: string) =>
    ({ kind: "append", text, truncated: false, running: true }) as const;
  yield* Queue.offer(source, frame("before"));
  assert.strictEqual((yield* Queue.take(received)).text, "before");
  yield* revoke;
  yield* Queue.offer(source, frame("after"));
  yield* Queue.end(source);
  yield* Fiber.join(fiber);
  delete commandOutput.queue;
  return yield* Queue.size(received);
});

const snapshot = () =>
  ({
    kind: "snapshot",
    snapshot: {
      threads: [shared, other].map((id) => ({
        id,
        projectId: projectOf[id],
        pinnedAt: "2026-01-01T00:00:00.000Z",
        pinOrderKey: "a0",
      })),
      archivedThreads: [],
      projects: [{ id: sharedProject }, { id: otherProject }],
    },
  }) as never as OrchestrationV2ShellStreamItem;
// Live shell events after each snapshot; the shell test supplies the queue.
const shellEvents: { queue?: Queue.Queue<OrchestrationV2ShellStreamItem> } = {};

// The host's archive: the hand-shared thread, the team thread, and one in a third project.
const hidden = ThreadId.make("hidden");
const hiddenProject = ProjectId.make("p-hidden");
const archivedShell = (id: ThreadId, projectId = projectOf[id]!) => ({
  ...threadShell(shared),
  id,
  projectId,
  archivedAt: threadShell(shared).createdAt,
});
const archive = () => ({
  schemaVersion: 1,
  snapshotSequence: 3,
  projects: [sharedProject, otherProject, hiddenProject].map((id) => ({ id })) as never,
  threads: [archivedShell(shared), archivedShell(other), archivedShell(hidden, hiddenProject)],
});

const shellInputs: Array<object> = [];
const threadInputs: Array<number | undefined> = [];
const handlers = {
  "orchestration.dispatchCommand": (command: OrchestrationV2Command, _options: never) =>
    Effect.succeed(command),
  "orchestration.launchThread": (input: OrchestrationV2ThreadLaunchInput, _options: never) =>
    Effect.succeed(input),
  "orchestration.subscribeShell": (input: object, _options: never) => {
    shellInputs.push(input);
    return Stream.concat(
      Stream.make(snapshot()),
      shellEvents.queue ? Stream.fromQueue(shellEvents.queue) : Stream.empty,
    );
  },
  "orchestration.getArchivedShellSnapshot": (_input: object, _options: never) =>
    Effect.succeed(archive()),
  "orchestration.subscribeCommandOutput": (_input: object, _options: never) =>
    commandOutput.queue ? Stream.fromQueue(commandOutput.queue) : Stream.never,
  "orchestration.subscribeThread": (
    input: { readonly afterSequence?: number | undefined },
    _options: never,
  ) => {
    threadInputs.push(input.afterSequence);
    return Stream.concat(
      Stream.make({ kind: "event", sequence: 4 } as never as OrchestrationV2ThreadStreamItem),
      Stream.never,
    );
  },
};

// Every value a collaborator must not receive carries this marker, fields of a later upstream too.
const HOST_ONLY = "/host-only";
const model = {
  slug: "opus",
  name: "Opus",
  isCustom: false,
  capabilities: {
    optionDescriptors: [
      { id: "fast", label: "Fast", type: "boolean" },
      { id: "effort", label: "Effort", type: "select", options: [{ id: "high", label: "High" }] },
    ],
  },
};
const hostModel = {
  ...model,
  capabilities: {
    optionDescriptors: model.capabilities.optionDescriptors.map((option) => ({
      ...option,
      later: HOST_ONLY,
    })),
    later: HOST_ONLY,
  },
  later: HOST_ONLY,
};
const agent = (instanceId: string, driver = "claudeAgent", rest: object = {}) => ({
  instanceId,
  driver,
  displayName: `Agent ${instanceId}`,
  continuation: { groupKey: `claude:home:${HOST_ONLY}` },
  runtimePaths: { homePath: HOST_ONLY, shadowHomePath: null },
  enabled: true,
  installed: true,
  version: HOST_ONLY,
  status: "warning",
  auth: { status: "authenticated", email: HOST_ONLY, label: HOST_ONLY, later: HOST_ONLY },
  checkedAt: "2026-01-01T00:00:00.000Z",
  message: `Signed in at ${HOST_ONLY}`,
  models: [hostModel],
  subProviders: [{ name: "zen" }, { name: "off", unavailableReason: HOST_ONLY }],
  slashCommands: [{ name: "compact" }],
  skills: [{ name: "review", path: `${HOST_ONLY}/SKILL.md`, enabled: true }],
  workspaceSnapshots: [
    { cwd: HOST_ONLY, checkedAt: "2026-01-01T00:00:00.000Z", slashCommands: [], skills: [] },
  ],
  mcpStartupFailures: [
    { name: HOST_ONLY, canDisable: true, definedBy: "settings", projectId: null },
  ],
  usageLimits: { later: HOST_ONLY },
  catalogDigest: HOST_ONLY,
  later: HOST_ONLY,
  ...rest,
});
const hostEnvironment = {
  environmentId: "env-host",
  label: "Host",
  platform: { os: "linux", arch: "x64" },
  serverVersion: "1.0.0",
  capabilities: {
    repositoryIdentity: true,
    collaboratorsFork: true,
    environmentThemes: true,
    serverInstallation: { kind: "npm-global", prefix: HOST_ONLY },
    later: HOST_ONLY,
  },
  later: HOST_ONLY,
};
const hostSettings = {
  ...DEFAULT_SERVER_SETTINGS,
  favorites: [{ provider: "claude_work", model: "opus" }],
  displayNameFork: "Robin",
  addProjectBaseDirectory: HOST_ONLY,
  hiddenThreadTags: [HOST_ONLY],
  mcpServers: { [HOST_ONLY]: { transport: { type: "stdio", command: HOST_ONLY } } },
  providerInstances: {
    claude_work: {
      driver: "claudeAgent",
      environment: [{ name: HOST_ONLY, value: HOST_ONLY, sensitive: false }],
      config: {
        homePath: HOST_ONLY,
        customModels: ["opus-mine", { slug: "haiku-mine", name: "Mine", later: HOST_ONLY }],
      },
    },
    acp_agent: {
      driver: "acpRegistry",
      config: { source: "registry", agentId: "goose", command: HOST_ONLY },
    },
    claude_off: { driver: "claudeAgent", enabled: false },
  },
  projectSettingsOverrides: {
    [HOST_ONLY]: { providerInstances: { claude_off: { enabled: true }, pi: { enabled: true } } },
  },
  later: HOST_ONLY,
};
const hostConfig = {
  environment: hostEnvironment,
  auth: {
    policy: "loopback-browser",
    bootstrapMethods: [],
    sessionMethods: ["bearer-access-token"],
    sessionCookieName: "session",
    later: HOST_ONLY,
  },
  cwd: HOST_ONLY,
  hostname: HOST_ONLY,
  homeDirectory: HOST_ONLY,
  keybindingsConfigPath: HOST_ONLY,
  keybindings: [],
  issues: [{ kind: "keybindings.malformed-config", message: HOST_ONLY }],
  providers: [agent("claude_work"), agent("acp_agent", "acpRegistry"), agent("claude_off")],
  availableEditors: ["cursor"],
  remoteOpenTargets: [{ kind: "mdns", host: HOST_ONLY }],
  directEndpoints: [{ kind: "lan", httpBaseUrl: HOST_ONLY }],
  observability: {
    logsDirectoryPath: HOST_ONLY,
    localTracingEnabled: true,
    otlpTracesUrl: HOST_ONLY,
    otlpTracesEnabled: true,
    otlpMetricsEnabled: true,
    otlpLogsEnabled: true,
  },
  settings: hostSettings,
  scratchWorkspaceRoot: HOST_ONLY,
  newProjectsRoot: HOST_ONLY,
  threadFind: true,
  serverTime: "2026-01-01T00:00:00.000Z",
  later: HOST_ONLY,
};

const visibleThreads = (item: OrchestrationV2ShellStreamItem) =>
  item.kind === "snapshot" ? item.snapshot.threads.map((thread) => thread.id) : [];
const frozenThreads = (item: OrchestrationV2ShellStreamItem) =>
  item.kind === "snapshot"
    ? item.snapshot.threads
        .filter((thread) => thread.collaboratorFork === "frozen")
        .map(({ id }) => id)
    : [];

/** Takes frames, each still listing `threadId`, until one shows it read through the team alone. */
const untilViaTeam = (items: Queue.Dequeue<OrchestrationV2ShellStreamItem>, threadId: ThreadId) =>
  Effect.gen(function* () {
    while (true) {
      const item = yield* Queue.take(items);
      assert.deepStrictEqual(visibleThreads(item), [threadId]);
      if (item.kind === "snapshot" && item.snapshot.threads[0]?.collaboratorViaTeamFork) return;
    }
  });

const visibleProjects = (item: OrchestrationV2ShellStreamItem) =>
  item.kind === "snapshot" ? item.snapshot.projects.map(({ id }) => id) : [];

const message = (threadId: ThreadId, type = "message.dispatch", text = "hi", context?: object) =>
  ({ type, threadId, text, context }) as never as OrchestrationV2Command;
const sentText = (command: OrchestrationV2Command) => ("text" in command ? command.text : "");
const sentContext = (command: OrchestrationV2Command) =>
  "context" in command ? command.context : undefined;
const sentAuthor = (command: OrchestrationV2Command) => sentContext(command)?.collaboratorFork;

database("CollaboratorSessionFork", (it) => {
  const replyEdit = (threadId: ThreadId, runId: string) =>
    Effect.flatMap(CollaboratorShares.CollaboratorSharesFork, (service) => {
      const ownerHandlers = service.wrapHandlers("owner", handlers);
      return ownerHandlers["orchestration.dispatchCommand"](
        { ...(message(threadId, "queued-run.edit", "Sure, 4 works.") as object), runId } as never,
        undefined as never,
      );
    });

  it.effect("narrows a collaborator's shell live, from a fresh snapshot on every change", () =>
    withService(
      Effect.gen(function* () {
        const service = yield* CollaboratorShares.CollaboratorSharesFork;
        const wrapped = service.wrapHandlers("colleague:sam", handlers);
        const items = yield* Queue.unbounded<OrchestrationV2ShellStreamItem>();
        shellEvents.queue = yield* Queue.unbounded<OrchestrationV2ShellStreamItem>();
        const fiber = yield* wrapped["orchestration.subscribeShell"](
          {
            afterSequence: 7,
            omitIdleSubagents: true,
            omitOlderSettled: true,
            acceptShellDeltas: true,
          },
          undefined as never,
        ).pipe(
          Stream.runForEach((item) => Queue.offer(items, item)),
          Effect.forkChild,
        );

        assert.deepStrictEqual(visibleThreads(yield* Queue.take(items)), []);
        yield* shareSam(service, shared);
        const afterShare = yield* Queue.take(items);
        assert.deepStrictEqual(visibleThreads(afterShare), [shared]);
        assert.deepStrictEqual(visibleProjects(afterShare), [sharedProject]);
        // The host's pins stay in the host's inbox.
        assert.deepStrictEqual(
          afterShare.kind === "snapshot"
            ? afterShare.snapshot.threads.map(({ pinnedAt, pinOrderKey }) => [
                pinnedAt,
                pinOrderKey,
              ])
            : [],
          [[null, null]],
        );
        // A project metadata refresh carries no threads; it keeps the visible projects, and
        // names no hidden project's root.
        yield* Queue.offer(shellEvents.queue, {
          ...snapshot(),
          snapshot: {
            threads: [],
            archivedThreads: [],
            projects: [
              { id: sharedProject, workspaceRoot: "/shared" },
              { id: otherProject, workspaceRoot: "/other" },
            ],
          },
          resolvedRepositoryIdentityRoots: ["/shared", "/other"],
        } as never);
        const refresh = yield* Queue.take(items);
        assert.deepStrictEqual(visibleProjects(refresh), [sharedProject]);
        assert.deepStrictEqual(
          refresh.kind === "snapshot" ? refresh.resolvedRepositoryIdentityRoots : undefined,
          ["/shared"],
        );
        // Moving the shared thread to a hidden project re-snapshots with that project.
        projectOf[shared] = otherProject;
        yield* Queue.offer(shellEvents.queue, {
          kind: "thread.updated",
          thread: { id: shared, projectId: otherProject },
        } as never);
        assert.deepStrictEqual(visibleProjects(yield* Queue.take(items)), [otherProject]);
        projectOf[shared] = sharedProject;
        // Stopping keeps a frozen copy; a re-share returns the live thread.
        yield* service.unshare({ threadId: shared, subject: "colleague:sam" });
        const afterStop = yield* Queue.take(items);
        assert.deepStrictEqual(frozenThreads(afterStop), [shared]);
        assert.deepStrictEqual(visibleProjects(afterStop), [sharedProject]);
        yield* shareSam(service, shared);
        const afterReshare = yield* Queue.take(items);
        assert.deepStrictEqual(visibleThreads(afterReshare), [shared]);
        assert.deepStrictEqual(frozenThreads(afterReshare), []);
        assert.deepStrictEqual(shellInputs.map(Object.keys), [[], [], [], [], []]);
        yield* Fiber.interrupt(fiber);

        // The host's own sends cannot claim a collaborator wrote them; in a shared thread the
        // agent reads the host's name, and people see the host's own words.
        const owner = service.wrapHandlers("owner", handlers);
        const claimed = message(shared, "message.dispatch", "hi", {
          version: 1,
          records: [],
          collaboratorFork: { name: "Sam", text: "hi" },
        });
        const ownerSent = yield* owner["orchestration.dispatchCommand"](
          claimed,
          undefined as never,
        );
        assert.deepStrictEqual(sentAuthor(ownerSent), { name: HOST, text: "hi", host: true });
        assert.isTrue(sentText(ownerSent).startsWith(`[${HOST}, the owner of this thread,`));
        assert.include(sentText(ownerSent), `${HOST} and Sam read it`);
        const ownerDispatch = (command: OrchestrationV2Command) =>
          owner["orchestration.dispatchCommand"](command, undefined as never);
        // An edit made under an older share list is re-attributed once, not nested.
        const stale = hostAttribution(HOST, ["Sam", "Kim"], "hi").text;
        const edited = yield* ownerDispatch(message(shared, "queued-run.edit", stale));
        assert.strictEqual(sentText(edited), sentText(ownerSent));
        assert.deepStrictEqual(sentAuthor(edited), { name: HOST, text: "hi", host: true });
        // Editing a queued reply keeps the waiting message it answers, even with no share left.
        for (const threadId of [shared, other]) {
          const edited = yield* replyEdit(threadId, "run-reply");
          assert.include(sentText(edited), `in reply to this message Sam wrote to the owner`);
          assert.deepStrictEqual(sentAuthor(edited), {
            name: HOST,
            text: "Sure, 4 works.",
            host: true,
            replyTo: { name: "Sam", text: "pair at 3?" },
          });
        }
        // A forced line never nests, and editing it without the flag judges it again.
        const forced = yield* ownerDispatch(
          message(shared, "message.dispatch", "hi", {
            version: 1,
            records: [],
            forceReplyFork: true,
          }),
        );
        assert.include(sentText(forced), "this message is for you: answer it");
        assert.notInclude(sentText(forced), "When the message is not for you");
        const unforced = yield* ownerDispatch(message(shared, "queued-run.edit", sentText(forced)));
        assert.strictEqual(sentText(unforced), sentText(ownerSent));
        // A native command reaches the provider as typed.
        const compact = yield* ownerDispatch(message(shared, "message.dispatch", "/compact"));
        assert.strictEqual(sentText(compact), "/compact");
        assert.isUndefined(sentAuthor(compact));
        const launched = yield* owner["orchestration.launchThread"](
          {
            initialMessage: { text: "hi", context: sentContext(claimed), attachments: [] },
          } as never,
          undefined as never,
        );
        assert.isUndefined(launched.initialMessage?.context?.collaboratorFork);
      }),
    ),
  );

  it.effect("refuses a queued edit whose reply it cannot read, rather than drop the quote", () =>
    withService(
      Effect.gen(function* () {
        const exit = yield* Effect.exit(replyEdit(shared, "run-unreadable"));
        assert.isTrue(Exit.isFailure(exit));
      }),
    ),
  );

  it.effect("limits a collaborator to shared threads and names them in their messages", () =>
    withService(
      Effect.gen(function* () {
        const service = yield* CollaboratorShares.CollaboratorSharesFork;
        yield* shareSam(service, shared, "send");
        // Picking Sam again mints them a link for another device, under their own grant.
        const result = yield* service.share({
          threadId: shared,
          collaboratorName: "Sam",
          subject: "colleague:sam",
        });
        assert.isFalse(result.knownCollaborator);
        assert.strictEqual(new URL(result.pairingUrl).searchParams.get("thread"), shared);
        // Like ws.ts, assign the wrapped handlers back onto the object they wrap.
        const wrapped = { ...handlers };
        Object.assign(wrapped, service.wrapHandlers("colleague:sam", wrapped));
        const dispatch = wrapped["orchestration.dispatchCommand"];

        const attributed = collaboratorPrompt("Sam", "hi");
        const sent = yield* dispatch(message(shared), undefined as never);
        assert.strictEqual(sentText(sent), attributed);
        assert.deepStrictEqual(sentAuthor(sent), {
          name: "Sam",
          subject: "colleague:sam",
          text: "hi",
        });
        // "Ask the agent" swaps the judging rule for a forced answer, same author and words.
        const forced = yield* dispatch(
          message(shared, "message.dispatch", "hi", {
            version: 1,
            records: [],
            forceReplyFork: true,
          }),
          undefined as never,
        );
        assert.include(sentText(forced), "this message is for you: answer it");
        assert.notInclude(sentText(forced), "When the message is not for you");
        assert.isTrue(sentText(forced).endsWith("]\n\nhi"));
        assert.deepStrictEqual(sentAuthor(forced), {
          name: "Sam",
          subject: "colleague:sam",
          text: "hi",
        });
        // A line from Sam's agent names it, whatever else the claim says.
        const agent = yield* dispatch(
          message(shared, "message.dispatch", "hi", {
            version: 1,
            records: [],
            collaboratorFork: { name: "Ana", text: "not hi", host: true, agent: true },
          }),
          undefined as never,
        );
        assert.deepStrictEqual(sentAuthor(agent), {
          name: "Sam's agent",
          subject: "colleague:sam",
          text: "hi",
          agent: true,
        });
        assert.isTrue(sentText(agent).startsWith("[Sam's agent, a collaborator"));
        const refused = yield* Effect.exit(dispatch(message(other), undefined as never));
        assert.isTrue(Exit.isFailure(refused));
        for (const type of [
          "run.interrupt",
          "runtime-request.respond",
          "thread.model-selection.set",
        ]) {
          assert.strictEqual(
            (yield* dispatch(message(shared, type), undefined as never)).type,
            type,
          );
        }
        // A message may not complete a plan, or name a sender, on a thread not shared to them.
        for (const fields of [
          { sourcePlanRef: { threadId: other, planId: "plan" } },
          { senderThreadId: other },
        ]) {
          const named = { ...(message(shared) as object), ...fields } as never;
          assert.isTrue(Exit.isFailure(yield* Effect.exit(dispatch(named, undefined as never))));
        }
        const ownPlan = {
          ...(message(shared) as object),
          sourcePlanRef: { threadId: shared, planId: "plan" },
        } as never as OrchestrationV2Command;
        assert.strictEqual((yield* dispatch(ownPlan, undefined as never)).type, "message.dispatch");
        for (const type of [
          "thread.archive",
          "thread.settle",
          "thread.snooze",
          "thread.pin",
          "thread.delete",
          "thread.runtime-mode.set",
          "queued-run.start",
          "queued-run.reorder",
          "queued-message.promote-to-steer",
        ]) {
          const hostOnly = yield* Effect.exit(dispatch(message(shared, type), undefined as never));
          assert.isTrue(Exit.isFailure(hostOnly));
        }
        // Their own queued message is theirs to remove or reword, under any label; an edit stays
        // attributed to them.
        const queued = (type: string, runId: string, text = "hi") =>
          ({
            ...(message(shared, type, text) as object),
            runId,
          }) as never as OrchestrationV2Command;
        for (const runId of ["run-sam", "run-sam-machine"]) {
          const cancelled = yield* dispatch(queued("queued-run.cancel", runId), undefined as never);
          assert.strictEqual(cancelled.type, "queued-run.cancel");
        }
        for (const text of ["hi", attributed]) {
          const edited = yield* dispatch(
            queued("queued-run.edit", "run-sam", text),
            undefined as never,
          );
          assert.strictEqual(sentText(edited), attributed);
          assert.deepStrictEqual(sentAuthor(edited), {
            name: "Sam",
            subject: "colleague:sam",
            text: "hi",
          });
        }
        // An edit of their agent's line stays the agent's.
        const agentEdit = yield* dispatch(
          queued("queued-run.edit", "run-sam-agent"),
          undefined as never,
        );
        assert.strictEqual(sentAuthor(agentEdit)?.name, "Sam's agent");
        // A namesake's line is not theirs, and a line with no stored author stays the host's.
        for (const runId of [
          "run-host",
          "run-pat",
          "run-sam-namesake",
          "run-sam-legacy",
          "run-missing",
        ]) {
          for (const type of ["queued-run.cancel", "queued-run.edit"]) {
            const notTheirs = yield* Effect.exit(dispatch(queued(type, runId), undefined as never));
            assert.isTrue(Exit.isFailure(notTheirs));
          }
        }
        const live = yield* Queue.unbounded<OrchestrationV2ThreadStreamItem>();
        const open = yield* wrapped["orchestration.subscribeThread"](
          { threadId: shared } as never,
          undefined as never,
        ).pipe(
          Stream.runForEach((item) => Queue.offer(live, item)),
          Effect.forkChild,
        );
        yield* Queue.take(live);
        yield* shareSam(service, shared, "approve");
        // Stopping freezes the thread: its stream reports the cached copy current, sends are
        // refused, its command output ends, and a re-share resumes after sequence 4.
        assert.strictEqual(
          yield* outputAfterRevoke(
            wrapped["orchestration.subscribeCommandOutput"],
            shared,
            service.unshare({ threadId: shared, subject: "colleague:sam" }),
          ),
          0,
        );
        assert.deepStrictEqual(yield* Queue.take(live), { kind: "synchronized" });
        assert.isTrue(
          Exit.isFailure(yield* Effect.exit(dispatch(message(shared), undefined as never))),
        );
        const stopped = yield* sharesNow(service, shared);
        assert.deepStrictEqual(stopped.sharedWith, []);
        assert.deepStrictEqual(stopped.collaborators, [{ subject: "colleague:sam", name: "Sam" }]);
        // A re-share after stopping starts fresh, at Can send.
        yield* shareSam(service, shared);
        assert.deepStrictEqual((yield* sharesNow(service, shared)).sharedWith, [
          { subject: "colleague:sam", name: "Sam", access: "send" },
        ]);
        // Sam sees who reads the thread, but not everyone the host shares with.
        const samView = yield* sharesNow(service, shared, "colleague:sam");
        assert.lengthOf(samView.sharedWith, 1);
        assert.deepStrictEqual(samView.collaborators, []);
        yield* Queue.take(live);
        assert.deepStrictEqual(threadInputs, [undefined, 4]);
        yield* Fiber.interrupt(open);

        pairedSubjects.add("colleague:sam");
        const again = yield* service.share({
          threadId: shared,
          collaboratorName: "Sam",
          subject: "colleague:sam",
        });
        assert.isTrue(again.knownCollaborator);
        // A link reissued after stopping waits for approval, whatever access it had.
        yield* service.unshare({ threadId: shared, subject: "colleague:sam" });
        yield* service.share({
          threadId: shared,
          collaboratorName: "Sam",
          subject: "colleague:sam",
        });
        assert.deepStrictEqual((yield* sharesNow(service, shared)).sharedWith, [
          { subject: "colleague:sam", name: "Sam", access: "approve" },
        ]);
      }),
    ),
  );

  it.effect("holds an approve collaborator's messages until the host sends them", () =>
    withService(
      Effect.gen(function* () {
        const service = yield* CollaboratorShares.CollaboratorSharesFork;
        // The database is shared across tests, where Sam was given send access.
        yield* shareSam(service, shared, "approve");
        yield* service.shareWith({ threadId: shared, subject: "colleague:ana", name: "Ana" });
        hostDispatches.length = 0;
        const wrapped = { ...handlers };
        Object.assign(wrapped, service.wrapHandlers("colleague:sam", wrapped));
        const sam = service.messageHandlers("colleague:sam");
        const host = service.messageHandlers(null);
        const waiting = (handlers: typeof host) =>
          handlers["collaborator.subscribeMessagesFork"]().pipe(
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          );

        // The agent gets nothing until the host sends.
        const direct = yield* Effect.exit(
          wrapped["orchestration.dispatchCommand"](message(shared), undefined as never),
        );
        assert.isTrue(Exit.isFailure(direct));
        yield* sam["collaborator.submitMessageFork"]({ threadId: shared, text: "first" });
        // Cited messages run long; one waits as long as the host could send it.
        const long = "x".repeat(10_000);
        yield* sam["collaborator.submitMessageFork"](
          yield* decodeSubmitMessage({ threadId: shared, text: long }),
        );
        assert.deepStrictEqual(
          (yield* waiting(host)).map(({ name, text }) => ({ name, text })),
          [
            { name: "Sam", text: "first" },
            { name: "Sam", text: long },
          ],
        );
        assert.deepStrictEqual(yield* waiting(service.messageHandlers("colleague:ana")), []);
        const [first, second] = yield* waiting(sam);

        // Sam may withdraw but never send; the host sends with Sam's name attached.
        assert.isTrue(
          Exit.isFailure(
            yield* Effect.exit(
              sam["collaborator.resolveMessageFork"]({
                threadId: shared,
                messageId: first!.id,
                decision: "send",
              }),
            ),
          ),
        );
        yield* sam["collaborator.resolveMessageFork"]({
          threadId: shared,
          messageId: second!.id,
          decision: "dismiss",
        });
        // Two tabs sending at once dispatch it once.
        const send = host["collaborator.resolveMessageFork"]({
          threadId: shared,
          messageId: first!.id,
          decision: "send",
        });
        yield* Effect.all([Effect.exit(send), Effect.exit(send)], { concurrency: "unbounded" });
        assert.deepStrictEqual(yield* waiting(host), []);
        assert.deepStrictEqual(
          hostDispatches.map((command) => [sentText(command), sentAuthor(command)]),
          [
            [
              collaboratorPrompt("Sam", "first"),
              { name: "Sam", subject: "colleague:sam", text: "first", sentByHost: true },
            ],
          ],
        );
        // "Ask the agent" waits with the message; the host's send forces the answer.
        yield* sam["collaborator.submitMessageFork"]({
          threadId: shared,
          text: "thanks",
          forceReplyFork: true,
        });
        const [ask] = yield* waiting(host);
        assert.isTrue(ask!.forceReplyFork);
        yield* host["collaborator.resolveMessageFork"]({
          threadId: shared,
          messageId: ask!.id,
          decision: "send",
        });
        const forced = hostDispatches.at(-1)!;
        assert.strictEqual(
          sentText(forced),
          collaboratorAttribution({ name: "Sam", subject: "colleague:sam" }, "thanks", true).text,
        );
        assert.isTrue(sentContext(forced)?.forceReplyFork);

        // A dismissal stays with Sam, past a restart, until Sam clears it, and holds no slot.
        yield* sam["collaborator.submitMessageFork"]({ threadId: shared, text: "maybe" });
        const resolve = (handlers: typeof host, messageId: string, decision: "send" | "dismiss") =>
          handlers["collaborator.resolveMessageFork"]({ threadId: shared, messageId, decision });
        const [maybe] = yield* waiting(sam);
        yield* resolve(host, maybe!.id, "dismiss");
        assert.deepStrictEqual(yield* waiting(host), []);
        assert.isTrue(Exit.isFailure(yield* Effect.exit(resolve(host, maybe!.id, "send"))));
        const restarted = yield* Effect.provide(
          Effect.flatMap(CollaboratorShares.CollaboratorSharesFork, (restarted) =>
            waiting(restarted.messageHandlers("colleague:sam")),
          ),
          CollaboratorShares.layer.pipe(Layer.provide(tunnelClient())),
        );
        assert.deepStrictEqual(
          restarted.map(({ text, outcome }) => ({ text, outcome })),
          [{ text: "maybe", outcome: "dismissed" }],
        );
        // A flush from Sam's queue that repeats after a lost reply waits once, and once sent
        // never waits again.
        const flushed = { threadId: shared, text: "queued offline", id: "outbox-1" };
        yield* sam["collaborator.submitMessageFork"](flushed);
        yield* sam["collaborator.submitMessageFork"](flushed);
        assert.deepStrictEqual(
          (yield* waiting(host)).map(({ id, text }) => ({ id, text })),
          [{ id: "outbox-1", text: "queued offline" }],
        );
        yield* resolve(host, "outbox-1", "send");
        yield* sam["collaborator.submitMessageFork"](flushed);
        assert.deepStrictEqual(yield* waiting(host), []);
        // A refused send never reached the thread and can never run under its id, so its retry
        // fails rather than waiting or counting as sent.
        rejectedReceipts.add("collaborator-message:outbox-2");
        const retry = sam["collaborator.submitMessageFork"]({ ...flushed, id: "outbox-2" });
        assert.isTrue(Exit.isFailure(yield* Effect.exit(retry)));
        assert.deepStrictEqual(yield* waiting(host), []);
        for (const text of ["a", "b", "c"]) {
          yield* sam["collaborator.submitMessageFork"]({ threadId: shared, text });
        }
        for (const { id } of yield* waiting(sam)) yield* resolve(sam, id, "dismiss");
        assert.deepStrictEqual(yield* waiting(sam), []);
        assert.strictEqual(hostDispatches.length, 3);
        // A reply goes into the thread as the host's line to Sam, which the agent may stay quiet on.
        yield* sam["collaborator.submitMessageFork"]({ threadId: shared, text: "pair at 3?" });
        const [request] = yield* waiting(sam);
        const reply = (handlers: typeof host) =>
          handlers["collaborator.resolveMessageFork"]({
            threadId: shared,
            messageId: request!.id,
            decision: "reply",
            text: "Sure, 3 works.",
          });
        assert.isTrue(Exit.isFailure(yield* Effect.exit(reply(sam))));
        yield* reply(host);
        assert.deepStrictEqual(yield* waiting(sam), []);
        const replied = hostDispatches.at(-1)!;
        assert.include(sentText(replied), `${HOST}, the owner of this thread, wrote the message`);
        assert.include(
          sentText(replied),
          `in reply to this message Sam wrote to the owner, which you were not sent: "pair at 3?"`,
        );
        assert.deepStrictEqual(sentAuthor(replied), {
          name: HOST,
          text: "Sure, 3 works.",
          host: true,
          replyTo: { name: "Sam", text: "pair at 3?" },
        });

        // Sam asks for Can send once, however often; a declined ask stays with Sam to clear.
        const askAccess = sam["collaborator.submitMessageFork"]({
          threadId: shared,
          asksAccessFork: "send",
        });
        yield* askAccess;
        yield* askAccess;
        const [declined] = yield* waiting(host);
        assert.deepStrictEqual([declined?.asksAccessFork, declined?.text], ["send", ""]);
        assert.strictEqual((yield* waiting(host)).length, 1);
        yield* resolve(host, declined!.id, "dismiss");
        // An ask takes no reply; the host's send grants it, and Sam sees it granted.
        yield* askAccess;
        const asked = (yield* waiting(host))[0]!;
        const replyToAsk = host["collaborator.resolveMessageFork"]({
          threadId: shared,
          messageId: asked.id,
          decision: "reply",
          text: "no",
        });
        assert.strictEqual((yield* Effect.flip(replyToAsk))._tag, "CollaboratorAskReplyErrorFork");
        const sent = hostDispatches.length;
        yield* resolve(host, asked.id, "send");
        assert.strictEqual(hostDispatches.length, sent);
        assert.strictEqual(
          (yield* sharesNow(service, shared)).sharedWith.find(
            ({ subject }) => subject === "colleague:sam",
          )?.access,
          "send",
        );
        assert.deepStrictEqual(
          (yield* waiting(sam)).map(({ asksAccessFork, outcome }) => [asksAccessFork, outcome]),
          [
            ["send", "dismissed"],
            ["send", "granted"],
          ],
        );
        assert.deepStrictEqual(yield* waiting(host), []);
        for (const { id } of yield* waiting(sam)) yield* resolve(sam, id, "dismiss");

        // Send access lets Sam's messages through directly, and refuses the approval path.
        yield* wrapped["orchestration.dispatchCommand"](message(shared), undefined as never);
        assert.isTrue(
          Exit.isFailure(
            yield* Effect.exit(
              sam["collaborator.submitMessageFork"]({ threadId: shared, text: "queued" }),
            ),
          ),
        );

        // An unshare whose purge fails leaves the share live; a retry purges and freezes.
        yield* service.setAccess({ subject: "colleague:sam", threadId: shared, access: "approve" });
        // Sam's agent's message, from Sam's queue, waits under its own name.
        yield* sam["collaborator.submitMessageFork"]({
          threadId: shared,
          text: "late",
          agentFork: true,
        });
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          CREATE TRIGGER refuse_purge BEFORE DELETE ON fork_collaborator_messages
          BEGIN SELECT RAISE(ABORT, 'refused'); END
        `;
        const unshare = service.unshare({ threadId: shared, subject: "colleague:sam" });
        assert.isTrue(Exit.isFailure(yield* Effect.exit(unshare)));
        assert.isTrue(service.isShared("colleague:sam", shared));
        assert.deepStrictEqual(
          (yield* waiting(sam)).map(({ name, text }) => [name, text]),
          [["Sam's agent", "late"]],
        );
        yield* sql`DROP TRIGGER refuse_purge`;
        yield* unshare;
        assert.isFalse(service.isShared("colleague:sam", shared));
        assert.deepStrictEqual(yield* waiting(host), []);
      }),
    ),
  );

  it.effect("a colleague's files wait with their request and leave with it", () =>
    withService(
      Effect.gen(function* () {
        const service = yield* CollaboratorShares.CollaboratorSharesFork;
        yield* shareSam(service, shared, "approve");
        hostDispatches.length = 0;
        const fs = yield* FileSystem.FileSystem;
        const { attachmentsDir } = yield* ServerConfig.ServerConfig;
        const sam = service.messageHandlers("colleague:sam");
        const host = service.messageHandlers(null);
        const path = (attachment: ChatAttachment) =>
          resolveAttachmentPath({ attachmentsDir, attachment })!;
        const upload = Effect.fnUntraced(function* (name: string) {
          const attachment = {
            type: "image",
            id: ChatAttachmentId.make(createPendingAttachmentId(".png")),
            name,
            mimeType: "image/png",
            sizeBytes: 3,
          } satisfies ChatAttachment;
          yield* fs.writeFile(path(attachment), new Uint8Array([1, 2, 3]));
          return attachment;
        });
        const onDisk = (attachments: ReadonlyArray<ChatAttachment> = []) =>
          Effect.forEach(attachments, (attachment) => fs.exists(path(attachment)));
        const waiting = host["collaborator.subscribeMessagesFork"]().pipe(
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );
        const ask = Effect.fnUntraced(function* (text: string) {
          yield* sam["collaborator.submitMessageFork"]({
            threadId: shared,
            text,
            attachments: [yield* upload(`${text}.png`)],
          });
          return (yield* waiting).find((message) => message.text === text)!;
        });
        const resolve = (messageId: string, decision: "send" | "dismiss") =>
          host["collaborator.resolveMessageFork"]({ threadId: shared, messageId, decision });
        const sql = yield* SqlClient.SqlClient;
        const refuseDelete = sql`
          CREATE TRIGGER refuse_delete BEFORE DELETE ON fork_collaborator_messages
          BEGIN SELECT RAISE(ABORT, 'refused'); END
        `;
        // The send lands, then its row's delete fails, so the request still waits.
        const landedSend = Effect.fnUntraced(function* (text: string) {
          const request = yield* ask(text);
          yield* refuseDelete;
          assert.isTrue(Exit.isFailure(yield* Effect.exit(resolve(request.id, "send"))));
          yield* sql`DROP TRIGGER refuse_delete`;
          return request;
        });

        // The host sees the file while it waits; Send hands it to the agent.
        const sent = yield* ask("look");
        assert.deepStrictEqual(yield* onDisk(sent.attachments), [true]);
        yield* resolve(sent.id, "send");
        const dispatched = hostDispatches.at(-1)!;
        assert.deepStrictEqual(
          "attachments" in dispatched && dispatched.attachments,
          sent.attachments,
        );
        assert.deepStrictEqual(yield* onDisk(sent.attachments), [true]);
        // Only fresh uploads ride a request; a stored file belongs to its thread.
        const stolen = sam["collaborator.submitMessageFork"]({
          threadId: shared,
          text: "again",
          attachments: sent.attachments!,
        });
        assert.isTrue(Exit.isFailure(yield* Effect.exit(stolen)));
        // Dismiss, withdraw and reply each delete the request's files.
        const dismissed = yield* ask("nope");
        // A dismissal whose receipt read fails writes nothing, so a retry still finds the files.
        failReceipts.on = true;
        const unread = yield* Effect.exit(resolve(dismissed.id, "dismiss"));
        failReceipts.on = false;
        assert.isTrue(Exit.isFailure(unread));
        assert.deepStrictEqual(yield* onDisk(dismissed.attachments), [true]);
        yield* resolve(dismissed.id, "dismiss");
        assert.isUndefined((yield* waiting).find(({ id }) => id === dismissed.id)?.attachments);
        assert.deepStrictEqual(yield* onDisk(dismissed.attachments), [false]);
        // A withdrawal whose reload fails still removes its files.
        const withdrawn = yield* ask("oops");
        const failReload = Effect.provideService(Statement.CurrentTransformer, (statement, sql) =>
          Effect.succeed(
            statement.compile()[0].includes("ORDER BY submitted_at")
              ? sql`SELECT * FROM no_such_table`
              : statement,
          ),
        );
        const unloaded = sam["collaborator.resolveMessageFork"]({
          threadId: shared,
          messageId: withdrawn.id,
          decision: "dismiss",
        }).pipe(failReload, Effect.exit);
        assert.isTrue(Exit.isFailure(yield* unloaded));
        assert.deepStrictEqual(yield* onDisk(withdrawn.attachments), [false]);
        // Nor can the host send it on, its files gone.
        assert.isTrue(Exit.isFailure(yield* Effect.exit(resolve(withdrawn.id, "send"))));
        const answered = yield* ask("which?");
        const mine = yield* upload("answer.png");
        yield* host["collaborator.resolveMessageFork"]({
          threadId: shared,
          messageId: answered.id,
          decision: "reply",
          text: "This one.",
          attachments: [mine],
        });
        // The host's reply files are claimed for the thread, so they outlive a reload.
        const replied = hostDispatches.at(-1)!;
        const replyFiles = "attachments" in replied ? replied.attachments : undefined;
        assert.notDeepEqual(replyFiles, [mine]);
        assert.deepStrictEqual(yield* onDisk(replyFiles), [true]);
        assert.deepStrictEqual(yield* onDisk(answered.attachments), [false]);
        // A reply sent before its row's delete failed claims no files when retried.
        const retried = yield* ask("still?");
        yield* refuseDelete;
        const replyWith = (attachment: ChatAttachment) =>
          host["collaborator.resolveMessageFork"]({
            threadId: shared,
            messageId: retried.id,
            decision: "reply",
            text: "Yes.",
            attachments: [attachment],
          });
        assert.isTrue(Exit.isFailure(yield* Effect.exit(replyWith(yield* upload("first.png")))));
        yield* sql`DROP TRIGGER refuse_delete`;
        const sentCount = hostDispatches.length;
        const late = yield* upload("late.png");
        yield* replyWith(late);
        assert.strictEqual(hostDispatches.length, sentCount);
        // The request's file left with the reply; the late upload stays unclaimed.
        assert.deepStrictEqual(yield* onDisk([late, ...retried.attachments!]), [true, false]);

        // A landed send's files are its turn's: no later outcome deletes them.
        const dismissedAfterSend = yield* landedSend("keep");
        yield* resolve(dismissedAfterSend.id, "dismiss");
        const repliedAfterSend = yield* landedSend("keep too");
        yield* host["collaborator.resolveMessageFork"]({
          threadId: shared,
          messageId: repliedAfterSend.id,
          decision: "reply",
          text: "Done.",
        });
        const unsharedAfterSend = yield* landedSend("keep three");
        const unsharedWaiting = yield* ask("gone at unshare");
        assert.deepStrictEqual(
          yield* onDisk([...dismissedAfterSend.attachments!, ...repliedAfterSend.attachments!]),
          [true, true],
        );
        // With send access, a direct send may carry only fresh uploads too.
        yield* service.setAccess({ subject: "colleague:sam", threadId: shared, access: "send" });
        const wrapped = { ...handlers };
        Object.assign(wrapped, service.wrapHandlers("colleague:sam", wrapped));
        const direct = (attachments: ReadonlyArray<ChatAttachment>) =>
          wrapped["orchestration.dispatchCommand"](
            { ...(message(shared) as object), attachments } as never,
            undefined as never,
          ).pipe(Effect.exit, Effect.map(Exit.isSuccess));
        assert.isTrue(yield* direct([yield* upload("direct.png")]));
        assert.isFalse(yield* direct(sent.attachments!));
        // Stop sharing deletes a waiting request's files, and keeps a landed send's.
        yield* service.unshare({ threadId: shared, subject: "colleague:sam" });
        assert.deepStrictEqual(
          yield* onDisk([...unsharedAfterSend.attachments!, ...unsharedWaiting.attachments!]),
          [true, false],
        );
      }),
    ),
  );

  // Every path the guard resolves, so a refusal can show it never touched the file.
  const resolved: Array<string> = [];
  it.effect("refuses a collaborator's RPCs outside its closed set and unshared threads", () =>
    withService(
      Effect.gen(function* () {
        const service = yield* CollaboratorShares.CollaboratorSharesFork;
        yield* shareSam(service, shared);
        const check = (subject: string, method: string, payload: unknown = {}) =>
          Effect.service(RpcScopeAuthorization).pipe(
            service.guardRpc(subject),
            Effect.provideService(RpcScopeAuthorization, (effect) => effect),
            Effect.flatMap((authorize) =>
              Effect.exit(
                authorize(Effect.void as never, { rpc: { _tag: method }, payload } as never),
              ),
            ),
            Effect.map(Exit.isSuccess),
            Effect.scoped,
          );
        const allowed = (method: string, payload: unknown = {}) =>
          check("colleague:sam", method, payload);
        assert.isTrue(yield* check("owner", WS_METHODS.terminalOpen));
        const turnDiff = ORCHESTRATION_V2_WS_METHODS.getTurnDiff;
        assert.isTrue(yield* allowed(WS_METHODS.serverGetConfig));
        // Accepting an invite saves the host; the colleague RPCs that manage others stay out.
        assert.isTrue(yield* allowed(WS_METHODS.colleagueSaveFork));
        assert.isFalse(yield* allowed(WS_METHODS.colleagueInviteFork));
        assert.isTrue(yield* allowed(turnDiff, { threadId: shared }));
        assert.isFalse(yield* allowed(turnDiff, { threadId: other }));
        const people = WS_METHODS.collaboratorThreadSharesFork;
        assert.isTrue(yield* allowed(people, { threadId: shared }));
        assert.isFalse(yield* allowed(people, { threadId: other }));
        const typing = WS_METHODS.collaboratorSetTypingFork;
        assert.isTrue(yield* allowed(typing, { threadId: shared, typing: true }));
        assert.isFalse(yield* allowed(typing, { threadId: other, typing: true }));
        assert.isFalse(yield* allowed(WS_METHODS.terminalOpen));
        // Uploads name no thread: anyone with a share may upload, and nobody else.
        assert.isTrue(yield* allowed(WS_METHODS.attachmentsCreateUploadUrl));
        assert.isFalse(yield* check("colleague:nobody", WS_METHODS.attachmentsCreateUploadUrl));
        assert.isFalse(yield* allowed(WS_METHODS.projectsMutate));
        const asset = (resource: object) => allowed(WS_METHODS.assetsCreateUrl, { resource });
        assert.isTrue(yield* asset({ _tag: "attachment", attachmentId: "a" }));
        assert.isTrue(
          yield* asset({ _tag: "tool-output-image", threadId: shared, itemId: "i", index: 0 }),
        );
        assert.isFalse(
          yield* asset({ _tag: "tool-output-image", threadId: other, itemId: "i", index: 0 }),
        );
        assert.isFalse(
          yield* asset({ _tag: "workspace-file", threadId: shared, path: "/etc/passwd" }),
        );
        // A file the agent linked to the thread opens; no other host file does.
        assert.isTrue(
          yield* asset({ _tag: "media-file", threadId: shared, path: "/host/notes.md" }),
        );
        assert.isFalse(
          yield* asset({ _tag: "media-file", threadId: other, path: "/host/secret.md" }),
        );
        assert.isFalse(
          yield* asset({ _tag: "media-file", threadId: shared, path: "/host/secret.md" }),
        );
        // An image or video an agent reply shows opens; another thread's, or one named through `..`, does not.
        const media = (threadId: ThreadId, path: string) =>
          asset({ _tag: "media-file", threadId, path });
        const fs = yield* FileSystem.FileSystem;
        const target = `${SHOWN_LINK}#.txt`;
        yield* Effect.acquireRelease(
          fs
            .makeDirectory(SHARED_ROOT)
            .pipe(
              Effect.andThen(
                Effect.forEach([SHOWN_LINK, OTHER_SHOT, ROOTED_SHOT, ...RELATIVE_SHOTS], (file) =>
                  fs.writeFile(file, PNG),
                ),
              ),
            ),
          () =>
            Effect.forEach([SHOWN_LINK, target, OTHER_SHOT, SHARED_ROOT], (file) =>
              Effect.ignore(fs.remove(file, { recursive: true })),
            ),
        );
        assert.isTrue(yield* media(shared, SHOWN_LINK));
        for (const shot of RELATIVE_SHOTS) assert.isTrue(yield* media(shared, shot));
        assert.isFalse(yield* media(shared, OTHER_SHOT));
        assert.isFalse(yield* media(other, OTHER_SHOT));
        // On POSIX, `//` names a network path that normalizing would erase.
        assert.isFalse(yield* media(shared, `/${SHOWN_LINK}`));
        // A reply source with a fragment never counts, though the path ends with it.
        assert.isFalse(yield* media(shared, ROOTED_SHOT));
        // A Windows host resolves no media: a link there can reach a network share.
        assert.isFalse(
          yield* media(shared, SHOWN_LINK).pipe(
            Effect.provideService(HostProcess.Platform, "win32"),
          ),
        );
        assert.deepStrictEqual(resolved, [SHOWN_LINK, ...RELATIVE_SHOTS]);
        // An image's bytes must match its type, as on the guest route.
        yield* fs.writeFileString(RELATIVE_SHOTS[0]!, "<html>");
        assert.isFalse(yield* media(shared, RELATIVE_SHOTS[0]!));
        // A named pipe under an image's name is refused, not read until a writer comes.
        yield* fs.remove(RELATIVE_SHOTS[0]!);
        yield* Effect.promise(
          () =>
            new Promise<void>((resolve, reject) =>
              NodeChildProcess.execFile("mkfifo", [RELATIVE_SHOTS[0]!], (error) =>
                error ? reject(error) : resolve(),
              ),
            ),
        );
        assert.isFalse(yield* media(shared, RELATIVE_SHOTS[0]!));
        // A shown image that links to another kind of file stays shut, though a URL reads as `.png`.
        yield* fs.remove(SHOWN_LINK);
        yield* fs
          .writeFileString(target, "secret")
          .pipe(Effect.andThen(fs.symlink(target, SHOWN_LINK)));
        assert.isFalse(yield* media(shared, SHOWN_LINK));
        const read = (cwd: string, relativePath: string) =>
          allowed(WS_METHODS.projectsReadFile, { cwd, relativePath });
        assert.isTrue(yield* read("/host", "notes.md"));
        assert.isTrue(yield* read("/repo", "/host/notes.md"));
        assert.isFalse(yield* read("/host", "secret.md"));
        assert.isFalse(yield* read("/host/link", "../notes.md"));

        const httpRead = (subject: string, threadId: ThreadId) =>
          CollaboratorShares.requireCollaboratorHttpThreadFork(threadId).pipe(
            Effect.provideService(EnvironmentAuthenticatedPrincipal, { subject } as never),
            Effect.exit,
            Effect.map(Exit.isSuccess),
          );
        assert.isTrue(yield* httpRead("colleague:sam", shared));
        assert.isFalse(yield* httpRead("colleague:sam", other));
        assert.isTrue(yield* httpRead("owner", other));
      }),
    ).pipe(
      Effect.updateService(FileSystem.FileSystem, (fs) => ({
        ...fs,
        realPath: (path) =>
          Effect.andThen(
            Effect.sync(() => resolved.push(path)),
            fs.realPath(path),
          ),
      })),
    ),
  );

  it.effect("a collaborator's config holds only what their client uses; the host's is whole", () =>
    withService(
      Effect.gen(function* () {
        const service = yield* CollaboratorShares.CollaboratorSharesFork;
        const inputs: Array<object> = [];
        const event = (type: string, payload: unknown) => ({ version: 1, type, payload });
        const later = "2026-02-02T00:00:00.000Z";
        const added = agent("claude_new", "claudeAgent", { continuation: { groupKey: "new" } });
        // Each host event, and what of it reaches the collaborator.
        const events = [
          { version: 1, type: "snapshot", config: hostConfig },
          event("providerStatuses", {
            providers: hostConfig.providers.map((provider) => ({
              ...provider,
              checkedAt: later,
              message: `${HOST_ONLY} again`,
            })),
          }),
          event("providerStatuses", { providers: [...hostConfig.providers, added] }),
          event("settingsUpdated", { settings: { ...hostSettings, newLater: HOST_ONLY } }),
          event("settingsUpdated", { settings: { ...hostSettings, displayNameFork: "Rob" } }),
          event("settingsPatched", { set: { mcpServers: HOST_ONLY } }),
          event("keybindingsUpdated", { keybindings: [], issues: hostConfig.issues }),
          event("providerStatusDeltas", { providers: hostConfig.providers }),
          event("environmentThemesUpdated", { themes: [HOST_ONLY] }),
          event("usageLimitSourcesUpdated", { sources: [HOST_ONLY] }),
          event("hostPressureUpdated", { later: HOST_ONLY }),
          event("discoveryUpdated", { directEndpoints: hostConfig.directEndpoints }),
          event("checkStampsUpdated", { providers: [] }),
          event("laterUpdated", HOST_ONLY),
        ];
        const lifecycle = [
          {
            version: 1,
            sequence: 1,
            type: "welcome",
            payload: {
              environment: hostEnvironment,
              cwd: HOST_ONLY,
              projectName: HOST_ONLY,
              bootstrapStatus: "complete",
              bootstrapThreadId: HOST_ONLY,
            },
          },
          {
            version: 1,
            sequence: 2,
            type: "ready",
            payload: { at: later, environment: hostEnvironment, updateOutcome: HOST_ONLY },
          },
          {
            version: 1,
            sequence: 3,
            type: "legacyThreadMigration",
            payload: { status: "running", totalThreadCount: 9 },
          },
        ];
        let failing: Effect.Effect<never, ServerSettingsError> | undefined;
        const failure = new ServerSettingsError({
          settingsPath: HOST_ONLY,
          operation: "read-file",
          cause: HOST_ONLY,
        });
        const hostHandlers = {
          ...handlers,
          [WS_METHODS.serverGetConfig]: () =>
            Effect.suspend(() => failing ?? Effect.succeed(hostConfig)),
          [WS_METHODS.subscribeServerConfig]: (input: object) => {
            inputs.push(input);
            return failing ? Stream.fromEffect(failing) : Stream.fromIterable(events);
          },
          [WS_METHODS.subscribeServerLifecycle]: () => Stream.fromIterable(lifecycle),
        };
        const rpcKey = (tag: string) => WsRpcGroup.requests.get(tag)!.key;
        // The handlers the server registers for a session, through the real wiring.
        const sessionHandlers = (subject: string) => {
          const registered = new Map<string, unknown>(
            [
              ...Object.entries(hostHandlers),
              ...Object.keys({
                ...service.messageHandlers(null),
                ...service.typingHandlers(null),
              }).map((tag) => [tag, () => Effect.void] as const),
            ].map(([tag, handler]) => [rpcKey(tag), { handler }]),
          );
          const connection = {
            session: { subject },
            middleware: Layer.succeed(RpcScopeAuthorization, (effect) => effect),
          };
          return Layer.succeedContext(Context.makeUnsafe<never>(registered)).pipe(
            guardWsRpcHandlersFork(service, connection as never),
            Layer.build,
            Effect.map((context) => (tag: string) => {
              const entry = context.mapUnsafe.get(rpcKey(tag)) as { readonly handler: unknown };
              return entry.handler as (input: object) => never;
            }),
          );
        };

        const owner = yield* sessionHandlers("owner");
        for (const tag of [
          WS_METHODS.serverGetConfig,
          WS_METHODS.subscribeServerConfig,
          WS_METHODS.subscribeServerLifecycle,
        ] as const) {
          assert.strictEqual(owner(tag), hostHandlers[tag] as never);
        }

        const sam = yield* sessionHandlers("colleague:sam");
        const stream = <A>(tag: string, input: object = {}) =>
          Stream.runCollect(sam(tag)(input) as Stream.Stream<A, ServerSettingsError>);
        const getConfig = sam(WS_METHODS.serverGetConfig)({}) as Effect.Effect<
          ServerConfigContract,
          ServerSettingsError
        >;
        // Over the wire and back, as a stock client decodes it.
        const wire = <T, E>(schema: Schema.Codec<T, E>, value: T) => {
          assert.notInclude(JSON.stringify(value), HOST_ONLY);
          const codec = Schema.toCodecJson(schema);
          return Schema.decodeSync(codec)(Schema.encodeSync(codec)(value));
        };

        const config = wire(ServerConfigContract, yield* getConfig);
        assert.hasAllKeys(config, [
          "environment",
          "auth",
          "providers",
          "settings",
          "threadFind",
          "serverTime",
          "cwd",
          "keybindingsConfigPath",
          "keybindings",
          "issues",
          "availableEditors",
          "observability",
        ]);
        assert.deepStrictEqual(config.environment.capabilities, {
          repositoryIdentity: true,
          collaboratorsFork: true,
        });
        assert.isFalse(config.observability.relayTracingAllowed);
        assert.deepStrictEqual(config.keybindings, DEFAULT_RESOLVED_KEYBINDINGS);
        // The picker still tells the providers, their models, and which share history apart.
        const [work, acp] = config.providers;
        assert.deepStrictEqual(work?.models, [model as never]);
        assert.strictEqual(work?.displayName, "Agent claude_work");
        assert.deepStrictEqual(work?.auth, { status: "authenticated" });
        assert.strictEqual(work?.continuation?.groupKey, "claude_work");
        assert.strictEqual(acp?.continuation?.groupKey, "claude_work");
        assert.deepStrictEqual(work?.subProviders, [
          { name: "zen" },
          { name: "off", unavailableReason: "Unavailable" },
        ]);
        assert.strictEqual(work?.skills[0]?.path, "skill://review");
        assert.deepStrictEqual(config.settings, {
          ...DEFAULT_SERVER_SETTINGS,
          favorites: hostSettings.favorites,
          displayNameFork: "Robin",
          promptSuggestionsEnabled: false,
          providerInstances: {
            pi: { driver: "pi", enabled: true },
            // Pickers list custom models from here alone.
            claude_work: {
              driver: "claudeAgent",
              enabled: true,
              config: {
                customModels: [
                  { slug: "opus-mine", name: "opus-mine" },
                  { slug: "haiku-mine", name: "Mine" },
                ],
              },
            },
            acp_agent: { driver: "acpRegistry", enabled: true, config: { agentId: "goose" } },
            claude_off: { driver: "claudeAgent", enabled: true },
          },
        } as never);

        const received = (yield* stream<ServerConfigStreamEvent>(WS_METHODS.subscribeServerConfig, {
          knownConfigDigest: HOST_ONLY,
          sparseSettings: true,
          keybindingsOverridesOnly: true,
          modelCapabilityProfiles: true,
          providerStatusDeltas: true,
          checkStampDeltas: true,
          environmentThemes: true,
          usageLimitSources: true,
          usageLimitsCommand: true,
          hostPressure: true,
          providerCatalogsOnDemand: true,
          later: true,
        })).map((item) => wire(ServerConfigStreamEvent, item));
        // No digest reaches the host's handler, so none is ever confirmed against hidden values.
        assert.deepStrictEqual(inputs, [
          {
            providerCatalogsOnDemand: true,
            workspaceSnapshotsOnDemand: true,
            omitKeybindings: true,
            discoveryDeltas: true,
          },
        ]);
        assert.deepStrictEqual(
          received.map(({ type }) => type),
          ["snapshot", "providerStatuses", "settingsUpdated"],
        );
        const [first, second, third] = received;
        assert.deepStrictEqual(first?.type === "snapshot" && first.config, config);
        assert.strictEqual(
          second?.type === "providerStatuses" && second.payload.providers.length,
          4,
        );
        assert.strictEqual(
          third?.type === "settingsUpdated" && third.payload.settings.displayNameFork,
          "Rob",
        );

        assert.deepStrictEqual(
          (yield* stream<ServerLifecycleStreamEvent>(WS_METHODS.subscribeServerLifecycle)).map(
            (item) => {
              const { type, payload } = wire(ServerLifecycleStreamEvent, item);
              return [type, Object.keys(payload).sort()];
            },
          ),
          [
            ["welcome", ["bootstrapStatus", "cwd", "environment", "projectName"]],
            ["ready", ["at", "environment"]],
          ],
        );

        for (const problem of [Effect.fail(failure), Effect.die(new Error(HOST_ONLY))]) {
          failing = problem;
          wire(ServerSettingsError, yield* Effect.flip(getConfig));
          wire(ServerSettingsError, yield* Effect.flip(stream(WS_METHODS.subscribeServerConfig)));
        }
      }).pipe(Effect.scoped),
    ),
  );

  it.effect("a saved colleague reads every team project thread, and asks the host to send", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      projectEvents.queue = yield* Queue.unbounded<object, Error>();
      const touch = (event: object) => Queue.offer(projectEvents.queue!, event);
      const marked = (on: boolean) =>
        (on
          ? sql`INSERT INTO fork_team_projects (project_id, marked_at) VALUES (${otherProject}, '')`
          : sql`DELETE FROM fork_team_projects WHERE project_id = ${otherProject}`
        ).pipe(Effect.andThen(touch({ aggregateKind: "project" })));
      yield* withService(
        Effect.gen(function* () {
          yield* sql`
            INSERT INTO fork_colleagues (subject, name, environment_id, url, secret_name, saved_at)
            VALUES ('colleague:alex', 'Alex', 'env-alex', 'http://alex', 'secret', '')
          `;
          const service = yield* CollaboratorShares.CollaboratorSharesFork;
          const viewClosed = yield* Deferred.make<void>();
          // Each script plays in order, so a step runs only after the frame before it is gated.
          const scripts = yield* Queue.unbounded<Stream.Stream<OrchestrationV2ThreadStreamItem>>();
          const item = (sequence: number) =>
            ({ kind: "event", sequence }) as never as OrchestrationV2ThreadStreamItem;
          const frame = (sequence: number) => Stream.make(item(sequence));
          const step = (run: () => void) => Stream.fromEffect(Effect.sync(run)).pipe(Stream.drain);
          const alex = {
            ...handlers,
            "orchestration.subscribeThread": (_input: object, _options: never) =>
              Stream.fromQueue(scripts).pipe(
                Stream.flatMap((script) => script),
                Stream.ensuring(Deferred.succeed(viewClosed, undefined)),
              ),
          };
          Object.assign(alex, service.wrapHandlers("colleague:alex", alex));
          const items = yield* Queue.unbounded<OrchestrationV2ShellStreamItem>();
          shellEvents.queue = yield* Queue.unbounded<OrchestrationV2ShellStreamItem>();
          const fiber = yield* alex["orchestration.subscribeShell"]({}, undefined as never).pipe(
            Stream.runForEach((item) => Queue.offer(items, item)),
            Effect.forkChild,
          );
          assert.deepStrictEqual(visibleThreads(yield* Queue.take(items)), []);

          // Marking opens the project's threads for approval; the unmarked project stays hidden.
          yield* marked(true);
          const afterMark = yield* Queue.take(items);
          assert.deepStrictEqual(visibleThreads(afterMark), [other]);
          assert.deepStrictEqual(visibleProjects(afterMark), [otherProject]);
          assert.strictEqual(
            afterMark.kind === "snapshot" ? afterMark.snapshot.threads[0]?.collaboratorFork : null,
            "approve",
          );
          // A thread started after marking arrives live.
          const later = { ...threadShell(other), id: ThreadId.make("later") };
          yield* Queue.offer(shellEvents.queue, { kind: "thread.updated", thread: later } as never);
          const arrived = yield* Queue.take(items);
          assert.strictEqual(arrived.kind === "thread.updated" && arrived.thread.id, later.id);
          assert.isTrue(yield* service.canRead("colleague:alex", other));
          assert.isFalse(yield* service.canRead("colleague:alex", shared));
          // A one-time guest with no saved colleague row reads no team thread.
          assert.isFalse(yield* service.canRead("colleague:pat", other));

          // No write reaches a team thread directly; a request waits for the host, with Alex's name.
          const dispatch = alex["orchestration.dispatchCommand"];
          for (const type of ["message.dispatch", "run.interrupt", "thread.archive"]) {
            const refused: { readonly message: string } = yield* Effect.flip(
              dispatch(message(other, type), undefined as never),
            );
            assert.strictEqual(
              refused.message,
              "The host approves your messages before they run. Send them from the composer.",
            );
          }
          const asks = service.messageHandlers("colleague:alex");
          const host = service.messageHandlers(null);
          const waiting = (handlers: typeof host) =>
            handlers["collaborator.subscribeMessagesFork"]().pipe(
              Stream.runHead,
              Effect.map(Option.getOrThrow),
            );
          yield* asks["collaborator.submitMessageFork"]({ threadId: other, text: "hi" });
          const [request] = yield* waiting(host);
          assert.deepStrictEqual([request?.name, request?.text], ["Alex", "hi"]);
          assert.strictEqual((yield* waiting(asks)).length, 1);
          // Sending joined Alex at approval; leaving keeps the request, which team access reads.
          assert.deepStrictEqual((yield* sharesNow(service, other)).sharedWith, [
            { subject: "colleague:alex", name: "Alex", access: "approve" },
          ]);
          yield* asks["collaborator.setJoinedFork"]({ threadId: other, joined: false });
          assert.isFalse(service.isShared("colleague:alex", other));
          assert.strictEqual((yield* waiting(asks)).length, 1);
          // Each share change re-snapshots the list, and the thread stays in it.
          yield* untilViaTeam(items, other);
          // Unmarking hides the request from the host, and marking again brings it back.
          const hostView = yield* Queue.unbounded<number>();
          const watching = yield* host["collaborator.subscribeMessagesFork"]().pipe(
            Stream.runForEach((list) => Queue.offer(hostView, list.length)),
            Effect.forkChild,
          );
          assert.strictEqual(yield* Queue.take(hostView), 1);
          yield* marked(false);
          assert.strictEqual(yield* Queue.take(hostView), 0);
          assert.deepStrictEqual(visibleThreads(yield* Queue.take(items)), []);
          yield* marked(true);
          assert.strictEqual(yield* Queue.take(hostView), 1);
          assert.deepStrictEqual(visibleThreads(yield* Queue.take(items)), [other]);
          yield* Fiber.interrupt(watching);
          hostDispatches.length = 0;
          yield* host["collaborator.resolveMessageFork"]({
            threadId: other,
            messageId: request!.id,
            decision: "send",
          });
          assert.deepStrictEqual(sentAuthor(hostDispatches[0]!), {
            name: "Alex",
            subject: "colleague:alex",
            text: "hi",
            sentByHost: true,
          });
          // A reply on a team thread names Alex to the agent.
          yield* asks["collaborator.submitMessageFork"]({ threadId: other, text: "lunch?" });
          const [ask] = yield* waiting(host);
          yield* host["collaborator.resolveMessageFork"]({
            threadId: other,
            messageId: ask!.id,
            decision: "reply",
            text: "After this.",
          });
          assert.include(sentText(hostDispatches.at(-1)!), `shared: ${HOST} and Alex read it`);
          // Editing a queued reply there keeps what it answers, with no hand share either.
          yield* asks["collaborator.setJoinedFork"]({ threadId: other, joined: false });
          yield* untilViaTeam(items, other);
          const owner = service.wrapHandlers("owner", handlers);
          const replyEdit = yield* owner["orchestration.dispatchCommand"](
            {
              ...(message(other, "queued-run.edit", "Later.") as object),
              runId: "run-reply",
            } as never,
            undefined as never,
          );
          assert.include(sentText(replyEdit), `in reply to this message Sam wrote to the owner`);
          assert.include(sentText(replyEdit), `shared: ${HOST} and Sam read it`);
          // A one-time guest asks nothing on a team thread.
          const pat = service.messageHandlers("colleague:pat")["collaborator.submitMessageFork"];
          assert.isTrue(Exit.isFailure(yield* Effect.exit(pat({ threadId: other, text: "hi" }))));
          const check = (method: string, payload: unknown) =>
            Effect.service(RpcScopeAuthorization).pipe(
              service.guardRpc("colleague:alex"),
              Effect.provideService(RpcScopeAuthorization, (effect) => effect),
              Effect.flatMap((authorize) =>
                Effect.exit(
                  authorize(Effect.void as never, { rpc: { _tag: method }, payload } as never),
                ),
              ),
              Effect.map(Exit.isSuccess),
              Effect.scoped,
            );
          assert.isTrue(yield* check(ORCHESTRATION_V2_WS_METHODS.getTurnItem, { threadId: other }));
          assert.isFalse(
            yield* check(ORCHESTRATION_V2_WS_METHODS.getTurnItem, { threadId: shared }),
          );
          assert.isTrue(
            yield* check(WS_METHODS.collaboratorSubmitMessageFork, { threadId: other }),
          );
          assert.isTrue(
            yield* check(WS_METHODS.collaboratorSetTypingFork, { threadId: other, typing: true }),
          );

          // A thread moving out of a team project closes its open view, and no frame leaves
          // between the move and the recheck.
          const view = yield* Queue.unbounded<OrchestrationV2ThreadStreamItem>();
          yield* alex["orchestration.subscribeThread"](
            { threadId: other } as never,
            undefined as never,
          ).pipe(
            Stream.runForEach((item) => Queue.offer(view, item)),
            Effect.forkChild,
          );
          yield* Queue.offer(scripts, frame(4));
          assert.deepStrictEqual(yield* Queue.take(view), item(4));
          yield* Queue.offer(
            scripts,
            step(() => (projectOf[other] = sharedProject)).pipe(
              Stream.concat(frame(5)),
              Stream.concat(step(() => (projectOf[other] = otherProject))),
              Stream.concat(frame(6)),
            ),
          );
          assert.deepStrictEqual(yield* Queue.take(view), item(6));
          projectOf[other] = sharedProject;
          yield* touch({ event: { type: "thread.metadata-updated" } });
          yield* Deferred.await(viewClosed);
          projectOf[other] = otherProject;

          // An unmark hides the project and thread from the next shell items and ends the
          // thread's command output, before the marks refresh.
          assert.strictEqual(
            yield* outputAfterRevoke(
              alex["orchestration.subscribeCommandOutput"],
              other,
              sql`DELETE FROM fork_team_projects WHERE project_id = ${otherProject}`,
            ),
            0,
          );
          yield* Queue.offer(shellEvents.queue, {
            kind: "project.updated",
            project: { id: otherProject },
          } as never);
          yield* Queue.offer(shellEvents.queue, {
            kind: "thread.updated",
            thread: threadShell(other),
          } as never);
          assert.strictEqual((yield* Queue.take(items)).kind, "thread.removed");
          yield* sql`INSERT INTO fork_team_projects (project_id, marked_at) VALUES (${otherProject}, '')`;

          // Forgetting the colleague removes access, and saving them again restores it live.
          const saved = (on: boolean) =>
            (on
              ? sql`
                  INSERT INTO fork_colleagues
                    (subject, name, environment_id, url, secret_name, saved_at)
                  VALUES ('colleague:alex', 'Alex', 'env-alex', 'http://alex', 'secret', '')
                `
              : sql`DELETE FROM fork_colleagues WHERE subject = 'colleague:alex'`
            ).pipe(Effect.andThen(service.colleaguesChanged));
          yield* saved(false);
          assert.deepStrictEqual(visibleThreads(yield* Queue.take(items)), []);
          assert.isFalse(yield* service.canRead("colleague:alex", other));
          yield* saved(true);
          assert.deepStrictEqual(visibleThreads(yield* Queue.take(items)), [other]);

          // Unmarking removes them at once.
          yield* marked(false);
          assert.deepStrictEqual(visibleThreads(yield* Queue.take(items)), []);
          assert.isFalse(yield* service.canRead("colleague:alex", other));

          // A broken mark watcher fails closed: the list shows no team thread until it reads fresh marks.
          yield* marked(true);
          assert.deepStrictEqual(visibleThreads(yield* Queue.take(items)), [other]);
          yield* Queue.fail(projectEvents.queue!, new Error("store gone"));
          assert.deepStrictEqual(visibleThreads(yield* Queue.take(items)), []);
          yield* Fiber.interrupt(fiber);
          yield* sql`DELETE FROM fork_team_projects WHERE project_id = ${otherProject}`;
          yield* sql`DELETE FROM fork_colleagues WHERE subject = 'colleague:alex'`;
        }),
      );
      delete projectEvents.queue;
    }),
  );

  it.effect("a saved colleague joins and leaves a team thread, and the host sees them", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* withService(
        Effect.gen(function* () {
          yield* sql`
            INSERT INTO fork_colleagues (subject, name, environment_id, url, secret_name, saved_at)
            VALUES ('colleague:rae', 'Rae', 'env-rae', 'http://rae', 'secret', '')
          `;
          yield* sql`INSERT INTO fork_team_projects (project_id, marked_at) VALUES (${otherProject}, '')`;
          const service = yield* CollaboratorShares.CollaboratorSharesFork;
          const join = (threadId: ThreadId, joined: boolean) =>
            service.messageHandlers("colleague:rae")["collaborator.setJoinedFork"]({
              threadId,
              joined,
            });
          const ownerHandlers = service.wrapHandlers("owner", handlers);
          const hostLine = ownerHandlers["orchestration.dispatchCommand"](
            message(other),
            undefined as never,
          ).pipe(Effect.map(sentText));
          const raeAccess = yield* Queue.unbounded<string | undefined>();
          const panel = yield* service.threadShares(other, "owner", noneSaved).pipe(
            Stream.map(({ sharedWith }) => sharedWith.find((s) => s.subject === "colleague:rae")),
            Stream.runForEach((rae) => Queue.offer(raeAccess, rae?.access)),
            Effect.forkChild,
          );
          assert.isUndefined(yield* Queue.take(raeAccess));
          assert.notInclude(yield* hostLine, "Rae");
          // Team access alone has no share to raise.
          const raise = (access: "send" | "approve") =>
            service.setAccess({ threadId: other, subject: "colleague:rae", access });
          assert.isTrue(Exit.isFailure(yield* Effect.exit(raise("send"))));

          // Joining shows Rae to the host at approval; the host raises them, and names them.
          yield* join(other, true);
          assert.strictEqual(yield* Queue.take(raeAccess), "approve");
          assert.include(yield* hostLine, `shared: ${HOST} and Rae read it`);
          yield* raise("send");
          assert.strictEqual(yield* Queue.take(raeAccess), "send");
          yield* join(other, true);
          assert.isTrue(service.isShared("colleague:rae", other));

          // Only a team thread is joined, and only by a collaborator.
          assert.isTrue(Exit.isFailure(yield* Effect.exit(join(shared, true))));
          const hostJoin = service.messageHandlers(null)["collaborator.setJoinedFork"];
          assert.isTrue(
            Exit.isFailure(yield* Effect.exit(hostJoin({ threadId: other, joined: true }))),
          );

          // Leaving removes the share and tells the host who left, last in the thread; team
          // access still reads it.
          threadNotices.length = 0;
          const latest = RunId.make("run-latest");
          latestRuns[other] = latest;
          yield* join(other, false);
          delete latestRuns[other];
          assert.isUndefined(yield* Queue.take(raeAccess));
          assert.isTrue(yield* service.canRead("colleague:rae", other));
          assert.strictEqual(threadNotices.length, 1);
          assert.include(threadNotices[0], { threadId: other, runId: latest });
          assert.include(threadNotices[0]!.message, "Rae");

          // Leaving withdraws a waiting ask for Can send, so the host cannot grant it later.
          yield* service.messageHandlers("colleague:rae")["collaborator.submitMessageFork"]({
            threadId: other,
            asksAccessFork: "send",
          });
          assert.strictEqual(yield* Queue.take(raeAccess), "approve");
          yield* join(other, false);
          assert.isUndefined(yield* Queue.take(raeAccess));
          const hostAsks = service.messageHandlers(null)["collaborator.subscribeMessagesFork"];
          const hostWaiting = yield* hostAsks().pipe(Stream.runHead, Effect.map(Option.getOrThrow));
          assert.deepStrictEqual(hostWaiting, []);

          // Joining a thread the host stopped sharing starts at approval, not its old Can send.
          yield* service.shareWith({
            threadId: other,
            subject: "colleague:rae",
            name: "Rae",
            access: "send",
          });
          assert.strictEqual(yield* Queue.take(raeAccess), "send");
          yield* service.unshare({ threadId: other, subject: "colleague:rae" });
          assert.isUndefined(yield* Queue.take(raeAccess));
          yield* join(other, true);
          assert.strictEqual(yield* Queue.take(raeAccess), "approve");

          // Rae's own list ends at the first change after Rae stops reading the thread.
          const raeView = yield* Queue.unbounded<number>();
          const raePanel = yield* service.threadShares(other, "colleague:rae", noneSaved).pipe(
            Stream.runForEach(({ sharedWith }) => Queue.offer(raeView, sharedWith.length)),
            Effect.forkChild,
          );
          assert.strictEqual(yield* Queue.take(raeView), 1);
          yield* sql`DELETE FROM fork_team_projects WHERE project_id = ${otherProject}`;
          yield* service.unshare({ threadId: other, subject: "colleague:rae" });
          yield* Fiber.join(raePanel);
          assert.strictEqual(yield* Queue.size(raeView), 0);
          yield* Fiber.interrupt(panel);
          // A hand share leaves too, Rae's own and never Kit's; only the host shares it again.
          yield* service.shareWith({
            threadId: shared,
            subject: "colleague:rae",
            name: "Rae",
            access: "approve",
          });
          yield* service.shareWith({ threadId: shared, subject: "colleague:kit", name: "Kit" });
          // Kit is a one-time guest, whom the host could never share with again.
          const kitLeave = service.messageHandlers("colleague:kit")["collaborator.setJoinedFork"]({
            threadId: shared,
            joined: false,
          });
          assert.isTrue(Exit.isFailure(yield* Effect.exit(kitLeave)));
          yield* service.messageHandlers("colleague:rae")["collaborator.submitMessageFork"]({
            threadId: shared,
            text: "before I go",
          });
          yield* join(shared, false);
          assert.isFalse(yield* service.canRead("colleague:rae", shared));
          assert.isTrue(service.isShared("colleague:kit", shared));
          // Leaving deletes the share, so no frozen copy stays in Rae's list.
          const raeHandlers = service.wrapHandlers("colleague:rae", handlers);
          const raeShell = yield* raeHandlers["orchestration.subscribeShell"](
            {},
            undefined as never,
          ).pipe(Stream.runHead, Effect.map(Option.getOrThrow));
          assert.notInclude(visibleThreads(raeShell), shared);
          yield* service.shareWith({ threadId: shared, subject: "colleague:rae", name: "Rae" });
          assert.isTrue(yield* service.canRead("colleague:rae", shared));
          // Leaving dropped Rae's waiting message, so sharing again brings none back.
          assert.deepStrictEqual(
            yield* hostAsks().pipe(Stream.runHead, Effect.map(Option.getOrThrow)),
            [],
          );
          yield* sql`
            DELETE FROM fork_colleague_shares WHERE subject IN ('colleague:rae', 'colleague:kit')
          `;
          yield* sql`DELETE FROM fork_colleagues WHERE subject = 'colleague:rae'`;
        }),
      );
    }),
  );

  it.effect("a collaborator's archive lists only the archived threads they read", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* withService(
        Effect.gen(function* () {
          const service = yield* CollaboratorShares.CollaboratorSharesFork;
          yield* service.shareWith({ threadId: shared, subject: "colleague:alex", name: "Alex" });
          yield* sql`
            INSERT INTO fork_colleagues (subject, name, environment_id, url, secret_name, saved_at)
            VALUES ('colleague:alex', 'Alex', 'env-alex', 'http://alex', 'secret', ''),
                   ('colleague:kit', 'Kit', 'env-kit', 'http://kit', 'secret', '')
          `;
          yield* sql`INSERT INTO fork_team_projects (project_id, marked_at) VALUES (${otherProject}, '')`;
          const archived = Effect.fnUntraced(function* (subject: string) {
            const read = service.wrapHandlers(subject, handlers);
            const { threads, projects } = yield* read["orchestration.getArchivedShellSnapshot"](
              {},
              undefined as never,
            );
            return {
              threads: threads.map(
                ({ id, collaboratorFork, collaboratorSubjectFork, collaboratorViaTeamFork }) => [
                  id,
                  collaboratorFork,
                  collaboratorSubjectFork,
                  collaboratorViaTeamFork,
                ],
              ),
              projects: projects.map(({ id }) => id),
            };
          });
          const allowed = Effect.service(RpcScopeAuthorization).pipe(
            service.guardRpc("colleague:alex"),
            Effect.provideService(RpcScopeAuthorization, (effect) => effect),
            Effect.flatMap((authorize) =>
              Effect.exit(
                authorize(
                  Effect.void as never,
                  {
                    rpc: { _tag: ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot },
                    payload: {},
                  } as never,
                ),
              ),
            ),
            Effect.map(Exit.isSuccess),
            Effect.scoped,
          );
          assert.isTrue(yield* allowed);

          // The host's hand share sends, the team thread takes requests, the third stays hidden.
          assert.deepStrictEqual(yield* archived("colleague:alex"), {
            // Each carries Alex's own subject, so Alex's client knows Alex's lines.
            threads: [
              [shared, "send", "colleague:alex", undefined],
              [other, "approve", "colleague:alex", true],
            ],
            projects: [sharedProject, otherProject],
          });
          // A team-only colleague, shared nothing by hand, still learns which lines are theirs.
          assert.deepStrictEqual(yield* archived("colleague:kit"), {
            threads: [[other, "approve", "colleague:kit", true]],
            projects: [otherProject],
          });
          // A one-time guest reads only what was shared with them by hand: here, nothing.
          assert.deepStrictEqual(yield* archived("colleague:pat"), { threads: [], projects: [] });
          // The host's archive is untouched.
          const hostHandlers = service.wrapHandlers("owner", handlers);
          const host = yield* hostHandlers["orchestration.getArchivedShellSnapshot"](
            {},
            undefined as never,
          );
          assert.deepStrictEqual(
            host.threads.map(({ id }) => id),
            [shared, other, hidden],
          );
          yield* sql`DELETE FROM fork_colleague_shares WHERE subject = 'colleague:alex'`;
          yield* sql`DELETE FROM fork_colleagues WHERE subject = 'colleague:kit'`;
          yield* sql`DELETE FROM fork_team_projects WHERE project_id = ${otherProject}`;
          yield* sql`DELETE FROM fork_colleagues WHERE subject = 'colleague:alex'`;
        }),
      );
    }),
  );

  it.effect(
    "shows each viewer the others' drafts until they stop, go quiet, or lose the share",
    () =>
      withService(
        Effect.gen(function* () {
          const service = yield* CollaboratorShares.CollaboratorSharesFork;
          // Earlier tests left Ana sharing the thread.
          for (const subject of ["colleague:ana", "colleague:sam"]) {
            yield* service.unshare({ threadId: shared, subject });
          }
          const host = service.typingHandlers(null);
          const sam = service.typingHandlers("colleague:sam");
          const typing = (handlers: typeof host, on: boolean, draft?: CollaboratorDraftFork) =>
            handlers["collaborator.setTypingFork"]({
              threadId: shared,
              typing: on,
              ...(draft === undefined ? {} : { draft }),
            });
          const watch = Effect.fn(function* (handlers: typeof host) {
            const seen = yield* Queue.unbounded<unknown>();
            yield* handlers["collaborator.subscribeTypingFork"]({ threadId: shared }).pipe(
              Stream.runForEach((state) => Queue.offer(seen, state)),
              Effect.forkChild,
            );
            return seen;
          });
          // Everyone who ever joined the thread, in order, so each client colours them alike.
          // Earlier tests shared it with Sam, then Ana.
          const people = ["Sam", "Ana"];
          const idle = (shared: boolean) => ({
            shared,
            typists: [],
            ...(shared ? { people } : {}),
          });
          const samTyping = {
            shared: true,
            typists: [{ subject: "colleague:sam", name: "Sam" }],
            people,
          };
          const hostTyping = { shared: true, typists: [{ subject: "host" }], people };

          // Sharing and unsharing reach both sides with nobody typing.
          // Sam's own name rides along, so Sam's client can tell their sent messages apart.
          const asSam = <S extends object>(state: S) => ({
            ...state,
            you: "Sam",
            yourSubject: "colleague:sam",
          });
          const hostSeen = yield* watch(host);
          assert.deepStrictEqual(yield* Queue.take(hostSeen), idle(false));
          yield* shareSam(service, shared);
          assert.deepStrictEqual(yield* Queue.take(hostSeen), idle(true));
          const samSeen = yield* watch(sam);
          assert.deepStrictEqual(yield* Queue.take(samSeen), asSam(idle(true)));

          yield* typing(sam, true);
          yield* typing(host, true);
          assert.deepStrictEqual(yield* Queue.take(hostSeen), samTyping);
          assert.deepStrictEqual(yield* Queue.take(samSeen), asSam(hostTyping));

          // A heartbeat restarts the countdown; silence past it drops the typist with no call.
          yield* TestClock.adjust("4 seconds");
          yield* typing(sam, true);
          yield* TestClock.adjust("4 seconds");
          assert.deepStrictEqual(yield* Queue.take(samSeen), asSam(idle(true)));
          assert.strictEqual(yield* Queue.size(hostSeen), 0);
          yield* TestClock.adjust("1 second");
          assert.deepStrictEqual(yield* Queue.take(hostSeen), idle(true));

          yield* typing(host, true);
          assert.deepStrictEqual(yield* Queue.take(samSeen), asSam(hostTyping));
          yield* typing(host, false);
          assert.deepStrictEqual(yield* Queue.take(samSeen), asSam(idle(true)));

          // The host reads Sam's draft as it changes; a keepalive repeating it sends nothing.
          const draft = (text: string) => ({ text, truncated: false, chips: [] });
          const samWriting = (text: string) => ({
            shared: true,
            typists: [{ subject: "colleague:sam", name: "Sam", draft: draft(text) }],
            people,
          });
          yield* typing(sam, true, draft("Fix the"));
          assert.deepStrictEqual(yield* Queue.take(hostSeen), samWriting("Fix the"));
          yield* typing(sam, true, draft("Fix the"));
          assert.strictEqual(yield* Queue.size(hostSeen), 0);
          yield* typing(sam, true, draft("Fix the bug"));
          assert.deepStrictEqual(yield* Queue.take(hostSeen), samWriting("Fix the bug"));
          yield* typing(sam, false);
          assert.deepStrictEqual(yield* Queue.take(hostSeen), idle(true));

          // Each of the host's devices holds its own draft; one stopping leaves the other's.
          const onDevice = (device: string, text?: string) =>
            host["collaborator.setTypingFork"]({
              threadId: shared,
              device,
              ...(text === undefined ? { typing: false } : { typing: true, draft: draft(text) }),
            });
          const hostWriting = (...devices: ReadonlyArray<[string, string]>) => ({
            shared: true,
            typists: devices.map(([device, text]) => ({
              subject: "host",
              draft: draft(text),
              device,
            })),
            people,
          });
          yield* onDevice("laptop", "Ship it");
          assert.deepStrictEqual(
            yield* Queue.take(samSeen),
            asSam(hostWriting(["laptop", "Ship it"])),
          );
          yield* onDevice("desk", "Wait");
          assert.deepStrictEqual(
            yield* Queue.take(samSeen),
            asSam(hostWriting(["laptop", "Ship it"], ["desk", "Wait"])),
          );
          yield* onDevice("desk");
          assert.deepStrictEqual(
            yield* Queue.take(samSeen),
            asSam(hostWriting(["laptop", "Ship it"])),
          );
          yield* onDevice("laptop");
          assert.deepStrictEqual(yield* Queue.take(samSeen), asSam(idle(true)));
          const overCap = decodeSetTyping({
            threadId: shared,
            typing: true,
            draft: draft("x".repeat(COLLABORATOR_DRAFT_TEXT_MAX_CHARS + 1)),
          });
          assert.isTrue(Exit.isFailure(overCap));

          yield* service.unshare({ threadId: shared, subject: "colleague:sam" });
          assert.deepStrictEqual(yield* Queue.take(hostSeen), idle(false));
          assert.deepStrictEqual(yield* Queue.take(samSeen), asSam(idle(false)));
          assert.isTrue(Exit.isFailure(yield* Effect.exit(typing(sam, true))));

          // Unsharing drops Sam's typing, so a re-share within the heartbeat shows nobody.
          yield* shareSam(service, shared);
          yield* typing(sam, true);
          yield* service.unshare({ threadId: shared, subject: "colleague:sam" });
          yield* shareSam(service, shared);
          const again = yield* host["collaborator.subscribeTypingFork"]({ threadId: shared }).pipe(
            Stream.runHead,
          );
          assert.deepStrictEqual(Option.getOrThrow(again), idle(true));

          // Picking Sam for another thread reaches the same person, who stays "Sam".
          const typedLower = yield* service.share({
            threadId: other,
            collaboratorName: "sam",
            subject: "colleague:sam",
          });
          assert.strictEqual(typedLower.collaboratorName, "Sam");
          assert.strictEqual(pairingLabels.at(-1), "Collaborator Sam");
          const renamed = yield* sam["collaborator.subscribeTypingFork"]({ threadId: shared }).pipe(
            Stream.runHead,
          );
          assert.deepStrictEqual(Option.getOrThrow(renamed), asSam(idle(true)));
        }),
      ),
  );

  it.effect("a team thread shows who types; only people who joined see the drafts", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // A thread of the team project that nobody was shared by hand.
      const team = ThreadId.make("team");
      projectOf[team] = otherProject;
      yield* sql`
        INSERT INTO fork_colleagues (subject, name, environment_id, url, secret_name, saved_at)
        VALUES ('colleague:alex', 'Alex', 'env-alex', 'http://alex', 'secret', '')
      `;
      yield* sql`INSERT INTO fork_team_projects (project_id, marked_at) VALUES (${otherProject}, '')`;
      yield* withService(
        Effect.gen(function* () {
          const service = yield* CollaboratorShares.CollaboratorSharesFork;
          yield* service.colleaguesChanged;
          const host = service.typingHandlers(null);
          const alex = service.typingHandlers("colleague:alex");
          const draft = (text: string) => ({ text, truncated: false, chips: [] });
          const typing = (handlers: typeof host, text?: string, viewing?: boolean) =>
            handlers["collaborator.setTypingFork"]({
              threadId: team,
              ...(text === undefined ? { typing: false } : { typing: true, draft: draft(text) }),
              ...(viewing === undefined ? {} : { viewing }),
            });
          const watch = Effect.fn(function* (handlers: typeof host) {
            const seen = yield* Queue.unbounded<CollaboratorTypingStateFork>();
            yield* handlers["collaborator.subscribeTypingFork"]({ threadId: team }).pipe(
              Stream.runForEach((state) => Queue.offer(seen, state)),
              Effect.forkChild,
            );
            return seen;
          });
          const next = (seen: Effect.Success<ReturnType<typeof watch>>) =>
            Queue.take(seen).pipe(
              Effect.map(({ shared, presenceOnly, typists }) => ({
                shared,
                presenceOnly,
                typists,
              })),
            );
          type Typists = CollaboratorTypingStateFork["typists"];
          const browsing = (...typists: Typists) => ({
            shared: false,
            presenceOnly: true as const,
            typists,
          });
          const joined = (...typists: Typists) => ({
            shared: true,
            presenceOnly: undefined,
            typists,
          });
          const alexTyping = { subject: "colleague:alex", name: "Alex" };

          // Browsing, each side sees only that the other types, never what.
          const hostSeen = yield* watch(host);
          const alexSeen = yield* watch(alex);
          assert.deepStrictEqual(yield* next(hostSeen), browsing());
          assert.deepStrictEqual(yield* next(alexSeen), browsing());
          yield* typing(alex, "Draft only Alex knows");
          assert.deepStrictEqual(yield* next(hostSeen), browsing(alexTyping));
          // Typing in a window nobody looks at shows nothing, until they look again.
          yield* typing(alex, "Draft only Alex knows", false);
          assert.deepStrictEqual(yield* next(hostSeen), browsing());
          yield* typing(alex, "Draft only Alex knows", true);
          assert.deepStrictEqual(yield* next(hostSeen), browsing(alexTyping));
          yield* typing(host, "Plan");
          assert.deepStrictEqual(yield* next(alexSeen), browsing({ subject: "host" }));
          // The host's keystrokes reach a browsing colleague as no change.
          yield* typing(host, "Plan B");
          // A draft left with only citations, kept while idle, is not typing.
          yield* typing(host, "");
          assert.deepStrictEqual(yield* next(alexSeen), browsing());
          yield* typing(host);
          // A one-time guest, no saved colleague, sends no typing to a team thread.
          const pat = service.typingHandlers("colleague:pat");
          assert.isTrue(Exit.isFailure(yield* Effect.exit(typing(pat, "hi"))));

          // Joining is a hand share: drafts pass both ways.
          yield* service.shareWith({
            threadId: team,
            subject: "colleague:alex",
            name: "Alex",
            access: "approve",
          });
          assert.deepStrictEqual(yield* next(hostSeen), joined(alexTyping));
          assert.deepStrictEqual(yield* next(alexSeen), joined());
          yield* typing(alex, "Now you see it");
          assert.deepStrictEqual(
            yield* next(hostSeen),
            joined({ ...alexTyping, draft: draft("Now you see it") }),
          );
          yield* typing(host, "Plan C");
          assert.deepStrictEqual(
            yield* next(alexSeen),
            joined({ subject: "host", draft: draft("Plan C") }),
          );

          // Leaving drops Alex's draft at once and hides the host's again; any frames between are free.
          yield* service.unshare({ threadId: team, subject: "colleague:alex" });
          assert.deepStrictEqual(
            yield* next(hostSeen).pipe(Effect.repeat({ until: (state) => !state.shared })),
            browsing(),
          );
          assert.deepStrictEqual(yield* next(alexSeen), browsing({ subject: "host" }));

          // Alex's presence feed shows the host on the team thread until the team mark goes.
          const feed = yield* Queue.unbounded<CollaboratorPresenceFeedFork>();
          yield* alex["collaborator.subscribePresenceFork"]().pipe(
            Stream.runForEach((threads) => Queue.offer(feed, threads)),
            Effect.forkChild,
          );
          const onTeam = (threads: CollaboratorPresenceFeedFork) =>
            threads.filter(({ threadId }) => threadId === team).flatMap(({ people }) => people);
          assert.deepStrictEqual(
            onTeam(yield* Queue.take(feed)).map(({ subject, state }) => [subject, state]),
            [["host", "typing"]],
          );
          yield* sql`DELETE FROM fork_team_projects WHERE project_id = ${otherProject}`;
          yield* service.colleaguesChanged;
          assert.deepStrictEqual(onTeam(yield* Queue.take(feed)), []);
        }),
      );
      yield* sql`DELETE FROM fork_colleague_shares WHERE subject = 'colleague:alex'`;
      yield* sql`DELETE FROM fork_team_projects WHERE project_id = ${otherProject}`;
      yield* sql`DELETE FROM fork_colleagues WHERE subject = 'colleague:alex'`;
      delete projectOf[team];
    }),
  );

  it.effect("a typed name is a new person; only picking someone reaches their grant", () =>
    withService(
      Effect.gen(function* () {
        const service = yield* CollaboratorShares.CollaboratorSharesFork;
        yield* shareSam(service, other);
        pairedSubjects.add("colleague:sam");
        const picked = yield* service.share({
          threadId: other,
          collaboratorName: "Sam",
          subject: "colleague:sam",
        });
        assert.isTrue(picked.knownCollaborator);
        assert.deepStrictEqual((yield* sharesNow(service, other)).sharedWith.length, 1);
        const newSams: Array<string | undefined> = [];
        for (const _ of [1, 2]) {
          const typed = yield* service.share({ threadId: other, collaboratorName: "Sam" });
          assert.isFalse(typed.knownCollaborator);
          newSams.push((yield* sharesNow(service, other)).sharedWith.at(-1)?.subject);
        }
        assert.strictEqual(new Set(["colleague:sam", ...newSams]).size, 3);
        assert.isFalse(service.isShared(newSams[0] ?? "", shared));
        // Picking a subject nobody was shared with mints no grant under it.
        yield* service.share({
          threadId: other,
          collaboratorName: "Pat",
          subject: "colleague:pat",
        });
        assert.isFalse(service.isShared("colleague:pat", other));
      }),
    ),
  );
  it.effect("an agent's finished text marks each participant it names, and nobody else", () =>
    Effect.gen(function* () {
      const ready = yield* Deferred.make<void>();
      const ended = yield* Queue.unbounded<void>();
      const event = (type: string, threadId: string, payload: object) =>
        ({ event: { type, threadId, providerInstanceId: "codex", payload } }) as never;
      const reply = (id: string, text: string, input: object = {}, threadId: string = shared) =>
        event("message.updated", threadId, {
          id,
          threadId,
          role: "assistant",
          streaming: false,
          text,
          ...input,
        });
      const sent = (id: string, text: string, input: object = {}) =>
        event("turn-item.updated", shared, {
          id,
          type: "dynamic_tool",
          status: "completed",
          toolName: "mcp__t3-code__send_to_user",
          output: { sentMessage: text },
          ...input,
        });
      agentMessages.stream = Stream.unwrap(
        Effect.as(
          Deferred.await(ready),
          Stream.fromIterable([
            reply("streaming", "@Sam", { streaming: true }),
            reply("person", "@Sam", { role: "user" }),
            reply("code", "Run `@Sam`:\n\n```\n@Sam\n```\n\n[@Sam](https://example.com)"),
            reply("answer", "**@Jordan:** which one? @sam, @Sam and @Stranger can wait."),
            reply("solo", "@owner needs to sign in. @Sam is not here.", {}, "thread-unshared"),
            sent("running", "@Sam", { status: "running" }),
            sent("other-tool", "@Sam", { toolName: "mcp__docs__send" }),
            sent("sent", "@Sam, the draft is up."),
          ]),
        ),
      ).pipe(Stream.ensuring(Queue.offer(ended, undefined)));
      yield* withService(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const service = yield* CollaboratorShares.CollaboratorSharesFork;
          yield* shareSam(service, shared, "approve");
          yield* Deferred.succeed(ready, undefined);
          yield* Queue.takeN(ended, 2);
          // A question waits for the people it names who may answer it.
          const { resolve } = yield* InputRecipientsFork;
          const needed = (text: string | undefined, id: string = shared) =>
            resolve!(ThreadId.make(id), text);
          assert.isUndefined(yield* needed("@Sam, which one?"));
          yield* shareSam(service, shared, "send");
          const sam = { subject: "colleague:sam", name: "Sam" };
          assert.deepStrictEqual(yield* needed("@Sam, which one?"), [sam]);
          assert.deepStrictEqual(yield* needed("@Jordan or @Sam?"), [
            sam,
            { subject: "host", name: HOST },
          ]);
          assert.isUndefined(yield* needed("@Jordan, run `@Sam`?"));
          assert.isUndefined(yield* needed("@Sam, which one?", "thread-unshared"));
          assert.deepStrictEqual(yield* needed(undefined), []);
          assert.isUndefined(yield* needed(undefined, "thread-unshared"));
          assert.deepStrictEqual(
            yield* sql`SELECT message_id, recipient_subject, sender_name, driver
              FROM fork_agent_mentions ORDER BY message_id, recipient_subject`,
            [
              ["answer", "colleague:sam"],
              ["answer", "host"],
              ["sent", "colleague:sam"],
              ["solo", "host"],
            ].map(([message_id, recipient_subject]) => ({
              message_id,
              recipient_subject,
              sender_name: "Codex",
              driver: "codex",
            })),
          );
        }),
      );
    }).pipe(Effect.ensuring(Effect.sync(() => (agentMessages.stream = Stream.never)))),
  );
  it.effect("validates mentioned people and preserves them through host approval", () =>
    withService(
      Effect.gen(function* () {
        const service = yield* CollaboratorShares.CollaboratorSharesFork;
        yield* shareSam(service, shared, "send");
        const selected = [
          { contextId: "mention_sam", subject: "colleague:sam", name: "Forged name" },
        ];
        const text = "[@Sam](t3-context://v1/person-fork/mention_sam) please check";
        const host = service.wrapHandlers("owner", handlers);
        const sent = yield* host["orchestration.dispatchCommand"](
          message(shared, "message.dispatch", text, {
            version: 1,
            records: personMentionRecordsFromTransportFork(selected),
            collaboratorFork: { subject: "colleague:spoof", name: "Spoof" },
          }),
          undefined as never,
        );
        assert.deepStrictEqual(
          sentContext(sent)?.records,
          personMentionRecordsFromTransportFork([{ ...selected[0]!, name: "Sam" }]),
        );
        assert.strictEqual(sentAuthor(sent)?.name, HOST);
        yield* service.rename("colleague:sam", "S".repeat(220));
        const longName = yield* host["orchestration.dispatchCommand"](
          message(shared, "message.dispatch", text, {
            version: 1,
            records: personMentionRecordsFromTransportFork(selected),
          }),
          undefined as never,
        );
        assert.strictEqual(sentContext(longName)?.records[0]?.label.length, 200);
        yield* service.rename("colleague:sam", "Sam");
        const invalid = yield* Effect.exit(
          host["orchestration.dispatchCommand"](
            message(shared, "message.dispatch", text, {
              version: 1,
              records: personMentionRecordsFromTransportFork([
                { ...selected[0]!, subject: "colleague:stranger" },
              ]),
            }),
            undefined as never,
          ),
        );
        assert.isTrue(Exit.isFailure(invalid));
        yield* shareSam(service, shared, "approve");
        const sam = service.messageHandlers("colleague:sam");
        const mentionHost = [{ contextId: "mention_host", subject: "host", name: "Spoof" }];
        yield* sam["collaborator.submitMessageFork"]({
          threadId: shared,
          text: "[@Owner](t3-context://v1/person-fork/mention_host)",
          mentionsFork: mentionHost,
          id: "mention-approval",
        });
        yield* service.messageHandlers(null)["collaborator.resolveMessageFork"]({
          threadId: shared,
          messageId: "mention-approval",
          decision: "send",
        });
        assert.deepStrictEqual(
          sentContext(hostDispatches.at(-1)!)?.records,
          personMentionRecordsFromTransportFork([{ ...mentionHost[0]!, name: HOST }]),
        );
      }),
    ),
  );
});
