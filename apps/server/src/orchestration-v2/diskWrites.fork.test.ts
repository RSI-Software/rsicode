import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { CommitWindowMsFork } from "./diskWrites.fork.ts";
import * as ProviderCommitBatch from "./ProviderCommitBatch.ts";

const node = (id: string) => ({ type: "node.updated", node: { id, threadId: "thread" } });

it.effect("snapshots arriving within the window share a commit, and a command ends it", () =>
  Effect.gen(function* () {
    const commits: Array<Array<string>> = [];
    const { barrier, consume } = yield* ProviderCommitBatch.make((work) => {
      commits.push([]);
      return work;
    }, true);
    const input = yield* Queue.unbounded<ReturnType<typeof node>>();
    yield* consume(
      Stream.fromQueue(input),
      (event) => Effect.sync(() => void commits.at(-1)?.push(event.node.id)),
      Effect.succeed(false),
    ).pipe(Effect.forkScoped);
    yield* TestClock.adjust(100);

    yield* Queue.offer(input, node("a"));
    yield* TestClock.adjust(0);
    yield* TestClock.adjust(60);
    yield* Queue.offer(input, node("b"));
    yield* TestClock.adjust(39);
    assert.deepEqual(commits, []);
    yield* TestClock.adjust(1);
    assert.deepEqual(commits, [["a", "b"]]);

    yield* Queue.offer(input, node("c"));
    yield* TestClock.adjust(1);
    const command = yield* barrier(Effect.void, ["thread"], "command").pipe(Effect.forkScoped);
    yield* TestClock.adjust(0);
    assert.deepEqual(commits, [["a", "b"], ["c"]]);
    yield* Fiber.join(command);
  }).pipe(Effect.provideService(CommitWindowMsFork, 100)),
);
