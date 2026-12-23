import { assert, it } from "@effect/vitest";
import type { OrchestrationV2ProviderTurn } from "@t3tools/contracts";
import type { ProviderAdapterEvent } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import * as TestClock from "effect/testing/TestClock";

import { Provider, Story, Thread } from "../../testkit/story/Story.ts";
import { CommitWindowMsFork, joinsCommitWindowFork } from "./diskWrites.fork.ts";
import * as ProviderCommitBatch from "./ProviderCommitBatch.ts";

type Event = { readonly type: string; readonly node: { id: string; threadId: string } };
const counters = (id: string, tokens: number) =>
  ({
    type: "provider_turn.updated",
    node: { id: `${id}:${tokens}`, threadId: "thread" },
    providerTurn: { id },
  }) as Event;
const node = (id: string, threadId = "thread", text = ""): Event =>
  Object.assign({ type: "node.updated", node: { id, threadId } }, { text });
const control = (id: string): Event => ({ type: "approval", node: { id, threadId: "thread" } });

/** The commits so far, and the writes that ran outside one, each as its events' ids. */
const recordCommits = Effect.gen(function* () {
  const commits: Array<Array<string>> = [];
  let open: Array<string> | undefined;
  const { barrier, consume } = yield* ProviderCommitBatch.make(
    (work) =>
      Effect.suspend(() => {
        commits.push((open = []));
        return work;
      }).pipe(Effect.ensuring(Effect.sync(() => (open = undefined)))),
    true,
  );
  const stream = Effect.gen(function* () {
    const input = yield* Queue.unbounded<Event, Cause.Done>();
    yield* consume(
      Stream.fromQueue(input),
      (event) =>
        Effect.sync(() => {
          if (open === undefined) commits.push([event.node.id]);
          else open.push(event.node.id);
        }),
      Effect.succeed(false),
      Effect.succeed(true),
      { threadId: "thread", delegated: false },
    ).pipe(Effect.forkScoped);
    return input;
  });
  const settle = (ms: number) =>
    TestClock.adjust(0).pipe(
      Effect.andThen(TestClock.adjust(ms)),
      Effect.andThen(TestClock.adjust(0)),
    );
  return { commits, barrier, stream, settle };
});

const withWindow = Effect.provideService(CommitWindowMsFork, 100);

it.effect("snapshots share a commit 100 ms after the oldest, on a server that sat idle", () =>
  Effect.gen(function* () {
    const { commits, stream, settle } = yield* recordCommits;
    const input = yield* stream;
    // Not a multiple of the window, so a wait that ran while idle would end early.
    yield* settle(1_030);
    yield* Queue.offer(input, node("a"));
    yield* settle(60);
    yield* Queue.offer(input, node("b"));
    yield* settle(39);
    assert.deepEqual(commits, []);
    yield* settle(1);
    assert.deepEqual(commits, [["a", "b"]]);
  }).pipe(withWindow),
);

it.effect(
  "a turn's token counters share the commit without ending the wait or replacing each other",
  () =>
    Effect.gen(function* () {
      const { commits, stream, settle } = yield* recordCommits;
      const input = yield* stream;
      yield* Queue.offerAll(input, [node("a"), counters("turn", 1), counters("turn", 2)]);
      yield* settle(99);
      assert.deepEqual(commits, []);
      yield* settle(1);
      assert.deepEqual(commits, [["a", "turn:1", "turn:2"]]);
    }).pipe(withWindow),
);

it("a turn's start and end commit alone, since starting takes the lock a waiting command holds", () => {
  const joins = (status: string, stored: string | null) =>
    joinsCommitWindowFork(
      {
        type: "provider_turn.updated",
        providerTurn: { id: "turn", status, tokenUsage: {} },
      } as unknown as ProviderAdapterEvent,
      stored === null ? null : ({ id: "turn", status: stored } as OrchestrationV2ProviderTurn),
      new Map(),
    );
  assert.isFalse(joins("running", null));
  assert.isFalse(joins("running", "pending"));
  assert.isFalse(joins("completed", "running"));
  assert.isTrue(joins("running", "running"));
});

it.effect.each(["command", "write", "approval", "end", "events", "bytes"] as const)(
  "commits at once for work that cannot wait (%s), and the next snapshot waits in full",
  (urgent) =>
    Effect.gen(function* () {
      const { commits, barrier, stream, settle } = yield* recordCommits;
      const input = yield* stream;
      const other = yield* stream;
      yield* Queue.offer(input, node("a"));
      yield* settle(1);
      assert.deepEqual(commits, []);
      const write = yield* (
        urgent === "command" || urgent === "write"
          ? barrier(Effect.void, ["thread"], urgent === "command" ? "command" : "background")
          : urgent === "approval"
            ? Queue.offer(input, control("approval"))
            : urgent === "end"
              ? Queue.end(input)
              : urgent === "events"
                ? Queue.offerAll(
                    input,
                    Array.from({ length: 63 }, (_, i) => node(`${i}`)),
                  )
                : Queue.offer(input, node("large", "thread", "x".repeat(1024 * 1024)))
      ).pipe(Effect.forkScoped);
      yield* settle(0);
      yield* Fiber.join(write);
      assert.deepEqual(commits[0]?.slice(0, 1), ["a"]);

      const before = commits.length;
      // A command with nothing queued ahead of it must not shorten anyone's wait.
      yield* barrier(Effect.void, ["idle"], "command");
      yield* Queue.offer(other, node("later", "other"));
      yield* settle(98);
      yield* barrier(Effect.void, ["idle"], "command");
      yield* settle(0);
      assert.isFalse(commits.flat().includes("later"));
      yield* settle(2);
      assert.isTrue(commits.flat().includes("later"));
      assert.isAtLeast(commits.length, before + 1);
    }).pipe(withWindow),
);

it.effect("a clock set back while a snapshot waits does not hold it longer", () =>
  Effect.gen(function* () {
    const { commits, barrier, stream, settle } = yield* recordCommits;
    const input = yield* stream;
    yield* settle(20_000);
    yield* Queue.offer(input, node("a"));
    yield* settle(1);
    yield* TestClock.setTime(10_000);
    // Wakes the wait without queueing a newer snapshot, whose own deadline would hide the step.
    yield* barrier(Effect.void, ["idle"], "command");
    yield* settle(100);
    assert.deepEqual(commits, [["a"]]);
  }).pipe(withWindow),
);

// Fails if a sync drops the hook in RunExecutionService.
it.effect("a run's tool steps share a commit, and a command finishes while its turn starts", () =>
  Effect.gen(function* () {
    const thread = Thread.ref("commit-window");
    const commits: Array<Tracer.Span> = [];
    const tracer = Tracer.make({
      span(options) {
        const span = new Tracer.NativeSpan(options);
        if (span.name === "orchestrationV2.EventSink.providerBatch") commits.push(span);
        return span;
      },
    });
    const step = (id: string) =>
      Story.emit(Provider.noWait(Provider.commandItem(thread, { id, command: "ls" })));
    yield* Story.make({ name: "commit-window" })(
      Story.when(Thread.create(thread)),
      Story.when(Thread.send(thread, "go")),
      Story.call(Provider.startTurn, { threadId: thread }),
      Story.succeed(Provider.startTurn),
      Story.emit(Provider.noWait(Provider.turnRunning(thread))),
      Story.when(Thread.updateMetadata(thread, { branch: "feature" })),
      Story.runs(thread, ["running"]),
      step("first"),
      step("second"),
      Story.advance("100 millis"),
      Story.emit(Provider.turnCompleted(thread)),
    ).pipe(Effect.withTracer(tracer));
    assert.deepEqual(
      commits.map((span) => span.attributes.get("orchestration_v2.batch_writes")),
      [2],
    );
  }).pipe(withWindow),
);
