// Outside clients' thread watches (thread-watch), end to end: the watch service writes the outbox,
// and the client reads it with the exact `events/poll` request rsibot sends.
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Mac from "effect/crypto/Mac";
import * as Base64 from "effect/encoding/Base64";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as SessionStore from "../auth/SessionStore.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpInvocationContextTag from "../mcp/McpInvocationContext.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as McpWebhookTransport from "../mcp/McpWebhookTransport.ts";
import { ThreadWatchToolkitHandlersLiveFork } from "../mcp/toolkits/threadWatch/handlers.fork.ts";
import { ThreadWatchToolkitFork } from "../mcp/toolkits/threadWatch/tools.fork.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import type * as PeerForwarding from "../peer/PeerForwarding.ts";
import type * as PeerLinks from "../peer/PeerLinks.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  clientScope,
  layerTest as layerThreads,
  makeWorld as makeThreads,
  start as startService,
  worker,
} from "./ThreadWatch.fork.testkit.ts";
import * as Outbox from "./ThreadWatchOutbox.fork.ts";
import * as ThreadWatch from "./ThreadWatchService.fork.ts";

const bot = { kind: "client", id: "session:bot" } satisfies ThreadWatch.Watcher;

const scopes: Record<string, McpInvocationContext.McpInvocationScope> = {
  botToken: clientScope(bot.id),
  otherToken: clientScope("session:other"),
};

const makeWorld = Effect.gen(function* () {
  const world = yield* makeThreads;
  const revoked = yield* Deferred.make<void>();
  const followed = yield* Queue.unbounded<string>();
  // Only the session's end is under test; the real store would need the whole auth layer.
  const sessions = Layer.succeed(SessionStore.SessionStore, {
    awaitInvalidation: (sessionId: string) =>
      Queue.offer(followed, sessionId).pipe(Effect.andThen(Deferred.await(revoked))),
  } as unknown as SessionStore.SessionStore["Service"]);
  // Only local targets here; linked followers are covered in ThreadWatchService.fork.test.ts.
  const start = startService(world, {
    forwarding: {} as PeerForwarding.PeerForwarding["Service"],
    links: {} as PeerLinks.PeerLinks["Service"],
  }).pipe(Effect.provide(sessions));
  return { ...world, start, sessions, revoked, followed };
});

type World = Effect.Success<typeof makeWorld>;

/**
 * `/mcp` with the `thread.watch` event and the watch tools, answering rsibot's exact request
 * shape: no initialize or session, the method and name in headers, the protocol in `_meta`.
 */
const serve = Effect.fnUntraced(function* (
  world: World,
  service: ThreadWatch.ThreadWatchServiceFork["Service"],
) {
  // A webhook receiver: each POST lands here and is answered 200.
  const hooks = yield* Queue.unbounded<{
    headers: Record<string, string | undefined>;
    raw: string;
  }>();
  const receiver = HttpRouter.add(
    "POST",
    "/hook",
    Effect.fnUntraced(function* (request: HttpServerRequest.HttpServerRequest) {
      const raw = yield* request.text;
      yield* Queue.offer(hooks, { headers: request.headers, raw });
      const body = JSON.parse(raw) as { type?: string; challenge?: string };
      return HttpServerResponse.text(
        body.type === "verification" ? JSON.stringify({ challenge: body.challenge }) : "",
      );
    }, Effect.orDie),
  );
  yield* HttpRouter.serve(
    Layer.merge(
      McpHttpServer.layerMcpTransport(
        Layer.mergeAll(
          // Registered where the server registers it, beside the milestones and their webhooks.
          McpHttpServer.layerMilestoneEvents,
          McpHttpServer.toolkitRegistration(
            ThreadWatchToolkitFork,
            ThreadWatchToolkitHandlersLiveFork,
          ),
        ),
      ),
      receiver,
    ).pipe(
      Layer.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({ env: { [McpWebhookTransport.ALLOWED_HOSTS_ENV]: "127.0.0.1" } }),
        ),
      ),
      Layer.provide(Layer.mergeAll(NodeCrypto.layerMac, NodeCrypto.layerDigest)),
      Layer.provide(Layer.succeed(ThreadWatch.ThreadWatchServiceFork, service)),
      Layer.provide(Layer.succeed(ThreadManagementService.ThreadManagementService, world.fake)),
      Layer.provide(ServerSettings.layerTest({})),
      Layer.provide(world.sessions),
      Layer.provide(
        Layer.succeed(McpSessionRegistry.McpSessionRegistry, {
          resolve: (presented: string) =>
            Effect.succeed(scopes[presented] as McpInvocationContext.McpThreadInvocationScope),
        } as unknown as McpSessionRegistry.McpSessionRegistry["Service"]),
      ),
    ),
    { disableListenLog: true, disableLogger: true },
  ).pipe(Layer.build);
  const http = yield* HttpClient.HttpClient;
  const post = (method: string, params: Record<string, unknown>, token: string) =>
    http
      .post("/mcp", {
        headers: {
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${token}`,
          "mcp-method": method,
          "mcp-name": params.name as string,
          "mcp-protocol-version": "2026-07-28",
        },
        body: HttpBody.text(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method,
            params: {
              ...params,
              _meta: {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientCapabilities": {
                  extensions: { "io.modelcontextprotocol/events": {} },
                },
                "io.modelcontextprotocol/clientInfo": { name: "rsibot", version: "1.0.0" },
              },
            },
          }),
          "application/json",
        ),
      })
      .pipe(
        Effect.flatMap((response) => response.json),
        Effect.map((body) => (body as { result: Record<string, any> }).result),
      );
  const poll = (request: { cursor: string | null; maxEvents?: number }, token = "botToken") =>
    post("events/poll", { name: "thread.watch", ...request }, token).pipe(
      Effect.map((result) => ({
        cursor: result.cursor as string,
        hasMore: result.hasMore as boolean,
        truncated: result.truncated as boolean,
        events: (result.events as ReadonlyArray<{ data: Record<string, any> }>).map(
          (event) => event.data,
        ),
      })),
    );
  const callTool = (name: string, args: Record<string, unknown>, token = "botToken") =>
    post("tools/call", { name, arguments: args }, token);
  const hookUrl = `${HttpServer.formatAddress((yield* HttpServer.HttpServer).address)}/hook`;
  const subscribe = (secret: string) =>
    post(
      "events/subscribe",
      { name: "thread.watch", delivery: { mode: "webhook", url: hookUrl, secret }, cursor: null },
      "botToken",
    );
  return { poll, callTool, subscribe, hooks };
});

const layerTest = Layer.mergeAll(layerThreads, NodeHttpServer.layerTest, NodeCrypto.layerMac);

it.effect("a client polls each run end once, from now, paged, and only its own", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    const { service } = yield* world.start;
    const { poll } = yield* serve(world, service);
    const { watchId } = yield* service.watch(bot, { threadId: worker });
    world.endRun();
    yield* service.deliverNow;

    // A null cursor is "from now": what is already stored is not replayed.
    const now = yield* poll({ cursor: null });
    expect(now.events).toEqual([]);
    expect(yield* poll({ cursor: now.cursor })).toMatchObject({ events: [], hasMore: false });

    world.endRun();
    world.endRun();
    yield* service.deliverNow;
    yield* service.deliverNow;
    const first = yield* poll({ cursor: now.cursor, maxEvents: 1 });
    expect(first).toMatchObject({ hasMore: true, truncated: false });
    expect(first.events).toEqual([
      {
        watchId,
        environmentId: null,
        threadId: worker,
        change: expect.objectContaining({ kind: "run_ended", runOrdinal: 2, settled: false }),
      },
    ]);
    expect(Number(first.cursor)).toBeGreaterThan(Number(now.cursor));
    const rest = yield* poll({ cursor: first.cursor });
    expect(rest).toMatchObject({ hasMore: false });
    expect(rest.events.map(({ change }) => [change.runOrdinal, change.settled])).toEqual([
      [3, true],
    ]);
    expect((yield* poll({ cursor: rest.cursor })).events).toEqual([]);

    expect((yield* poll({ cursor: "0" }, "otherToken")).events).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

/** `thread.watch`'s push stream as rsibot opens it, over `sql`, one item per pull. */
const openStream = (
  world: World,
  request: { cursor: string | null; maxAgeMs?: number },
  sql?: SqlClient.SqlClient,
) =>
  Effect.gen(function* () {
    const subscription = yield* Outbox.eventFork.pipe(
      Effect.flatMap((event) => event.stream({}, request)),
      Effect.provideService(SqlClient.SqlClient, sql ?? (yield* SqlClient.SqlClient)),
      Effect.provideService(McpInvocationContextTag.McpInvocationContext, clientScope(bot.id)),
      Effect.provide(world.sessions),
    );
    return yield* Stream.toPull(subscription.items);
  });

const settle = Effect.forEach(Array.from({ length: 50 }), () => Effect.yieldNow, {
  discard: true,
});

const quietEvent = {
  watchId: "watch:1",
  environmentId: null,
  threadId: worker,
  change: { kind: "quiet", threadId: worker, runId: null, runOrdinal: null, status: "idle" },
} as const;

it.effect("a stream loses no run end appended between its first read and its wait", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    const { service } = yield* world.start;
    yield* service.watch(bot, { threadId: worker });
    // Appends a run end right after the stream's first read came back empty.
    const sql = yield* SqlClient.SqlClient;
    let raced = false;
    const racing = new Proxy(sql, {
      apply: (target, self, args: [TemplateStringsArray, ...Array<unknown>]) => {
        const statement = Reflect.apply(target, self, args) as Effect.Effect<
          ReadonlyArray<unknown>
        >;
        if (raced || !args[0][0]!.startsWith("SELECT seq, watch_id")) return statement;
        raced = true;
        return Effect.tap(statement, () =>
          Effect.sync(() => world.endRun()).pipe(Effect.andThen(service.deliverNow)),
        );
      },
    });
    const pull = yield* openStream(world, { cursor: null }, racing);
    const first = yield* Effect.forkChild(pull);
    yield* settle;
    expect(raced).toBe(true);
    expect(first.pollUnsafe()).toBeDefined();
    expect(yield* Fiber.join(first)).toMatchObject([
      { _tag: "Event", data: { change: { runOrdinal: 1 } } },
    ]);

    // Appended while it waits: only the signal wakes it.
    const next = yield* Effect.forkChild(pull);
    yield* settle;
    world.endRun();
    yield* service.deliverNow;
    expect(yield* Fiber.join(next)).toMatchObject([
      { _tag: "Event", data: { change: { runOrdinal: 2 } } },
    ]);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("a wake reaches only its client's streams, and an empty append sends none", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    const { service } = yield* world.start;
    const signal = yield* Outbox.OutboxSignal;
    yield* service.watch(bot, { threadId: worker, events: ["needs_input"] });
    const other = yield* Effect.forkChild(Effect.flatten(signal.subscribe("session:other")));
    const mine = yield* Effect.forkChild(Effect.flatten(signal.subscribe(bot.id)));
    yield* settle;
    // A run end this watch does not want appends nothing, so it wakes nothing.
    world.endRun();
    yield* service.deliverNow;
    yield* settle;
    expect(mine.pollUnsafe()).toBeUndefined();

    world.threads.get(worker)!.requests.push({ id: "request:1", status: "pending" });
    yield* service.deliverNow;
    yield* Fiber.join(mine);
    yield* settle;
    expect(other.pollUnsafe()).toBeUndefined();
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("revoking the session stops a stream before its next queued event", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    const { service } = yield* world.start;
    yield* service.watch(bot, { threadId: worker });
    world.endRun();
    world.endRun();
    world.endRun();
    yield* service.deliverNow;
    yield* service.deliverNow;
    yield* service.deliverNow;
    const pull = yield* openStream(world, { cursor: "0" });
    expect(yield* pull).toMatchObject([{ _tag: "Event" }]);
    yield* Deferred.succeed(world.revoked, undefined);
    yield* settle;
    const after = yield* Effect.exit(pull);
    expect(Exit.isFailure(after)).toBe(true);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("poll and stream skip what is older than maxAgeMs", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    yield* world.start;
    yield* Outbox.append(bot.id, [quietEvent]);
    yield* TestClock.adjust("2 minutes");
    yield* Outbox.append(bot.id, [{ ...quietEvent, watchId: "watch:2" }]);
    const polled = yield* Outbox.eventFork.pipe(
      Effect.flatMap((event) => event.poll({}, { cursor: "0", maxAgeMs: 60_000 })),
      Effect.provideService(McpInvocationContextTag.McpInvocationContext, clientScope(bot.id)),
    );
    expect(polled.events.map((event) => event.data.watchId)).toEqual(["watch:2"]);
    const pull = yield* openStream(world, { cursor: "0", maxAgeMs: 60_000 });
    expect(yield* pull).toMatchObject([{ _tag: "Event", data: { watchId: "watch:2" } }]);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

// The Standard Webhooks example secret: base64 of 24 bytes.
const secret = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";

it.effect("a webhook subscriber gets a signed POST for a watched run end", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    const { service } = yield* world.start;
    const { subscribe, hooks } = yield* serve(world, service);
    yield* service.watch(bot, { threadId: worker });
    const subscribed = yield* Effect.forkChild(subscribe(secret));
    const verification = yield* Queue.take(hooks);
    expect(JSON.parse(verification.raw)).toMatchObject({ type: "verification" });
    expect((yield* Fiber.join(subscribed)).error).toBeUndefined();

    world.endRun(worker, "failed");
    yield* service.deliverNow;
    const pushed = yield* Queue.take(hooks);
    expect(JSON.parse(pushed.raw)).toMatchObject({
      name: "thread.watch",
      data: { threadId: worker, change: { kind: "run_ended", status: "failed" } },
    });
    // The Standard Webhooks check a receiver runs: HMAC-SHA256 over id, timestamp and body.
    const mac = yield* Mac.Mac;
    const key = yield* Mac.key(
      Mac.hmacSha256,
      Buffer.from(secret.slice("whsec_".length), "base64"),
    );
    const tag = yield* mac.sign(
      key,
      new TextEncoder().encode(
        `${pushed.headers["webhook-id"]}.${pushed.headers["webhook-timestamp"]}.${pushed.raw}`,
      ),
    );
    expect(pushed.headers["webhook-signature"]?.split(" ")).toContain(`v1,${Base64.encode(tag)}`);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("retention drops a client's oldest and aged events, and the next poll says so", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    const { poll } = yield* serve(world, (yield* world.start).service);
    const event = {
      watchId: "watch:1",
      environmentId: null,
      threadId: worker,
      change: { kind: "quiet", threadId: worker, runId: null, runOrdinal: null, status: "idle" },
    } as const;
    yield* Outbox.append(
      bot.id,
      Array.from({ length: Outbox.MAX_ROWS_PER_CLIENT + 1 }, () => event),
    );
    // The oldest event is gone; the poll that passes where it was says so.
    // The default page ends at the gap, so its cursor is the stream gap's.
    const gap = yield* poll({ cursor: "0" });
    expect(gap).toMatchObject({ events: [], truncated: true, hasMore: true, cursor: "1" });
    const next = yield* poll({ cursor: gap.cursor, maxEvents: 1 });
    expect(next).toMatchObject({ truncated: false, cursor: "2" });
    expect(next.events.length).toBe(1);

    // A stream from the same cursor reports the gap where the poll's `truncated` page ended.
    const streamed = yield* Outbox.eventFork.pipe(
      Effect.flatMap((watch) => watch.stream({}, { cursor: "0" })),
      Effect.provideService(McpInvocationContextTag.McpInvocationContext, clientScope(bot.id)),
    );
    const items = yield* Stream.runCollect(Stream.take(streamed.items, 2));
    expect(items.map((item) => [item._tag, "cursor" in item ? item.cursor : null])).toEqual([
      ["Gap", gap.cursor],
      ["Event", next.cursor],
    ]);

    // Past the age limit with no new appends, the poll itself drops the rest.
    yield* TestClock.adjust("8 days");
    const aged = yield* poll({ cursor: next.cursor });
    expect(aged).toMatchObject({ events: [], truncated: true, hasMore: false, cursor: "1001" });
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("a revoked client's watches and events are deleted, followed from a restart", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    const sql = yield* SqlClient.SqlClient;
    const first = yield* world.start;
    yield* first.service.watch(bot, { threadId: worker });
    world.endRun();
    yield* first.service.deliverNow;
    // The first start already follows the session; only the restart's follow is under test.
    yield* Queue.clear(world.followed);

    const { service, revocations, sessionsEnded } = yield* world.start;
    yield* Effect.forkScoped(revocations);
    expect(yield* Queue.take(world.followed)).toBe(bot.id);

    yield* Deferred.succeed(world.revoked, undefined);
    yield* sessionsEnded;
    expect((yield* service.list(bot)).watches).toEqual([]);
    const left = yield* sql`SELECT seq FROM fork_thread_watch_outbox WHERE watcher_id = ${bot.id}`;
    expect(left).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("an outside client watches with tools/call, then polls the run end", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    const { service } = yield* world.start;
    const { poll, callTool } = yield* serve(world, service);
    const { cursor } = yield* poll({ cursor: null });

    const watched = yield* callTool("t3_thread_watch", {
      threadId: worker,
      events: ["run_ended", "needs_input"],
    });
    expect(watched.isError).not.toBe(true);
    const { watchId } = watched.structuredContent as { watchId: string };
    world.endRun();
    yield* service.deliverNow;
    const { events } = yield* poll({ cursor });
    expect(events).toEqual([
      expect.objectContaining({ watchId, change: expect.objectContaining({ kind: "run_ended" }) }),
    ]);

    // Watching again without `events` widens it to every kind, new ones included.
    const rewatched = yield* callTool("t3_thread_watch", { threadId: worker });
    expect(rewatched.structuredContent).toMatchObject({
      watchId,
      events: ["run_ended", "needs_input", "quiet", "usage_limited"],
    });

    // The unwatch rsibot sends once the run it launched ended.
    const unwatched = yield* callTool("t3_thread_unwatch", { watchId });
    expect(unwatched.structuredContent).toEqual({ removed: true });
    expect((yield* service.list(bot)).watches).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
