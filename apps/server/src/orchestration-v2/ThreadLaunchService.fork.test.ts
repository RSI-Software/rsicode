import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as TaskFolders from "../workspace/TaskFolders.ts";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import * as WorktrunkHookRunner from "../worktrunk/WorktrunkHookRunner.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type { ProviderAdapterV2 } from "@t3tools/provider-core/server/ProviderAdapter";
type ProviderAdapterV2Shape = ProviderAdapterV2["Service"];
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import { makeThreadWorktreeIntegrationsFork } from "./ThreadLaunchService.fork.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import { layerWithRegistry } from "./testkit/ProviderReplayHarness.ts";

const threadId = ThreadId.make("thread-worktree-integrations");
const projectCwd = "/repo/project";
const worktreePath = "/repo/worktrees/feature";

interface Calls {
  readonly createHooks: Array<WorktrunkHookRunner.WorktrunkCreateHooksInput>;
}

const layerTest = Layer.merge(WorktreeSetupTracker.layer, IdAllocator.layer).pipe(
  Layer.provide(NodeCrypto.layerSecureRandom),
);

const integrationLayers = (options: {
  readonly createHooks: WorktrunkHookRunner.WorktrunkHookResult;
  readonly calls: Calls;
}) =>
  Layer.mergeAll(
    Layer.mock(WorktrunkHookRunner.WorktrunkHookRunner)({
      runCreateHooks: (input) =>
        Effect.sync(() => {
          options.calls.createHooks.push(input);
          return options.createHooks;
        }),
    }),
    layerTest,
  );

/** Runs the post-create step for a launch already tracking its checkout stage. */
const integrate = (
  strategy: { readonly type: string; readonly worktrunk?: boolean },
  projectCommands: TaskFolders.ProjectCommands = "permitted",
  checkoutWarning?: string,
) =>
  Effect.gen(function* () {
    const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
    yield* tracker.begin({
      threadId,
      branch: "feature",
      baseRef: "main",
      stages: ["fetch", "checkout", "setup-script", "agent"],
      fiber: null,
    });
    yield* tracker.stageStatus(
      threadId,
      "checkout",
      checkoutWarning ? "warning" : "done",
      checkoutWarning,
    );
    const run = yield* makeThreadWorktreeIntegrationsFork;
    yield* run({ threadId, projectCwd, worktreePath, strategy, projectCommands });
    const snapshot = yield* tracker.get(threadId);
    return snapshot?.stages.find((stage) => stage.id === "checkout");
  });

describe("thread launch worktree integrations (fork)", () => {
  it.effect("runs Worktrunk create hooks for a Worktrunk launch", () => {
    const calls: Calls = { createHooks: [] };
    return integrate({ type: "worktree", worktrunk: true }).pipe(
      Effect.map((checkout) => {
        assert.deepStrictEqual(calls.createHooks, [{ projectCwd, worktreePath }]);
        assert.strictEqual(checkout?.status, "done");
        assert.strictEqual(checkout?.detail, null);
      }),
      Effect.provide(
        integrationLayers({
          createHooks: { status: "completed" },
          calls,
        }),
      ),
    );
  });

  it.effect("adds a hook failure without hiding a skipped repository warning", () => {
    const calls: Calls = { createHooks: [] };
    const warning = "Could not check out tools. Continued without it.";
    return integrate({ type: "worktree", worktrunk: true }, "permitted", warning).pipe(
      Effect.map((checkout) => {
        assert.strictEqual(checkout?.status, "warning");
        assert.strictEqual(checkout?.detail, `${warning} Worktrunk pre-start hook failed: exit 1`);
      }),
      Effect.provide(
        integrationLayers({
          createHooks: {
            status: "failed",
            operation: "pre-start",
            detail: "exit 1",
            exitCode: 1,
            timedOut: false,
          },
          calls,
        }),
      ),
    );
  });

  it.effect("leaves Worktrunk hooks alone for a plain worktree launch", () => {
    const calls: Calls = { createHooks: [] };
    return integrate({ type: "worktree" }).pipe(
      Effect.andThen(integrate({ type: "worktree", worktrunk: true }, "agent-below-full-access")),
      Effect.map((checkout) => {
        assert.deepStrictEqual(calls.createHooks, []);
        assert.strictEqual(checkout?.status, "done");
        assert.strictEqual(checkout?.detail, null);
      }),
      Effect.provide(
        integrationLayers({
          createHooks: { status: "completed" },
          calls,
        }),
      ),
    );
  });

  it.effect("warns when a Worktrunk launch reaches a server without the hook runner", () =>
    integrate({ type: "worktree", worktrunk: true }).pipe(
      Effect.map((checkout) => {
        assert.strictEqual(checkout?.status, "warning");
        assert.strictEqual(checkout?.detail, "Worktrunk hooks unavailable on this server");
      }),
      Effect.provide(layerTest),
    ),
  );
});

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.1-codex",
} as const;

const adapter = {
  instanceId: modelSelection.instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("provider execution is disabled in worktree integration tests"),
} as ProviderAdapterV2Shape;

/** The integration layers over a real orchestrator, so notices reach the stored projection. */
const persistedLayers = (options: Parameters<typeof integrationLayers>[0]) => {
  const orchestrator = layerWithRegistry(
    { name: "thread-worktree-integrations" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: SqlitePersistence.layerMemory, runEffectWorker: false },
  );
  return Layer.mergeAll(
    integrationLayers(options),
    orchestrator,
    ThreadManagement.layer.pipe(
      Layer.provide(orchestrator),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory))),
    ),
  ).pipe(Layer.provide(NodeCrypto.layerSecureRandom));
};

/** Creates the thread, runs the Worktrunk post-create step, and reads back its stored notices. */
const integrateStored = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  yield* threads.dispatch({
    type: "thread.create",
    commandId: CommandId.make("command:create-thread"),
    threadId,
    projectId: ProjectId.make("project:worktree-integrations"),
    title: "Thread",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  yield* integrate({ type: "worktree", worktrunk: true });
  const records = yield* threads.getThreadRecords(threadId, ["turnItems"]);
  return records.turnItems.flatMap((item) => (item.type === "system_notice" ? [item] : []));
});

describe("thread launch worktree integration notices (fork)", () => {
  it.effect("persists a hook failure as a stored thread notice", () => {
    const calls: Calls = { createHooks: [] };
    return integrateStored.pipe(
      Effect.map((notices) => {
        assert.deepStrictEqual(
          notices.map((notice) => ({ runId: notice.runId, message: notice.message })),
          [{ runId: null, message: "Worktrunk pre-start hook failed: exit 1" }],
        );
      }),
      Effect.provide(
        persistedLayers({
          createHooks: {
            status: "failed",
            operation: "pre-start",
            detail: "exit 1",
            exitCode: 1,
            timedOut: false,
          },
          calls,
        }),
      ),
    );
  });
});
