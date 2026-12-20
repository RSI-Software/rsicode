// Outside clients' thread watches (thread-watch), end to end: the watch service writes the outbox,
// and the client reads it with the exact `events/poll` request rsibot sends.
import { NodeHttpServer } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import { McpServer } from "effect/ai";
import { HttpBody, HttpClient, HttpRouter } from "effect/http";

import * as SessionStore from "../auth/SessionStore.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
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
  yield* HttpRouter.serve(
    McpHttpServer.layerMcpTransport(
      Layer.mergeAll(
        Layer.effectDiscard(Effect.flatMap(Outbox.eventFork, McpServer.registerEvent)),
        McpHttpServer.toolkitRegistration(
          ThreadWatchToolkitFork,
          ThreadWatchToolkitHandlersLiveFork,
        ),
      ),
    ).pipe(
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
  return { poll, callTool };
});

const layerTest = Layer.merge(layerThreads, NodeHttpServer.layerTest);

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

it.effect("a poll after a restart resumes from its stored cursor", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    const first = yield* world.start;
    const { poll } = yield* serve(world, first.service);
    yield* first.service.watch(bot, { threadId: worker });
    const { cursor } = yield* poll({ cursor: null });

    world.endRun();
    const { service } = yield* world.start;
    yield* service.deliverNow;
    const after = yield* poll({ cursor });
    expect(after.events.map((event) => event.change.runOrdinal)).toEqual([1]);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("retention drops a client's oldest events and the next poll says so", () =>
  Effect.gen(function* () {
    const world = yield* makeWorld;
    const { poll } = yield* serve(world, (yield* world.start).service);
    const sql = yield* SqlClient.SqlClient;
    const event = {
      watchId: "watch:1",
      environmentId: null,
      threadId: worker,
      change: { kind: "quiet", threadId: worker, runId: null, runOrdinal: null, status: "idle" },
    } as const;
    yield* Outbox.append(
      sql,
      bot.id,
      Array.from({ length: Outbox.MAX_ROWS_PER_CLIENT + 1 }, () => event),
    );
    // The oldest event is gone; the poll that passes where it was says so.
    const gap = yield* poll({ cursor: "0", maxEvents: 1 });
    expect(gap).toMatchObject({ events: [], truncated: true, hasMore: true, cursor: "1" });
    const next = yield* poll({ cursor: gap.cursor, maxEvents: 1 });
    expect(next).toMatchObject({ truncated: false, cursor: "2" });
    expect(next.events.length).toBe(1);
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

    // The unwatch rsibot sends once the run it launched ended.
    const unwatched = yield* callTool("t3_thread_unwatch", { watchId });
    expect(unwatched.structuredContent).toEqual({ removed: true });
    expect((yield* service.list(bot)).watches).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
