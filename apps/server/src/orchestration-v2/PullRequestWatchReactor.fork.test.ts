import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { CommandId, EventId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { PullRequestComment } from "@t3tools/contracts/pullRequest";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { fakePullRequestProvider } from "@t3tools/source-control-testing/fakeSourceControlDriver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as AgentPullRequestEnds from "./AgentPullRequestEnds.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventStore from "./EventStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as PullRequestWatchReactor from "./PullRequestWatchReactor.ts";
import * as RuntimeLayer from "./runtimeLayer.ts";
import * as ProjectionReplay from "../../testkit/ProjectionReplay.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { makePullRequestServiceHarness } from "../../testkit/PullRequestServiceHarness.ts";

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;

const driver = ProviderDriverKind.make("codex");
const orchestrationAdapter = {
  instanceId: modelSelection.instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("sessions are not used by pull request watch tests"),
} as ProviderAdapter.ProviderAdapter["Service"];

const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  ProviderReplayHarness.layerWithRegistry(
    { name: "pr-watch-reactor-fork" },
    ProviderAdapterRegistry.layerFromAdapters([orchestrationAdapter]),
    {
      databaseLayer: layerDatabase,
      runEffectWorker: false,
      settings: { providerInstances: { [modelSelection.instanceId]: { driver, enabled: true } } },
    },
  ),
  ProjectStore.layer.pipe(Layer.provide(layerDatabase)),
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
  ProjectionReplay.layer.pipe(
    Layer.provide(
      Layer.merge(
        EventStore.layerFromOrchestrationEventStore.pipe(
          Layer.provide(RuntimeLayer.layerEventInfrastructure),
        ),
        ProjectionStore.layer,
      ),
    ),
    Layer.provide(layerDatabase),
  ),
  AgentPullRequestEnds.layer,
).pipe(Layer.provide(NodeCrypto.layer));

it.layer(layerTest)("PullRequestWatchReactor (fork)", (it) => {
  it.effect(
    "polls GitHub checks and wakes within 30s when changeRequestEvents returns Stream.empty",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const at = "2026-12-21T12:00:00.000Z";
        const projectId = ProjectId.make("fork-gh-empty-events-project");
        const threadId = ThreadId.make("fork-gh-empty-events-thread");
        const project = {
          id: projectId,
          title: "GitHub empty events",
          workspaceRoot: "/workspace/gh-empty-events",
          defaultModelSelection: null,
          scripts: [],
          createdAt: at,
          updatedAt: at,
          repositoryIdentity: {
            canonicalKey: "github.com/rsi-software/rsi",
            displayName: "rsi-software/rsi",
            provider: SourceControlProviderKind.make("github"),
            locator: {
              source: "git-remote" as const,
              remoteName: "origin",
              remoteUrl: "https://github.com/rsi-software/rsi.git",
            },
          },
        };
        yield* Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
          projects.apply({
            sequence: 0,
            eventId: EventId.make(`seed:${projectId}`),
            aggregateKind: "project",
            aggregateId: projectId,
            occurredAt: at,
            commandId: null,
            causationEventId: null,
            correlationId: null,
            metadata: {},
            type: "project.created",
            payload: {
              projectId,
              title: project.title,
              workspaceRoot: project.workspaceRoot,
              defaultModelSelection: null,
              scripts: [],
              createdAt: at,
              updatedAt: at,
            },
          }),
        );
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`${threadId}-create`),
          threadId,
          projectId,
          title: project.title,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        let status: "pending" | "success" = "pending";
        const provider = fakePullRequestProvider("github", {
          changeRequestEvents: () => Stream.empty,
          getChangeRequest: () =>
            Effect.succeed({
              provider: "github" as const,
              projectId,
              host: "github.com",
              repository: "rsi-software/rsi",
              number: 4531,
              url: "https://github.com/rsi-software/rsi/pull/4531",
              title: "PR #4531",
              body: "",
              state: "open" as const,
              isDraft: false,
              baseBranch: "main",
              headBranch: "feat-4531",
              headSha: "abc1234",
              author: { login: "alice", name: null, avatarUrl: null },
              createdAt: at,
              updatedAt: at,
              mergedAt: null,
              mergedBy: null,
              mergeCommitSha: null,
              closedAt: null,
              mergeability: "mergeable" as const,
              mergeStateStatus: "CLEAN" as const,
              rebaseRequired: false,
              reviewDecision: null,
              reviewers: [],
              reviewRequestLogins: [],
              labels: [],
              checks: [{ name: "ci", status, description: null, url: null }],
              commentsCount: 0,
              commitsCount: 1,
              additions: 1,
              deletions: 0,
              changedFiles: 1,
              viewerPermissions: {
                actions: [],
                comment: true,
                resolve: true,
                verdicts: [],
                requestReviewers: false,
              },
              mergeCapabilities: { merge: true, squash: true, rebase: true },
              baseComparison: "up-to-date" as const,
            }),
          getChangeRequestChecks: () =>
            Effect.succeed({
              state: "open" as const,
              checks: [{ name: "ci", status, description: null, url: null }],
            }),
          getChangeRequestWatchFingerprint: () =>
            Effect.succeed({
              status: `open mergeable abc1234 ${status}`,
              remarks: "0 0 0",
            }),
          getChangeRequestActivity: () =>
            Effect.succeed({
              comments: [] as ReadonlyArray<PullRequestComment>,
              commentCount: 0,
              commentsTruncated: false,
              reviewThreads: [],
              commits: [],
            }),
        });
        const { service } = yield* makePullRequestServiceHarness({
          projects: [project],
          providers: [provider],
        });
        const reactor = yield* PullRequestWatchReactor.makeWithSource(service).pipe(
          Effect.provide(NodeCrypto.layer),
        );
        const summaries = Effect.map(
          orchestrator.getThreadRecords(threadId, ["messages"]),
          ({ messages }) => messages.flatMap((message) => message.notification?.summary ?? []),
        );
        yield* reactor.start();
        yield* TestClock.adjust("5 seconds");
        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`${threadId}-watch-on`),
          threadId,
          host: "github.com",
          repository: "rsi-software/rsi",
          number: 4531,
          watching: true,
          link: { url: "https://github.com/RSI-Software/rsi/pull/4531", source: "agent" },
        });
        yield* worker.drain();
        // Check finishes 2s after watch started (inside the 15s cache TTL and 2m sweep).
        yield* TestClock.adjust("2 seconds");
        status = "success";
        // Single 20s loop must wake within 22s (< 30s), not wait for the 2m sweep at t=120s.
        yield* TestClock.adjust("22 seconds");
        yield* worker.drain();
        assert.deepEqual(yield* summaries, ["#4531: checks passed"]);
      }),
  );
});
