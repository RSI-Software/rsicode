import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import { assert, it } from "@effect/vitest";
import {
  ClaudeSettings,
  CodexSettings,
  EnvironmentId,
  NodeId,
  ProviderSessionId,
  ThreadId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../../config.ts";
import {
  type HelperPressureNotice,
  HelperPressureNotices,
} from "../../mcp/helperPressureNotice.fork.ts";
import { withHelperPressure } from "../../mcp/toolkits/orchestrator/helperPressure.fork.ts";
import * as PortScanner from "../../preview/PortScanner.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as ClaudeAdapter from "./ClaudeAdapter.ts";
import { makeFakeClaudeQueryRunner } from "./ClaudeQueryFake.ts";
import * as CodexAdapter from "./CodexAdapter.ts";
import { CODEX_DEFAULT_INSTANCE_ID } from "./CodexAdapterSupport.ts";
import { makeFakeCodexClient } from "./CodexFakeClient.ts";

const CLAUDE_SETTINGS = Schema.decodeSync(ClaudeSettings)({});
const CODEX_SETTINGS = Schema.decodeSync(CodexSettings)({});
const threadId = ThreadId.make("thread-helper-pressure");
const layerTest = Layer.mergeAll(
  AdapterHarness.testLayer(),
  ServerSettings.layerTest(),
  PortScanner.layerTest,
);
const ROOM: HelperPressureNotice = { text: "Full.", hasRoomElsewhere: true };
const NO_ROOM: HelperPressureNotice = { text: "Full.", hasRoomElsewhere: false };

/** Gives `notice` once per starter, as the real reader does. */
const noticing = (notice: HelperPressureNotice | undefined) => {
  const told = new Set<string>();
  return Effect.provideService(HelperPressureNotices, {
    read: (_threadId, starter) =>
      Effect.sync(() => {
        if (told.has(starter)) return undefined;
        told.add(starter);
        return notice;
      }),
  });
};

const openThread = Effect.fnUntraced(function* (
  adapter: Parameters<typeof AdapterHarness.open>[0],
  model: string,
) {
  const modelSelection = { instanceId: adapter.instanceId, model };
  const runtimePolicy = {
    runtimeMode: "full-access",
    interactionMode: "default",
    cwd: null,
  } satisfies ProviderAdapter.ProviderAdapterRuntimePolicy;
  const harness = yield* AdapterHarness.open(adapter, {
    threadId,
    providerSessionId: ProviderSessionId.make("session-helper-pressure"),
    modelSelection,
    runtimePolicy,
  });
  return yield* harness.ensureThread({ threadId, modelSelection, runtimePolicy });
});

const claudeHooks = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const fake = yield* makeFakeClaudeQueryRunner({});
  const adapter = yield* ClaudeAdapter.makeClaudeAdapter({
    instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
    settings: CLAUDE_SETTINGS,
    environment: {},
    attachmentsDir: yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-helper-pressure-" }),
    fileSystem,
    path: yield* Path.Path,
    random: yield* SecureRandom.SecureRandom,
    idAllocator: yield* IdAllocator.IdAllocatorV2,
    queryRunner: fake.runner,
  });
  yield* (yield* openThread(adapter, "claude-sonnet-4-6")).turn("work");
  const run = (event: "PreToolUse" | "PostToolBatch", input: object) =>
    Effect.promise((signal) =>
      fake.controller.latestOptions()!.hooks![event]![0]!.hooks[0]!(
        { hook_event_name: event, ...input } as HookInput,
        undefined,
        {
          signal,
        },
      ),
    );
  return {
    start: (prompt: string) => run("PreToolUse", { tool_input: { prompt } }),
    endBatch: run("PostToolBatch", {}),
  };
});
const HELD = {
  hookSpecificOutput: {
    hookEventName: "PreToolUse" as const,
    permissionDecision: "deny" as const,
    permissionDecisionReason: "Not started yet. Full. To start it here, make the same call again.",
  },
};

it.effect("holds every Claude start of one batch once, then lets starts through", () =>
  Effect.gen(function* () {
    const { start, endBatch } = yield* claudeHooks;
    assert.deepEqual(yield* start("a"), HELD);
    assert.deepEqual(yield* start("b"), HELD);
    yield* endBatch;
    assert.deepEqual(yield* start("a, reworded"), {});
  }).pipe(noticing(ROOM), Effect.scoped, Effect.provide(layerTest)),
);

it.effect("holds once where Claude Code never reports the batch's end", () =>
  Effect.gen(function* () {
    const { start } = yield* claudeHooks;
    assert.deepEqual(yield* start("a"), HELD);
    assert.deepEqual(yield* start("a"), {});
    assert.deepEqual(yield* start("new"), {});
  }).pipe(noticing(ROOM), Effect.scoped, Effect.provide(layerTest)),
);

it.effect("drops an old hold that the agent never repeated", () =>
  Effect.gen(function* () {
    const { start } = yield* claudeHooks;
    assert.deepEqual(yield* start("a"), HELD);
    yield* TestClock.adjust("1 minute");
    assert.deepEqual(yield* start("a, reworded"), {});
  }).pipe(noticing(ROOM), Effect.scoped, Effect.provide(layerTest)),
);

it.effect("tells Claude without holding the start when nowhere else has room", () =>
  Effect.gen(function* () {
    const { start } = yield* claudeHooks;
    assert.deepEqual(yield* start("a"), {
      hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: "Full." },
    });
    assert.deepEqual(yield* start("b"), {});
  }).pipe(noticing(NO_ROOM), Effect.scoped, Effect.provide(layerTest)),
);

it.effect("adds nothing to a Claude start while the machine is calm", () =>
  Effect.gen(function* () {
    const { start } = yield* claudeHooks;
    assert.deepEqual(yield* start("a"), {});
  }).pipe(noticing(undefined), Effect.scoped, Effect.provide(layerTest)),
);

it.effect("notes the pressure to a Codex parent when its child starts", () =>
  Effect.gen(function* () {
    const injected = yield* Deferred.make<unknown>();
    const fake = yield* makeFakeCodexClient({
      onTurnStart: ({ threadId, turnId, controller }) =>
        Effect.gen(function* () {
          yield* controller.emitSubagentStarted({
            parentThreadId: threadId,
            parentTurnId: turnId,
            childThreadId: "native-child",
          });
          yield* Deferred.await(injected);
          yield* controller.completeTurn({ threadId, turnId });
        }),
      onRequest: (method, params, _controller, fallback) =>
        method === "thread/inject_items"
          ? Deferred.succeed(injected, params).pipe(Effect.as({}))
          : fallback(),
    });
    const adapter = yield* CodexAdapter.createCodexAdapter({
      instanceId: CODEX_DEFAULT_INSTANCE_ID,
      displayName: undefined,
      environment: [],
      enabled: true,
      config: CODEX_SETTINGS,
    }).pipe(
      Effect.provide(
        Layer.merge(
          fake.factoryLayer,
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-helper-pressure-" }),
        ),
      ),
    );
    const thread = yield* openThread(adapter, "gpt-5.4");
    yield* thread.turn("work");
    assert.deepEqual(yield* Deferred.await(injected), {
      threadId: thread.currentProviderThread().nativeThreadRef?.nativeId,
      items: [
        {
          type: "message",
          role: "developer",
          content: [
            { type: "input_text", text: "<host_pressure>Started here. Full.</host_pressure>" },
          ],
        },
      ],
    });
  }).pipe(noticing(ROOM), Effect.scoped, Effect.provide(layerTest)),
);

it.effect("adds the notice to delegate_task only when the agent named no machine", () =>
  Effect.gen(function* () {
    const next = (
      input: Parameters<typeof withHelperPressure>[1],
      notice: HelperPressureNotice | null = ROOM,
    ) =>
      withHelperPressure(threadId, input, Effect.succeed({ next: "Wait." })).pipe(
        noticing(notice ?? undefined),
        Effect.map((result) => result.next),
      );
    assert.equal(yield* next({}), "Started here. Full. Wait.");
    assert.equal(yield* next({}, null), "Wait.");
    assert.equal(yield* next({ target: { environmentId: EnvironmentId.make("env") } }), "Wait.");
    assert.equal(yield* next({ continueTaskId: NodeId.make("task") }), "Wait.");
  }),
);

it.effect("keeps a started task when reading the notice breaks", () =>
  Effect.gen(function* () {
    const result = yield* withHelperPressure(threadId, {}, Effect.succeed({ next: "Wait." }));
    assert.equal(result.next, "Wait.");
  }).pipe(
    Effect.provideService(HelperPressureNotices, { read: () => Effect.die("bad peer data") }),
  ),
);
