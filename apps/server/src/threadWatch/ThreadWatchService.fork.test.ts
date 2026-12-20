// Thread watch over a real fork table and milestone hub, locally and through a faked link.
import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  OrchestratorMcpFailure,
  ThreadChangesResultFork,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import type * as PeerForwarding from "../peer/PeerForwarding.ts";
import type * as PeerLinks from "../peer/PeerLinks.ts";
import { transportFailure } from "../peer/PeerMcpClient.ts";
import { waitForChanges } from "./ThreadChanges.fork.ts";
import {
  at,
  clientScope,
  layerTest,
  lead,
  makeWorld,
  projectId,
  start as startService,
  type World,
  worker,
} from "./ThreadWatch.fork.testkit.ts";
import * as Outbox from "./ThreadWatchOutbox.fork.ts";
import type * as ThreadWatch from "./ThreadWatchService.fork.ts";

const watcher = { kind: "thread", id: lead } satisfies ThreadWatch.Watcher;
const bot = { kind: "client", id: "session:bot" } satisfies ThreadWatch.Watcher;

/** `thread.watch` as rsibot polls it, signed in as that session. */
const poll = (cursor: string | null) =>
  Outbox.eventFork.pipe(
    Effect.flatMap((event) => event.poll({}, { cursor })),
    Effect.provideService(McpInvocationContext.McpInvocationContext, clientScope(bot.id)),
  );

const box = EnvironmentId.make("env:box");
const Wire = Schema.fromJsonString(ThreadChangesResultFork);
const encodeWire = Schema.encodeSync(Wire);
const decodeWire = Schema.decodeSync(Wire);

/**
 * A link to `box`, answered by `there`'s threads as its `t3_thread_changes` would. `state`
 * switches it down, or to an older T3 Code without the tool.
 */
const linkTo = (there: World) => {
  const state = { current: "up" as "up" | "down" | "unsupported" };
  const call = (_scope: unknown, _tool: unknown, target: EnvironmentId, params: never) => {
    const { entries, timeoutMs } = params as {
      entries: Parameters<typeof waitForChanges>[1];
      timeoutMs?: number;
    };
    if (target !== box)
      return Effect.fail(
        new OrchestratorMcpFailure({ code: "invalid_request", message: "Not linked." }),
      );
    if (state.current === "down") return Effect.fail(transportFailure.replyLost);
    if (state.current === "unsupported")
      return Effect.fail(
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Tool 't3_thread_changes' not found",
        }),
      );
    return waitForChanges(
      (id) => there.fake.getThreadShell(id).pipe(Effect.orDie),
      entries,
      timeoutMs ?? 0,
    ).pipe(
      // Over the wire, as the peer client decodes it.
      Effect.map((answers) => decodeWire(encodeWire({ answers }))),
      Effect.provideService(ThreadManagementService.ThreadManagementService, there.fake),
      Effect.provideService(MilestoneHub.MilestoneHub, there.hub),
    );
  };
  return {
    state,
    forwarding: { call } as unknown as PeerForwarding.PeerForwarding["Service"],
    links: {
      get: (target: EnvironmentId) =>
        Effect.succeed(target === box ? Option.some({ label: "Box" }) : Option.none()),
    } as unknown as PeerLinks.PeerLinks["Service"],
  };
};

const start = (world: World, link: ReturnType<typeof linkTo> = linkTo(world)) =>
  startService(world, link);

const drained = (world: World) => Queue.clear(world.sent);

describe("ThreadWatchService", () => {
  {
    it.effect("pings every run end, then a request, without replaying history", () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        world.endRun(worker);
        const { service } = yield* start(world);
        yield* service.watch(watcher, { threadId: worker });
        yield* service.deliverNow;
        assert.deepStrictEqual(yield* drained(world), []);

        for (const ordinal of [2, 3, 4]) {
          world.endRun(worker);
          yield* service.deliverNow;
          const notices = yield* drained(world);
          assert.strictEqual(notices.length, 1);
          assert.include(notices[0]!.text, `run ${ordinal} ended: completed`);
          assert.notInclude(notices[0]!.text, "quiet");
          assert.deepStrictEqual(notices[0]!.dispatchMode, { type: "queue_after_active" });
        }

        world.threads.get(worker)!.requests.push({ id: "request:1", status: "pending" });
        yield* service.deliverNow;
        const [asked] = yield* drained(world);
        assert.include(asked!.text, "t3_pending_request action read, then respond");
        assert.include(asked!.text, "an approval waits for the user");
      }).pipe(Effect.provide(layerTest)),
    );

    it.effect("a busy watcher gets one queued notice with every change", () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        world.busy.add(lead);
        const { service } = yield* start(world);
        yield* service.watch(watcher, { threadId: worker });
        world.endRun(worker);
        yield* service.deliverNow;
        world.endRun(worker, "failed");
        yield* service.deliverNow;
        const queued = world.threads.get(lead)!.runs.filter((run) => run.status === "queued");
        assert.strictEqual(queued.length, 1);
        const [, merged] = yield* drained(world);
        assert.strictEqual(merged!.messageId, queued[0]!.userMessageId);
        assert.include(merged!.text, "run 1 ended: completed");
        assert.include(merged!.text, "run 2 ended: failed");
        assert.strictEqual(merged!.notification?.outcome, "failed");
      }).pipe(Effect.provide(layerTest)),
    );

    it.effect("a crash between queueing and commit, then a run end, still pings it", () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const crash = Effect.fnUntraced(function* () {
          const { service } = yield* start(world);
          world.gates.set(lead, yield* Deferred.make<void>());
          const crashed = yield* Effect.forkChild(service.deliverNow);
          const notice = yield* Queue.take(world.sent);
          yield* Fiber.interrupt(crashed);
          world.gates.delete(lead);
          return notice;
        });
        yield* (yield* start(world)).service.watch(watcher, { threadId: worker });
        world.endRun(worker);
        assert.include((yield* crash()).text, "run 1 ended: completed, settled");

        world.endRun(worker, "failed");
        const pinged = yield* crash();
        assert.include(pinged.text, "run 1 ended: completed;");
        assert.include(pinged.text, "run 2 ended: failed, settled");
        assert.deepStrictEqual(yield* drained(world), []);

        // Nothing changed since: the replay repeats the notice under its id, so it is dropped.
        const { service } = yield* start(world);
        yield* service.deliverNow;
        assert.deepStrictEqual(yield* drained(world), []);
        const replay = world.attempts.at(-1)!;
        assert.strictEqual(replay.commandId, pinged.commandId);
        assert.strictEqual(replay.text, pinged.text);
        yield* service.deliverNow;
        assert.strictEqual(world.attempts.at(-1), replay);
      }).pipe(Effect.provide(layerTest)),
    );

    it.effect("a rejected notice for one watcher does not hold back another", () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const other = ThreadId.make("thread:other");
        world.threads.set(other, { runs: [], requests: [] });
        const { service } = yield* start(world);
        yield* service.watch(watcher, { threadId: worker });
        yield* service.watch({ kind: "thread", id: other }, { threadId: worker });
        world.rejects.add(lead);
        world.endRun(worker);
        yield* service.deliverNow;
        const notices = yield* drained(world);
        assert.deepStrictEqual(
          notices.map((notice) => notice.threadId),
          [other],
        );
      }).pipe(Effect.provide(layerTest)),
    );

    it.effect("a confirmed rejection retries the same batch under a new id", () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const { service } = yield* start(world);
        yield* service.watch(watcher, { threadId: worker });
        world.rejects.add(lead);
        world.endRun(worker);
        yield* service.deliverNow;
        world.rejects.delete(lead);
        // The same id again: the orchestrator replays its rejection.
        yield* service.deliverNow;
        yield* service.deliverNow;
        const notices = yield* drained(world);
        assert.strictEqual(notices.length, 1);
        assert.include(notices[0]!.text, "run 1 ended: completed");
      }).pipe(Effect.provide(layerTest)),
    );

    it.effect("an unwatch during a pass gets nothing after it returns", () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const other = ThreadId.make("thread:other");
        world.threads.set(other, { runs: [], requests: [] });
        const { service } = yield* start(world);
        yield* service.watch(watcher, { threadId: worker });
        const late = { kind: "thread", id: other } satisfies ThreadWatch.Watcher;
        yield* service.watch(late, { threadId: worker });
        world.endRun(worker);
        const gate = yield* Deferred.make<void>();
        world.gates.set(lead, gate);
        const pass = yield* Effect.forkChild(service.deliverNow);
        const held = yield* Queue.take(world.sent);
        assert.strictEqual(held.threadId, lead);
        const unwatched = yield* Effect.forkChild(
          service.unwatch(late, { threadId: worker }).pipe(Effect.andThen(drained(world))),
        );
        yield* Effect.yieldNow;
        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.join(pass);
        yield* Fiber.join(unwatched);
        assert.deepStrictEqual(yield* drained(world), []);
      }).pipe(Effect.provide(layerTest)),
    );

    it.effect("past the cap, the oldest run ends arrive first and none are lost", () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const { service } = yield* start(world);
        yield* service.watch(watcher, { threadId: worker });
        for (let index = 0; index < 52; index++) world.endRun(worker);
        yield* service.deliverNow;
        const [first] = yield* drained(world);
        assert.include(first!.text, "run 1 ended");
        assert.include(first!.text, "run 50 ended");
        assert.notInclude(first!.text, "run 51 ended");
        yield* service.deliverNow;
        const [rest] = yield* drained(world);
        assert.notInclude(first!.text, "settled");
        assert.include(rest!.text, "run 51 ended: completed;");
        assert.include(rest!.text, "run 52 ended: completed, settled");
        assert.notInclude(rest!.text, "run 50 ended");
      }).pipe(Effect.provide(layerTest)),
    );

    it.effect(
      "a run active since before the watch still pings, and no earlier end replays or holds back",
      () =>
        Effect.gen(function* () {
          const world = yield* makeWorld;
          const { service } = yield* start(world);
          world.endRun(worker, "running");
          for (let index = 0; index < 150; index++) world.endRun(worker);
          yield* service.watch(watcher, { threadId: worker });
          for (let index = 0; index < 60; index++) world.endRun(worker);
          const ordinals = Effect.gen(function* () {
            for (let pass = 0; pass < 3; pass++) yield* service.deliverNow;
            return (yield* drained(world)).flatMap((notice) =>
              [...notice.text.matchAll(/run (\d+) ended/g)].map((match) => Number(match[1])),
            );
          });
          assert.deepStrictEqual(
            yield* ordinals,
            Array.from({ length: 60 }, (_, index) => index + 152),
          );

          world.threads.get(worker)!.runs[0]!.status = "completed";
          assert.deepStrictEqual(yield* ordinals, [1]);
        }).pipe(Effect.provide(layerTest)),
    );

    it.effect("a held queued run does not block a newer run's end, and pings once itself", () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const { service } = yield* start(world);
        yield* service.watch(watcher, { threadId: worker });
        const runs = world.threads.get(worker)!.runs;
        world.endRun(worker, "queued");
        world.endRun(worker);
        yield* service.deliverNow;
        const [overtaken] = yield* drained(world);
        assert.include(overtaken!.text, "run 2 ended: completed");

        runs[0]!.status = "completed";
        yield* service.deliverNow;
        const [held] = yield* drained(world);
        assert.include(held!.text, "run 1 ended: completed");
        assert.notInclude(held!.text, "run 2 ended");
        yield* service.deliverNow;
        assert.deepStrictEqual(yield* drained(world), []);
      }).pipe(Effect.provide(layerTest)),
    );

    it.effect("a run a restart cut never settles before its continuation ends", () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const { service } = yield* start(world);
        yield* service.watch(watcher, { threadId: worker });
        world.continuing.add(worker);
        world.endRun(worker, "interrupted");
        yield* service.deliverNow;
        const [cut] = yield* drained(world);
        assert.include(cut!.text, "run 1 ended: interrupted.");

        world.continuing.delete(worker);
        world.endRun(worker);
        yield* service.deliverNow;
        const [done] = yield* drained(world);
        assert.include(done!.text, "run 2 ended: completed, settled");
      }).pipe(Effect.provide(layerTest)),
    );

    it.effect("quiet pings once background work drains, never with a run end", () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const { service } = yield* start(world);
        yield* service.watch(watcher, { threadId: worker });
        const thread = world.threads.get(worker)!;
        thread.background = [{ taskId: "task:sub", kind: "subagent" }];
        world.endRun(worker);
        yield* service.deliverNow;
        const [ended] = yield* drained(world);
        assert.include(ended!.text, "run 1 ended: completed.");
        assert.notInclude(ended!.text, "quiet");
        yield* service.deliverNow;
        assert.deepStrictEqual(yield* drained(world), []);

        thread.background = [];
        yield* service.deliverNow;
        yield* service.deliverNow;
        const quiet = yield* drained(world);
        assert.strictEqual(quiet.length, 1);
        assert.include(quiet[0]!.text, "is quiet: its background work ended");

        world.endRun(worker, "running");
        yield* service.deliverNow;
        assert.deepStrictEqual(yield* drained(world), []);
        thread.runs[1]!.status = "completed";
        yield* service.deliverNow;
        const [idleEnd] = yield* drained(world);
        assert.include(idleEnd!.text, "run 2 ended: completed, settled");
        assert.notInclude(idleEnd!.text, "quiet");
        yield* service.deliverNow;
        assert.deepStrictEqual(yield* drained(world), []);
      }).pipe(Effect.provide(layerTest)),
    );

    it.effect("unwatch stops the pings", () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const { service } = yield* start(world);
        const { watchId } = yield* service.watch(watcher, { threadId: worker });
        assert.deepStrictEqual(yield* service.unwatch(watcher, { watchId }), { removed: true });
        world.endRun(worker);
        yield* service.deliverNow;
        assert.deepStrictEqual(yield* drained(world), []);
        assert.deepStrictEqual((yield* service.list(watcher)).watches, []);
      }).pipe(Effect.provide(layerTest)),
    );

    it.effect("a run end missed while stopped arrives once after a restart", () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const first = yield* start(world);
        yield* first.service.watch(watcher, { threadId: worker });
        yield* first.service.watch(bot, { threadId: worker });
        const { cursor } = yield* poll(null);

        world.endRun(worker, "failed");
        const { service } = yield* start(world);
        yield* service.deliverNow;
        yield* service.deliverNow;
        const notices = yield* drained(world);
        assert.strictEqual(notices.length, 1);
        assert.include(notices[0]!.text, "run 1 ended: failed");
        const page = yield* poll(cursor);
        assert.deepStrictEqual(
          page.events.map(({ data }) => data.change.runOrdinal),
          [1],
        );
      }).pipe(Effect.provide(layerTest)),
    );

    it.effect("a run a watch notice started pings its question once, never its end", () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const { service } = yield* start(world);
        yield* service.watch(watcher, { threadId: worker });
        world.endRun(worker, "running", "message:thread-watch:thread:worker:abc");
        const thread = world.threads.get(worker)!;
        thread.requests.push({ id: "request:1", status: "pending" });
        yield* service.deliverNow;
        const [asked] = yield* drained(world);
        assert.include(asked!.text, "t3_pending_request action read, then respond");
        yield* service.deliverNow;
        assert.deepStrictEqual(yield* drained(world), []);

        thread.requests[0]!.status = "resolved";
        thread.runs[0]!.status = "completed";
        yield* service.deliverNow;
        assert.deepStrictEqual(yield* drained(world), []);
        world.endRun(worker);
        yield* service.deliverNow;
        const [notice] = yield* drained(world);
        assert.include(notice!.text, "run 2 ended");
        assert.notInclude(notice!.text, "run 1 ended");
      }).pipe(Effect.provide(layerTest)),
    );

    it.effect("refuses a thread watching itself or another environment", () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const { service } = yield* start(world);
        const self = yield* service.watch(watcher, { threadId: lead }).pipe(Effect.flip);
        assert.strictEqual(self.code, "invalid_request");
        const remote = yield* service
          .watch(watcher, { threadId: worker, environmentId: EnvironmentId.make("env:other") })
          .pipe(Effect.flip);
        assert.strictEqual(remote.code, "invalid_request");
      }).pipe(Effect.provide(layerTest)),
    );

    it.effect("the follower wakes on the thread's milestone", () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const { service, follow } = yield* start(world);
        yield* Effect.forkChild(follow);
        yield* service.watch(watcher, { threadId: worker });
        const runId = world.endRun(worker);
        yield* world.hub.publish({
          id: `thread.run_settled:${runId}`,
          type: "thread.run_settled",
          occurredAt: DateTime.formatIso(at),
          projectId,
          threadId: worker,
          isSubagentChild: false,
          actor: { type: "agent", id: "claudeAgent" },
          runId,
          outcome: "completed",
        } as never);
        const notice = yield* Queue.take(world.sent);
        assert.include(notice.text, "run 1 ended: completed");
      }).pipe(Effect.provide(layerTest)),
    );
  }
});

describe("ThreadWatchService on a linked environment", () => {
  {
    const remote = { threadId: worker, environmentId: box };

    it.effect("pings its run ends, naming the environment, without replaying history", () =>
      Effect.gen(function* () {
        const here = yield* makeWorld;
        const there = yield* makeWorld;
        there.endRun(worker);
        const { service } = yield* start(here, linkTo(there));
        const watched = yield* service.watch(watcher, remote);
        assert.strictEqual(watched.environmentId, box);
        yield* service.deliverNow;
        assert.deepStrictEqual(yield* drained(here), []);

        there.endRun(worker);
        yield* service.deliverNow;
        const [notice] = yield* drained(here);
        assert.include(notice!.text, "run 2 ended: completed, settled");
        assert.include(notice!.text, `t3_thread_read threadId ${worker} environmentId ${box}`);

        there.threads.get(worker)!.requests.push({ id: "request:1", status: "pending" });
        yield* service.deliverNow;
        const [asked] = yield* drained(here);
        assert.include(asked!.text, `threadId ${worker} environmentId ${box}`);
      }).pipe(Effect.provide(layerTest)),
    );

    it.effect("a dropped link suspends its watches, then delivers what it missed once", () =>
      Effect.gen(function* () {
        const here = yield* makeWorld;
        const there = yield* makeWorld;
        const link = linkTo(there);
        const { service } = yield* start(here, link);
        yield* service.watch(watcher, remote);

        link.state.current = "down";
        there.endRun(worker);
        yield* service.deliverNow;
        assert.deepStrictEqual(yield* drained(here), []);
        const [down] = (yield* service.list(watcher)).watches;
        assert.strictEqual(down!.status, "suspended");
        assert.strictEqual(down!.suspended, "link down");

        link.state.current = "up";
        yield* service.deliverNow;
        yield* service.deliverNow;
        const notices = yield* drained(here);
        assert.strictEqual(notices.length, 1);
        assert.include(notices[0]!.text, "run 1 ended");
        assert.strictEqual((yield* service.list(watcher)).watches[0]!.status, "active");
      }).pipe(Effect.provide(layerTest)),
    );

    it.effect("an older linked environment is refused, and suspends watches already there", () =>
      Effect.gen(function* () {
        const here = yield* makeWorld;
        const there = yield* makeWorld;
        const link = linkTo(there);
        const { service } = yield* start(here, link);
        link.state.current = "unsupported";
        const refused = yield* service.watch(watcher, remote).pipe(Effect.flip);
        assert.strictEqual(refused.code, "invalid_request");
        assert.include(refused.message, "unsupported on Box");

        link.state.current = "up";
        yield* service.watch(watcher, remote);
        link.state.current = "unsupported";
        yield* service.deliverNow;
        const [watch] = (yield* service.list(watcher)).watches;
        assert.strictEqual(watch!.suspended, "unsupported on Box");
      }).pipe(Effect.provide(layerTest)),
    );

    it.effect("a replayed notice does not cancel the notice that took it in", () =>
      Effect.gen(function* () {
        const here = yield* makeWorld;
        const there = yield* makeWorld;
        here.busy.add(lead);
        const { service } = yield* start(here, linkTo(there));
        yield* service.watch(watcher, remote);
        yield* service.watch(watcher, { threadId: worker });

        // The linked notice is queued, then the pass stops before its cursor commits.
        there.endRun(worker);
        here.gates.set(lead, yield* Deferred.make<void>());
        const crashed = yield* Effect.forkChild(service.deliverNow);
        assert.include((yield* Queue.take(here.sent)).text, `linked environment ${box}`);
        yield* Fiber.interrupt(crashed);
        here.gates.delete(lead);

        // A local run end takes the queued notice in; the linked one is then replayed.
        here.endRun(worker, "failed");
        yield* service.deliverNow;
        const queued = here.threads.get(lead)!.runs.filter((run) => run.status === "queued");
        assert.strictEqual(queued.length, 1);
        const merged = (yield* drained(here)).find(
          (notice) => notice.messageId === queued[0]!.userMessageId,
        );
        assert.include(merged!.text, `linked environment ${box}`);
        assert.include(merged!.text, "run 1 ended: failed");
      }).pipe(Effect.provide(layerTest)),
    );

    it.effect("after a restart its follower resumes from the stored cursor", () =>
      Effect.gen(function* () {
        const here = yield* makeWorld;
        const there = yield* makeWorld;
        const link = linkTo(there);
        const first = yield* start(here, link);
        yield* first.service.watch(watcher, remote);
        there.endRun(worker);
        yield* first.service.deliverNow;
        assert.strictEqual((yield* drained(here)).length, 1);

        there.endRun(worker, "failed");
        const { follow } = yield* start(here, link);
        yield* Effect.forkChild(follow);
        const notice = yield* Queue.take(here.sent);
        assert.include(notice.text, "run 2 ended: failed");
        assert.notInclude(notice.text, "run 1 ended");
      }).pipe(Effect.provide(layerTest)),
    );

    it.effect("an outside client's poll gets its run ends once, with the environment", () =>
      Effect.gen(function* () {
        const here = yield* makeWorld;
        const there = yield* makeWorld;
        const { service } = yield* start(here, linkTo(there));
        const { watchId } = yield* service.watch(bot, remote);
        const { cursor } = yield* poll(null);

        // A queued notice a busy coordinator's merged notice replaced never ran.
        there.endRun(worker, "cancelled", "message:thread-watch:thread:lead:superseded");
        // A run a notice started keeps its flag over the link; only thread watchers skip it.
        there.endRun(worker, "completed", "message:thread-watch:thread:lead:abc");
        there.endRun(worker);
        yield* service.deliverNow;
        yield* service.deliverNow;
        const page = yield* poll(cursor);
        assert.deepStrictEqual(
          page.events.map(({ data }) => ({
            ...data,
            change: {
              kind: data.change.kind,
              runOrdinal: data.change.runOrdinal,
              settled: data.change.settled,
              fromWatchNotice: data.change.fromWatchNotice,
            },
          })),
          [
            {
              watchId,
              environmentId: box,
              threadId: worker,
              change: { kind: "run_ended", runOrdinal: 2, settled: false, fromWatchNotice: true },
            },
            {
              watchId,
              environmentId: box,
              threadId: worker,
              change: {
                kind: "run_ended",
                runOrdinal: 3,
                settled: true,
                fromWatchNotice: undefined,
              },
            },
          ],
        );
        assert.deepStrictEqual((yield* poll(page.cursor)).events, []);
        assert.deepStrictEqual(yield* drained(here), []);
      }).pipe(Effect.provide(layerTest)),
    );
  }
});
