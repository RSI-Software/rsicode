import { assert, it } from "@effect/vitest";
import { CommandId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestrationV2Command } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as Orchestrator from "./Orchestrator.ts";
import type { ProviderAdapter } from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import { layerWithRegistry } from "../../testkit/ProviderReplayHarness.ts";

// Fork: Reset order dispatches `thread.active.reorder` with a null key, which
// returns the thread to automatic ordering.

const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex");
const adapter: ProviderAdapter["Service"] = {
  instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("active-order tests start no session"),
};
const layer = layerWithRegistry(
  { name: "active-order-reset-fork" },
  ProviderAdapterRegistry.layerFromAdapters([adapter]),
  { runEffectWorker: false },
);

const createThread = (threadId: ThreadId) =>
  Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
    orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId: ProjectId.make("active-order-project"),
      title: "Active order",
      modelSelection: { instanceId, model: "test-model" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    }),
  );

const decodeCommand = Schema.decodeSync(OrchestrationV2Command);

it.layer(layer)("active thread ordering reset (fork)", (it) => {
  it("accepts a null key on the wire", () => {
    const command = decodeCommand({
      type: "thread.active.reorder",
      commandId: "active-order-wire",
      threadId: "active-order-wire",
      orderKey: null,
    });
    assert.deepInclude(command, { type: "thread.active.reorder", orderKey: null });
  });

  it.effect("clears the manual slot on a null reorder without touching updatedAt", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("active-order-reset");
      yield* createThread(threadId);
      yield* orchestrator.dispatch({
        type: "thread.active.reorder",
        commandId: CommandId.make("active-order-place"),
        threadId,
        orderKey: "m",
      });
      const placed = (yield* orchestrator.getThreadProjection(threadId)).thread;
      assert.equal(placed.activeOrderKey, "m");

      yield* orchestrator.dispatch({
        type: "thread.active.reorder",
        commandId: CommandId.make("active-order-reset"),
        threadId,
        orderKey: null,
      });
      const reset = (yield* orchestrator.getThreadProjection(threadId)).thread;
      assert.isNull(reset.activeOrderKey);
      assert.isTrue(DateTime.Equivalence(reset.updatedAt, placed.updatedAt));
    }),
  );

  it.effect("rejects a null reorder on a settled thread", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("active-order-settled");
      yield* createThread(threadId);
      yield* orchestrator.dispatch({
        type: "thread.settle",
        commandId: CommandId.make("active-order-settle"),
        threadId,
      });
      const error = yield* orchestrator
        .dispatch({
          type: "thread.active.reorder",
          commandId: CommandId.make("active-order-settled-reset"),
          threadId,
          orderKey: null,
        })
        .pipe(Effect.flip);
      assert.instanceOf(error, Orchestrator.OrchestratorDispatchError);
    }),
  );
});
