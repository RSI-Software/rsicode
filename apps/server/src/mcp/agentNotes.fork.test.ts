import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  type OrchestrationV2StoredEvent,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";

const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.4" };
const environmentId = EnvironmentId.make("env-local");
const lead = ThreadId.make("thread:lead");
const ann = ThreadId.make("thread:ann");
const bob = ThreadId.make("thread:bob");

const scopeOf = (threadId: ThreadId): McpInvocationScope => ({
  environmentId,
  requestNamespace: `provider-session:${threadId}`,
  thread: {
    threadId,
    providerSessionId: `provider-session:${threadId}`,
    providerInstanceId: instanceId,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

/** Every thread is mid-turn; `finishTurn` ends the lead's and returns the prompt that starts next. */
const withBusyThreads = Effect.fn("withBusyThreads")(function* (
  turns: ReadonlyArray<McpToolkitSupport.ScriptedStartedTurn>,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const { sendToThread } = yield* OrchestratorMcpService.OrchestratorMcpService;
  const watch = (predicate: (event: OrchestrationV2StoredEvent["event"]) => boolean) =>
    orchestrator.streamDomainEvents.pipe(
      Stream.filter(predicate),
      Stream.take(1),
      Stream.runDrain,
      Effect.forkScoped,
    );
  const turnRunning = watch(
    (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
  );
  const say = (threadId: ThreadId, text: string) =>
    orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`say:${text}`),
      threadId,
      messageId: MessageId.make(`message:${text}`),
      text,
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "user",
      creationSource: "web",
    });
  for (const threadId of [lead, ann, bob]) {
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId: ProjectId.make("project:notes"),
      title: threadId.slice("thread:".length),
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: yield* checkpointWorkspace("agent-notes"),
      createdBy: "user",
      creationSource: "web",
    });
    const running = yield* turnRunning;
    yield* say(threadId, `work in ${threadId}`);
    yield* Fiber.join(running);
  }
  const queue = Effect.map(orchestrator.getThreadProjection(lead), ({ runs, messages }) =>
    runs
      .filter((run) => run.status === "queued")
      .map((run) => ({
        runId: run.id,
        position: run.queuePosition,
        text: messages.find((message) => message.id === run.userMessageId)!.text,
      })),
  );
  const finishTurn = Effect.gen(function* () {
    const { turn, events } = turns.findLast((entry) => entry.turn.threadId === lead)!;
    const providerTurn = (yield* orchestrator.getThreadProjection(lead)).providerTurns.find(
      (candidate) => candidate.runAttemptId === turn.attemptId,
    )!;
    const settled = yield* watch(
      (event) =>
        event.type === "run.updated" &&
        event.payload.id === turn.runId &&
        event.payload.status === "completed",
    );
    const next = yield* turnRunning;
    yield* Queue.offerAll(events, [
      {
        type: "provider_turn.updated",
        driver,
        providerTurn: { ...providerTurn, status: "completed", completedAt: yield* DateTime.now },
      },
      {
        type: "turn.terminal",
        driver,
        providerThreadId: providerTurn.providerThreadId,
        providerTurnId: providerTurn.id,
        runOrdinal: turn.runOrdinal,
        status: "completed",
        failure: null,
        threadDisposition: "reusable",
      },
    ] satisfies ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>);
    yield* Fiber.join(settled);
    yield* Fiber.join(next);
    return turns.at(-1)!.turn.message.text;
  });
  const send = (from: ThreadId, message: string, options: { readonly mode?: "queue" } = {}) =>
    sendToThread(scopeOf(from), {
      threadId: lead,
      message,
      clientRequestId: `request:${message}`,
      ...options,
    });
  return { orchestrator, send, say, queue, finishTurn };
});

const withTurns = <A, E>(
  test: (
    turns: ReadonlyArray<McpToolkitSupport.ScriptedStartedTurn>,
  ) => Effect.Effect<A, E, Effect.Services<ReturnType<typeof withBusyThreads>>>,
) =>
  Effect.gen(function* () {
    const turns: Array<McpToolkitSupport.ScriptedStartedTurn> = [];
    const adapter = McpToolkitSupport.makeScriptedProviderAdapter({
      ...modelSelection,
      driver,
      cwd: yield* checkpointWorkspace("agent-notes"),
      capabilities: CodexProviderCapabilities,
      turns,
    });
    return yield* test(turns).pipe(
      Effect.provide(
        OrchestratorMcpService.layer.pipe(
          Layer.provideMerge(
            McpToolkitSupport.makeMcpTestBaseLayer({
              runEffectWorker: true,
              adapterRegistry: ProviderAdapterRegistry.layerSingle(adapter),
            }),
          ),
        ),
      ),
    );
  });

it.effect("agents' unmarked notes to a busy thread share one waiting turn", () =>
  withTurns((turns) =>
    Effect.gen(function* () {
      const { orchestrator, send, say, queue, finishTurn } = yield* withBusyThreads(turns);

      const first = yield* send(ann, "tests are green");
      assert.equal(first.delivery, "queued");
      yield* say(lead, "a person's request");
      const [waiting, person] = yield* queue;

      const joins = yield* Effect.all(
        [
          send(bob, "the build broke", { mode: "queue" }),
          send(ann, "tests are red again"),
          send(bob, "the build is fixed"),
        ],
        { concurrency: "unbounded" },
      );
      for (const joined of joins) {
        assert.deepInclude(joined, {
          delivery: "queued",
          status: "queued",
          runId: first.runId,
          messageId: first.messageId,
          joinedWaitingNote: true,
        });
      }
      assert.deepEqual(yield* send(bob, "the build broke", { mode: "queue" }), joins[0]);

      const [notes, ...others] = yield* queue;
      assert.deepEqual(others, [person!]);
      assert.equal(notes!.runId, waiting!.runId);
      const parts = notes!.text.split("\n\n---\n\n");
      assert.lengthOf(parts, 4);
      assert.match(
        parts[0]!,
        /^Several notes, oldest first:\n\nFrom \[ann\]\(t3-thread:\/\/\S+thread:ann\), .+:\n\ntests are green$/,
      );
      for (const [sender, text] of [
        ["bob", "the build broke"],
        ["ann", "tests are red again"],
        ["bob", "the build is fixed"],
      ]) {
        assert.lengthOf(
          parts.filter((part) => part.includes(`From [${sender}](`) && part.endsWith(text!)),
          1,
        );
      }

      const prompt = yield* finishTurn;
      assert.include(prompt, notes!.text);
      assert.notInclude(prompt, "the agent in T3 thread");
      // The turn that reads the notes has started, so a later note waits for the next one.
      const late = yield* send(ann, "one more thing");
      assert.notEqual(late.runId, first.runId);
      assert.isUndefined(late.joinedWaitingNote);
      assert.equal((yield* send(bob, "the build is fixed")).runId, first.runId);
      assert.deepEqual(
        (yield* queue).map(({ text }) => text),
        ["a person's request", "one more thing"],
      );
      // An edited note is the person's own words, so nothing is added to it.
      yield* orchestrator.dispatch({
        type: "queued-run.edit",
        commandId: CommandId.make("edit:late"),
        threadId: lead,
        runId: late.runId!,
        text: "edited by a person",
      });
      assert.isUndefined((yield* send(bob, "after the edit")).joinedWaitingNote);
      assert.deepEqual(
        (yield* queue).map(({ text }) => text),
        ["a person's request", "edited by a person", "after the edit"],
      );
      assert.equal(yield* finishTurn, "a person's request");
    }),
  ),
);

it.effect("a note that lands as the waiting one starts is delivered once", () =>
  withTurns((turns) =>
    Effect.gen(function* () {
      const { send, queue, finishTurn } = yield* withBusyThreads(turns);
      yield* send(ann, "first note");
      const [started, raced] = yield* Effect.all([finishTurn, send(bob, "racing note")], {
        concurrency: "unbounded",
      });
      const waiting = (yield* queue).map(({ text }) => text).join("");
      assert.lengthOf(`${started}${waiting}`.match(/racing note/g) ?? [], 1);
      assert.equal(waiting.includes("racing note"), raced.joinedWaitingNote !== true);
    }),
  ),
);
