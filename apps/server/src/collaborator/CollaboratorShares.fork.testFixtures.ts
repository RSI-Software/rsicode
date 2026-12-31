// Fork-only (colleague-collab): the collaborator tests' in-memory database and mocked host services.
import * as NodeOS from "node:os";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  CollaboratorSetTypingInputFork,
  CollaboratorSubmitMessageInputFork,
} from "@t3tools/contracts/collaborator.fork";
import type {
  OrchestrationV2Command,
  OrchestrationV2StoredEvent,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { ProjectId, type RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { ensureForkSchema } from "../persistence/ForkSchema.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";

import * as CollaboratorShares from "./CollaboratorShares.fork.ts";

export const shared = ThreadId.make("shared");
export const other = ThreadId.make("other");
export const sharedProject = ProjectId.make("p-shared");
export const otherProject = ProjectId.make("p-other");
export const projectOf = { [shared]: sharedProject, [other]: otherProject } as Record<
  string,
  ProjectId
>;
// The host's thread list; a test may add threads, each with its project in `projectOf`.
export const listedThreads: Array<ThreadId> = [shared, other];
export const pairedSubjects = new Set<string>();
export const pairingLabels: Array<string> = [];
export const decodeSetTyping = Schema.decodeExit(CollaboratorSetTypingInputFork);
export const decodeSubmitMessage = Schema.decodeEffect(CollaboratorSubmitMessageInputFork);

const now = DateTime.makeUnsafe("2026-06-20T00:00:00.000Z");
// The files the agent linked to each thread.
const artifactsOf: Record<string, string> = {
  [shared]: "/host/notes.md",
  [other]: "/host/secret.md",
};
const instanceId = ProviderInstanceId.make("codex");
// A test sets a thread's latest run here; the rest have none.
export const latestRuns: Record<string, RunId> = {};
export const threadShell = (id: ThreadId): OrchestrationV2ThreadShell => ({
  id,
  projectId: projectOf[id]!,
  title: `Thread ${id}`,
  providerInstanceId: instanceId,
  modelSelection: { instanceId, model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: id === shared ? SHARED_ROOT : null,
  activeProviderThreadId: null,
  lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
  forkedFrom: null,
  createdBy: "user",
  creationSource: "web",
  latestRunId: latestRuns[id] ?? null,
  activeRunId: null,
  status: "idle",
  pendingRuntimeRequest: null,
  latestVisibleMessage: null,
  latestUserMessageAt: null,
  hasActionableProposedPlan: false,
  itemCount: 0,
  visibleItemCount: 0,
  createdAt: now,
  updatedAt: now,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
  // The host pinned every thread; a colleague never sees it.
  pinnedAt: now,
  ...(artifactsOf[id] === undefined
    ? {}
    : {
        artifacts: [
          {
            path: artifactsOf[id],
            title: "Notes",
            source: "agent" as const,
            linkedAt: DateTime.formatIso(now),
            updatedAt: DateTime.formatIso(now),
            missing: false,
          },
        ],
      }),
});

export const hostDispatches: Array<OrchestrationV2Command> = [];
// Queued runs by id, with the attribution the server stored on each message; none is the host.
const queuedAttributions: Record<string, object | undefined> = {
  "run-sam": { name: "Sam", subject: "colleague:sam" },
  // Sam's own line under their machine's label.
  "run-sam-machine": { name: "Sam's laptop", subject: "colleague:sam" },
  "run-sam-agent": { name: "Sam's agent", subject: "colleague:sam", agent: true },
  // Another person called Sam.
  "run-sam-namesake": { name: "Sam", subject: "colleague:sam-2" },
  // Written before lines stored their author.
  "run-sam-legacy": { name: "Sam" },
  "run-pat": { name: "Pat", subject: "colleague:pat" },
  "run-host": undefined,
  "run-reply": { name: "Jordan Lee", host: true, replyTo: { name: "Sam", text: "pair at 3?" } },
  // Its message read fails.
  "run-unreadable": undefined,
};
// Every thread's timeline: one agent reply.
export const AGENT_REPLY = "Raised the login timeout to 30 s.";
// A shown image; the test later links it to a text file.
export const SHOWN_LINK = `${NodeOS.tmpdir()}/t3-collaborator-shown-${process.pid}.png`;
// An image only the unshared thread shows; the shared one names it only through `..`, or in a
// rewound reply.
export const OTHER_SHOT = `${NodeOS.tmpdir()}/t3-collaborator-other-${process.pid}.png`;
// The shared thread's root. A reply names `ROOTED_SHOT` only with a fragment, which the root's
// own `#q` makes look like a suffix of it.
const rootName = `t3-collaborator-root-${process.pid}.png`;
export const SHARED_ROOT = `${NodeOS.tmpdir()}/${rootName}#q`;
export const ROOTED_SHOT = `${SHARED_ROOT}/${rootName}`;
// Media the shared reply names relative to its root; the parser encodes the space and the `é`.
export const RELATIVE_SHOTS = ["relative.png", "café shot.png", "clip.mp4"].map(
  (name) => `${SHARED_ROOT}/${name}`,
);
// A 1×1 PNG: the guard reads an image's bytes.
export const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  ),
  (character) => character.charCodeAt(0),
);
const mediaRepliesOf: Record<string, string> = {
  [shared]: `Recorded it: ![link](${SHOWN_LINK}) ![up](${NodeOS.tmpdir()}/x/../t3-collaborator-other-${process.pid}.png) ![enc](file://${NodeOS.tmpdir()}/x/%2e%2e/t3-collaborator-other-${process.pid}.png) ![frag](${OTHER_SHOT}/x/..#x) <img src="file://${NodeOS.tmpdir()}/x/.\t./t3-collaborator-other-${process.pid}.png"> ![root](${rootName}#q/${rootName}) ![rel](relative.png) ![cafe](<café shot.png>) ![clip](clip.mp4)`,
  [other]: `![shot](${OTHER_SHOT})`,
};
const projects = Layer.mock(ProjectStore.ProjectStoreV2)({
  getShell: () => Effect.succeedNone,
});
const threads = Layer.mock(ThreadManagement.ThreadManagementService)({
  getThreadShell: (threadId) => Effect.succeed(threadShell(ThreadId.make(threadId))),
  listProjectThreads: () =>
    Effect.succeed(listedThreads.map((id) => ({ id, projectId: projectOf[id] })) as never),
  getShellSnapshot: (options) =>
    Effect.succeed({ threads: (options?.threadIds ?? []).map(threadShell) } as never),
  getTimelinePage: (threadId) =>
    Effect.succeed({
      items: [
        {
          position: 0,
          visibility: "local",
          sourceThreadId: threadId,
          sourceItemId: "item-reply",
          item: {
            type: "assistant_message",
            messageId: "message-reply",
            runId: "run-reply",
            title: null,
            text: AGENT_REPLY,
            status: "completed",
            updatedAt: now,
          },
        },
      ],
      hasEarlier: false,
    } as never),
  getThreadRecords: (threadId, _fields, filter) =>
    Effect.succeed({
      runs: filter?.runStatuses?.includes("rolled_back")
        ? [{ id: "run-rewound", status: "rolled_back" }]
        : (filter?.runIds ?? [])
            .filter((id) => id in queuedAttributions)
            .map((id) => ({ id, userMessageId: `message-${id}` })),
      messages: filter?.messageRoles?.includes("assistant")
        ? [
            {
              id: "message-media",
              role: "assistant",
              runId: "run-reply",
              text: mediaRepliesOf[threadId] ?? "",
            },
            ...(threadId === shared
              ? [
                  {
                    id: "message-rewound",
                    role: "assistant",
                    runId: "run-rewound",
                    text: `![shot](${OTHER_SHOT})`,
                  },
                ]
              : []),
          ]
        : (filter?.messageIds ?? []).map((id) => ({ id, createdBy: "agent" })),
    } as never),
  getMessagesById: (threadId, messageIds) =>
    messageIds.some((id) => id === "message-run-unreadable")
      ? Effect.fail(new Orchestrator.OrchestratorProjectionError({ threadId }))
      : Effect.succeed(
          new Map(
            messageIds.map((id) => {
              const collaboratorFork = queuedAttributions[id.replace("message-", "")];
              return [id, { context: collaboratorFork && { collaboratorFork } }];
            }),
          ) as never,
        ),
  // Yields first, as a real dispatch does, so concurrent sends interleave.
  dispatch: (command) =>
    Effect.yieldNow.pipe(
      Effect.andThen(Effect.sync(() => hostDispatches.push(command as OrchestrationV2Command))),
      Effect.as({} as never),
    ),
});
// Sent commands are accepted; a test may file a rejected one here, or fail every read.
export const rejectedReceipts = new Set<string>();
export const failReceipts = { on: false };
const receipts = Layer.mock(CommandReceiptStore.CommandReceiptStoreV2)({
  prepareCommit: () => {
    throw new Error("The collaborator session never writes receipts.");
  },
  getByCommandId: (commandId) =>
    Effect.suspend(() =>
      failReceipts.on
        ? Effect.fail(new CommandReceiptStore.CommandReceiptStoreReadError({ commandId }))
        : Effect.void,
    ).pipe(
      Effect.andThen(
        Effect.sync(() => {
          const accepted = hostDispatches.some((command) => command.commandId === commandId);
          return accepted || rejectedReceipts.has(commandId)
            ? Option.some({ threadId: shared, status: accepted ? "accepted" : "rejected" } as never)
            : Option.none();
        }),
      ),
    ),
});
const auth = Layer.mock(EnvironmentAuth.EnvironmentAuth)({
  createPairingLink: (input) =>
    Effect.sync(() => pairingLabels.push(input?.label ?? "")).pipe(
      Effect.as({ credential: "token" } as never),
    ),
  listSessions: () => Effect.succeed([...pairedSubjects].map((subject) => ({ subject }) as never)),
});
// Waiting messages' files land in a fresh directory.
const config = Layer.effect(
  ServerConfig.ServerConfig,
  Effect.map(
    Effect.flatMap(FileSystem.FileSystem, (fs) =>
      fs.makeTempDirectoryScoped({ prefix: "t3-collaborator-" }),
    ),
    (attachmentsDir) =>
      ({
        attachmentsDir,
        host: "127.0.0.1",
        port: 3773,
        privateNetworkOnly: false,
        devUrl: undefined,
        cwd: "/",
      }) as never as ServerConfig.ServerConfig["Service"],
  ),
);
// The host's git user.name, which the agent reads in shared threads.
export const HOST = "Jordan Lee";
const git = Layer.mock(GitVcsDriver.GitVcsDriver)({
  execute: () => Effect.succeed({ stdout: `${HOST}\n` } as never),
});

// Project events wake the team marks; the team test supplies the queue.
export const projectEvents: { queue?: Queue.Queue<object, Error> } = {};
const events = Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({
  eventLogId: "event-log",
  holdsCursor: () => true,
  latestApplicationSequence: Effect.succeed(0),
  streamApplicationEvents: () =>
    projectEvents.queue ? (Stream.fromQueue(projectEvents.queue) as never) : Stream.never,
});

// Each thread line the server wrote.
export const threadNotices: Array<{ threadId: string; runId: RunId | null; message: string }> = [];
// Agents' message events; the mention test supplies them.
export const agentMessages: { stream: Stream.Stream<OrchestrationV2StoredEvent> } = {
  stream: Stream.never,
};
const eventSink = Layer.mock(EventSink.EventSinkV2)({
  latestSequence: () => Effect.succeed(0),
  stream: (input) =>
    Stream.filter(agentMessages.stream, ({ event }) => event.type === input?.eventType),
  write: ({ events }) =>
    Effect.sync(() => {
      for (const event of events) {
        if (event.type === "turn-item.updated" && event.payload.type === "system_notice") {
          const { runId, message } = event.payload;
          threadNotices.push({ threadId: event.threadId, runId, message });
        }
      }
      return [];
    }),
});

// The threads' one provider instance, which names an agent's mentions.
const providers = Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
  getInstance: (id) =>
    Effect.succeed(
      id === instanceId
        ? ({ instanceId, driverKind: "codex", displayName: "Codex" } as never)
        : undefined,
    ),
});

export const database = it.layer(
  Layer.mergeAll(
    NodeSqliteClient.layer({ filename: ":memory:" }),
    providers,
    NodeCrypto.layer,
    threads,
    projects,
    receipts,
    auth,
    git,
    events,
    eventSink,
    Layer.mergeAll(config, DocumentText.layer).pipe(Layer.provideMerge(NodeServices.layer)),
    ServerSettingsService.layerTest(),
  ),
);
export type Ingress = ReadonlyArray<{ hostname?: string; path?: string; service: string }>;

// A local cloudflared answering on its first metrics port with these ingress rules, or none.
export const tunnelClient = (ingress?: Ingress) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      ingress !== undefined && request.url === "http://127.0.0.1:20241/config"
        ? Effect.succeed(
            HttpClientResponse.fromWeb(request, Response.json({ config: { ingress } })),
          )
        : Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 404 }))),
    ),
  );

export const withService = <A, E, R>(effect: Effect.Effect<A, E, R>, tunnel?: Ingress) =>
  Effect.andThen(
    ensureForkSchema(),
    Effect.provide(effect, CollaboratorShares.layer.pipe(Layer.provide(tunnelClient(tunnel)))),
  );
