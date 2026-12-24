import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CommandId, EventId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Stream from "effect/Stream";
import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import { ClaudeProviderCapabilities } from "./Adapters/ClaudeAdapterSupport.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import { EventSinkV2 } from "./EventSink.ts";
import { headlessRuntime } from "./headless.fork.ts";
import { OrchestratorV2 } from "./Orchestrator.ts";
import { planProjectCommand } from "./ProjectCommands.ts";
import { ProjectionStoreV2 } from "./ProjectionStore.ts";
import { ThreadManagementService } from "./ThreadManagementService.ts";

class OtherStore extends Context.Service<OtherStore, ProjectionStoreV2["Service"]>()(
  "t3/orchestration-v2/headless.fork.test/OtherStore",
) {}

it.live(
  "delivers a peer turn in an isolated cwd, then recovers it before the worker restarts",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "rsi-headless-" });
      const projectId = ProjectId.make("project:headless");
      const lead = ThreadId.make("lead");
      const peer = ThreadId.make("peer");
      const instanceId = ProviderInstanceId.make("codex");
      const modelSelection = { instanceId, model: "codex-test" };
      const turns: Array<McpToolkitSupport.ScriptedStartedTurn> = [];
      const leadSelection = {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-test",
      };
      const observed: string[] = [];
      const runtime = () =>
        headlessRuntime({
          directory,
          adapters: Effect.sync(() =>
            [modelSelection, leadSelection].map((selection) => {
              const provider = McpToolkitSupport.makeScriptedProviderAdapter({
                ...selection,
                driver: ProviderDriverKind.make(selection.instanceId),
                cwd: directory,
                capabilities:
                  selection === modelSelection
                    ? CodexProviderCapabilities
                    : ClaudeProviderCapabilities,
                turns,
              });
              return {
                ...provider,
                openSession: (input: Parameters<typeof provider.openSession>[0]) => {
                  assert.equal(input.runtimePolicy.runtimeMode, "approval-required");
                  observed.push(input.runtimePolicy.cwd!);
                  return provider.openSession(input);
                },
              };
            }),
          ),
        });
      const sibling = Layer.effect(OtherStore, Effect.service(ProjectionStoreV2)).pipe(
        Layer.provide(
          headlessRuntime({
            directory: yield* fs.makeTempDirectoryScoped({ prefix: "rsi-sibling-" }),
            adapters: Effect.succeed([]),
          }),
        ),
      );
      const message = {
        projectId,
        commandId: CommandId.make("send"),
        messageId: MessageId.make("message"),
        threadId: peer,
        senderThreadId: lead,
        text: "Review the plan",
        attachments: [],
        mode: "queue",
        createdBy: "agent",
        creationSource: "mcp",
      } as const;
      const runningAfter = (orchestrator: OrchestratorV2["Service"], after: number) =>
        orchestrator.streamDomainEventsFrom(after).pipe(
          Stream.filter(
            (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
          ),
          Stream.take(1),
          Stream.runDrain,
        );
      const runId = yield* Effect.gen(function* () {
        const orchestrator = yield* OrchestratorV2;
        const sink = yield* EventSinkV2;
        const management = yield* ThreadManagementService;
        const now = yield* DateTime.now;
        const commandId = CommandId.make("create-project");
        const planned = planProjectCommand({
          command: {
            type: "project.create",
            commandId,
            projectId,
            title: "Space",
            workspaceRoot: directory,
          },
          state: { project: undefined, workspaceOwner: undefined },
          eventId: EventId.make("space-created"),
          now,
        });
        if (planned._tag === "Failure") return yield* planned.failure;
        yield* sink.commitProjectCommand({
          commandId,
          projectId,
          commandType: "project.create",
          event: planned.success,
          acceptedAt: now,
        });
        const create = (threadId: ThreadId, worktreePath: string | null) =>
          orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("create-" + threadId),
            projectId,
            threadId,
            title: threadId,
            modelSelection: threadId === lead ? leadSelection : modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath,
            createdBy: "user",
            creationSource: "web",
          });
        const denied = yield* Effect.flip(create(ThreadId.make("unsafe"), directory));
        assert.equal(denied._tag, "OrchestratorCommandRejectedError");
        yield* create(lead, null);
        yield* create(peer, null);
        assert.isNull(yield* (yield* OtherStore).findThread(peer));
        const update = yield* Effect.flip(
          management.dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make("unsafe-update"),
            threadId: peer,
            worktreePath: directory,
          }),
        );
        assert.equal(update._tag, "OrchestratorCommandRejectedError");
        const after = yield* sink.latestSequence();
        const receipt = yield* management.sendToThread(message);
        yield* runningAfter(orchestrator, after);
        assert.lengthOf(turns, 1);
        assert.equal(turns[0]!.turn.threadId, peer);
        assert.lengthOf(observed, 1);
        assert.notEqual(observed[0], directory);
        assert.deepEqual(yield* fs.readDirectory(observed[0]!), []);
        return receipt.run.id;
      }).pipe(Effect.provide(Layer.merge(runtime(), sibling)));
      assert.isFalse(yield* fs.exists(observed[0]!));
      yield* Effect.gen(function* () {
        const store = yield* ProjectionStoreV2;
        const recovered = yield* store.getRun(peer, runId);
        assert.equal(recovered?.status, "cancelled");
        const management = yield* ThreadManagementService;
        const replay = yield* management.sendToThread(message);
        assert.equal(replay.run.id, runId);
        const sink = yield* EventSinkV2;
        const orchestrator = yield* OrchestratorV2;
        const after = yield* sink.latestSequence();
        yield* management.sendToThread({
          ...message,
          commandId: CommandId.make("reply"),
          messageId: MessageId.make("reply-message"),
          threadId: lead,
          senderThreadId: peer,
          text: "Looks good",
        });
        yield* runningAfter(orchestrator, after);
        assert.deepEqual(
          turns.map(({ turn }) => turn.threadId),
          [peer, lead],
        );
        assert.notEqual(observed[0], observed[1]);
      }).pipe(Effect.provide(runtime()));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
