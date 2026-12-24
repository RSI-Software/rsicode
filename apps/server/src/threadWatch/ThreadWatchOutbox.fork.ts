// Fork-owned (thread-watch): an outside client's watches append what they find here, and the client
// polls, streams, or gets webhooks of it as the `thread.watch` MCP event (SEP-3415). The cursor is
// the row's seq, so it outlives restarts. Retention drops a client's oldest rows and leaves one
// marker row (empty `watch_id`) at the highest dropped seq, which a read past it reports as a gap.
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import {
  ThreadWatchEventFork,
  type ThreadWatchEventFork as WatchEvent,
} from "@t3tools/contracts/threadWatch.fork";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";
import * as Stream from "effect/Stream";
import * as McpSchema from "effect/ai/McpSchema";
import type * as McpServer from "effect/ai/McpServer";

import * as SessionStore from "../auth/SessionStore.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";

const RETENTION_DAYS = 7;
export const MAX_ROWS_PER_CLIENT = 1_000;
const DEFAULT_EVENTS = 100;
const MAX_EVENTS = 1_000;

const encodeEvent = Schema.encodeSync(Schema.fromJsonString(ThreadWatchEventFork));
const decodeEvent = Schema.decodeUnknownSync(Schema.fromJsonString(ThreadWatchEventFork));

/** The outside client a watch or poll belongs to: its session, as webhook subscriptions use. */
export const clientWatcherId = (scope: McpInvocationContext.McpInvocationScope | undefined) =>
  scope?.thread === undefined && scope?.client !== undefined && scope.client.linked !== true
    ? scope.client.sessionId
    : undefined;

/** In memory: wakes one client's streams once its appends commit, coalesced per stream. */
export class OutboxSignal extends Context.Service<
  OutboxSignal,
  {
    readonly notify: (watcherId: string) => Effect.Effect<void>;
    /** A wait for the client's next append; an append before the wait still ends it. */
    readonly subscribe: (
      watcherId: string,
    ) => Effect.Effect<Effect.Effect<void>, never, Scope.Scope>;
  }
>()("t3/threadWatch/ThreadWatchOutbox.fork/OutboxSignal") {}

export const layerSignal = Layer.sync(OutboxSignal, () => {
  const streams = new Map<string, Set<Queue.Queue<void>>>();
  return OutboxSignal.of({
    notify: Effect.fn("OutboxSignal.notify")(function* (watcherId) {
      for (const wake of streams.get(watcherId) ?? []) yield* Queue.offer(wake, undefined);
    }),
    subscribe: Effect.fn("OutboxSignal.subscribe")(function* (watcherId) {
      const wake = yield* Queue.sliding<void>(1);
      const own = streams.get(watcherId) ?? new Set();
      streams.set(watcherId, own.add(wake));
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          own.delete(wake);
          if (own.size === 0) streams.delete(watcherId);
        }),
      );
      return Queue.take(wake);
    }),
  });
});

/** Appends one client's events and prunes its oldest; run inside the cursor's transaction. */
export const append = Effect.fn("ThreadWatchOutbox.append")(function* (
  watcherId: string,
  events: ReadonlyArray<WatchEvent>,
) {
  if (events.length === 0) return;
  const sql = yield* SqlClient.SqlClient;
  const at = DateTime.formatIso(yield* DateTime.now);
  for (const event of events) {
    yield* sql`INSERT INTO fork_thread_watch_outbox (watcher_id, watch_id, payload_json, created_at)
      VALUES (${watcherId}, ${event.watchId}, ${encodeEvent(event)}, ${at})`;
  }
  yield* prune(watcherId);
});

/** Drops a client's rows past retention, leaving the marker; a poll prunes too, as appends stop. */
const prune = Effect.fn("ThreadWatchOutbox.prune")(function* (watcherId: string) {
  const sql = yield* SqlClient.SqlClient;
  const now = yield* DateTime.now;
  const at = DateTime.formatIso(now);
  const cutoff = DateTime.formatIso(DateTime.subtract(now, { days: RETENTION_DAYS }));
  const [old] = yield* sql<{ seq: number | null }>`SELECT MAX(seq) AS seq
    FROM fork_thread_watch_outbox
    WHERE watcher_id = ${watcherId} AND watch_id != '' AND created_at < ${cutoff}`;
  const [over] = yield* sql<{ seq: number }>`SELECT seq FROM fork_thread_watch_outbox
    WHERE watcher_id = ${watcherId} AND watch_id != ''
    ORDER BY seq DESC LIMIT 1 OFFSET ${MAX_ROWS_PER_CLIENT}`;
  const dropThrough = Math.max(old?.seq ?? 0, over?.seq ?? 0);
  if (dropThrough === 0) return;
  yield* sql`DELETE FROM fork_thread_watch_outbox
    WHERE watcher_id = ${watcherId} AND seq <= ${dropThrough}`;
  yield* sql`INSERT INTO fork_thread_watch_outbox (seq, watcher_id, watch_id, payload_json, created_at)
    VALUES (${dropThrough}, ${watcherId}, '', 'null', ${at})`;
});

/** Everything a revoked client left: its watches and its unread events. */
export const dropClient = Effect.fn("ThreadWatchOutbox.dropClient")(function* (watcherId: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.withTransaction(
    Effect.all([
      sql`DELETE FROM fork_thread_watch_outbox WHERE watcher_id = ${watcherId}`,
      sql`DELETE FROM fork_thread_watches WHERE watcher_kind = 'client' AND watcher_id = ${watcherId}`,
    ]),
  );
});

/** Clients with watches or unread events, to follow their sessions after a restart. */
export const storedClients = Effect.fn("ThreadWatchOutbox.storedClients")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ watcher_id: string }>`SELECT watcher_id FROM fork_thread_watches
    WHERE watcher_kind = 'client'
    UNION SELECT watcher_id FROM fork_thread_watch_outbox`;
  return rows.map((row) => row.watcher_id);
});

interface Row {
  readonly seq: number;
  readonly watch_id: string;
  readonly payload_json: string;
  readonly created_at: string;
}

/** "From now": the newest seq any client got, so nothing stored before it is replayed. */
const latestSeq = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [latest] = yield* sql<{ seq: number }>`SELECT seq FROM sqlite_sequence
    WHERE name = 'fork_thread_watch_outbox'`;
  return latest?.seq ?? 0;
});

const parseCursor = (cursor: string) =>
  /^\d+$/.test(cursor)
    ? Effect.succeed(Number(cursor))
    : Effect.fail(new McpSchema.InvalidParams({ message: "Unknown thread.watch cursor" }));

/** Where replay starts: the cursor, or past what is older than `maxAgeMs`, whichever is later. */
const startAfter = Effect.fn("ThreadWatchOutbox.startAfter")(function* (
  watcherId: string,
  cursor: number,
  maxAgeMs: number | undefined,
) {
  if (maxAgeMs === undefined) return cursor;
  const sql = yield* SqlClient.SqlClient;
  const cutoff = DateTime.formatIso(
    DateTime.subtract(yield* DateTime.now, { milliseconds: maxAgeMs }),
  );
  const [old] = yield* sql<{ seq: number | null }>`SELECT MAX(seq) AS seq
    FROM fork_thread_watch_outbox WHERE watcher_id = ${watcherId} AND created_at < ${cutoff}`;
  return Math.max(cursor, old?.seq ?? 0);
});

/**
 * One page after `after`, in order. A retention marker is a page of its own, a gap at its seq, so
 * a poll's `truncated` cursor and a stream's gap cursor are the same place.
 */
const readPage = Effect.fn("ThreadWatchOutbox.readPage")(function* (
  watcherId: string,
  after: number,
  limit: number,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.withTransaction(prune(watcherId));
  const rows = yield* sql<Row>`SELECT seq, watch_id, payload_json, created_at
    FROM fork_thread_watch_outbox WHERE watcher_id = ${watcherId} AND seq > ${after}
    ORDER BY seq LIMIT ${limit + 1}`;
  const markerAt = rows.findIndex((row) => row.watch_id === "");
  const page = rows.slice(0, markerAt === -1 ? limit : Math.min(limit, Math.max(1, markerAt)));
  return {
    items: page.map((row): McpServer.EventStreamItem<WatchEvent> =>
      row.watch_id === ""
        ? { _tag: "Gap", cursor: String(row.seq) }
        : {
            _tag: "Event",
            cursor: String(row.seq),
            eventId: `thread_watch_${row.seq}`,
            timestamp: row.created_at,
            data: decodeEvent(row.payload_json),
          },
    ),
    cursor: page.at(-1)?.seq ?? after,
    hasMore: rows.length > page.length,
  };
});

const read = Effect.fn("ThreadWatchOutbox.read")(function* (
  watcherId: string,
  request: McpServer.EventPollRequest,
) {
  if (request.cursor === null) return { events: [], cursor: String(yield* latestSeq) };
  const page = yield* readPage(
    watcherId,
    yield* startAfter(watcherId, yield* parseCursor(request.cursor), request.maxAgeMs),
    Math.min(request.maxEvents ?? DEFAULT_EVENTS, MAX_EVENTS),
  );
  return {
    events: page.items.flatMap((item) =>
      item._tag === "Event"
        ? [{ eventId: item.eventId, timestamp: item.timestamp, data: item.data }]
        : [],
    ),
    cursor: String(page.cursor),
    truncated: page.items.some((item) => item._tag === "Gap"),
    hasMore: page.hasMore,
  };
});

const watcherOf = Effect.gen(function* () {
  const scope = yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext);
  const watcherId = clientWatcherId(Option.getOrUndefined(scope));
  if (watcherId === undefined) {
    return yield* new McpSchema.Forbidden({
      message: "thread.watch needs an outside client's sign-in",
    });
  }
  return watcherId;
});

/** `thread.watch` for outside clients to poll, stream, or get by webhook. */
const makeEvent = (
  sql: SqlClient.SqlClient,
  signal: OutboxSignal["Service"],
  sessions: Option.Option<SessionStore.SessionStore["Service"]>,
) => {
  // The SQL error stays in the log; an outside client gets a fixed message.
  const withSql = <A, E>(effect: Effect.Effect<A, E | SqlError.SqlError, SqlClient.SqlClient>) =>
    effect.pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.catchIf(SqlError.isSqlError, (error) =>
        Effect.logWarning("thread.watch read failed", error).pipe(
          Effect.andThen(
            Effect.fail(new McpSchema.InternalError({ message: "thread.watch read failed" })),
          ),
        ),
      ),
    );
  return {
    name: "thread.watch",
    description:
      "A thread you watch with t3_thread_watch ended a run, needs input, hit a usage limit, or went quiet. A null cursor starts from now.",
    payload: ThreadWatchEventFork,
    annotations: Context.make(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromThreads),
    poll: Effect.fn("ThreadWatchOutbox.poll")(function* (
      _args: {},
      request: McpServer.EventPollRequest,
    ) {
      return yield* withSql(read(yield* watcherOf, request));
    }),
    stream: Effect.fn("ThreadWatchOutbox.stream")(function* (
      _args: {},
      request: McpServer.EventStreamRequest,
    ) {
      const watcherId = yield* watcherOf;
      // Subscribed before the first read, so an append in between still wakes the stream.
      const woken = yield* signal.subscribe(watcherId);
      const start =
        request.cursor === null
          ? yield* withSql(latestSeq)
          : yield* withSql(
              startAfter(watcherId, yield* parseCursor(request.cursor), request.maxAgeMs),
            );
      let after = start;
      const next = Effect.gen(function* () {
        while (true) {
          const page = yield* withSql(readPage(watcherId, after, MAX_EVENTS));
          after = page.cursor;
          if (page.items.length > 0) return page.items;
          yield* woken;
        }
      });
      // A webhook subscription outlives its request, so it ends the moment the session does.
      const revoked = Option.isNone(sessions)
        ? Effect.never
        : sessions.value.awaitInvalidation(AuthSessionId.make(watcherId)).pipe(
            Effect.ignore,
            Effect.andThen(
              Effect.fail(
                new McpSchema.Forbidden({
                  message: "Access revoked",
                  data: { reason: "Access revoked" },
                }),
              ),
            ),
          );
      return {
        cursor: String(start),
        // One event per chunk, so revocation stops it between any two deliveries.
        items: Stream.fromIterableEffectRepeat(next).pipe(
          Stream.rechunk(1),
          Stream.interruptWhen(revoked),
        ),
      };
    }),
  } satisfies McpServer.EventOptions<Schema.Struct<{}>, typeof ThreadWatchEventFork, never>;
};

export const eventFork = Effect.gen(function* () {
  return makeEvent(
    yield* SqlClient.SqlClient,
    yield* OutboxSignal,
    yield* Effect.serviceOption(SessionStore.SessionStore),
  );
});

/**
 * What McpHttpServer registers beside the milestones, where webhooks are provided. A host without
 * the watch service, as upstream's milestone tests build one, gets none.
 */
export const eventsFork = Effect.gen(function* () {
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  const signal = yield* Effect.serviceOption(OutboxSignal);
  if (Option.isNone(sql) || Option.isNone(signal)) return [];
  return [
    makeEvent(sql.value, signal.value, yield* Effect.serviceOption(SessionStore.SessionStore)),
  ];
});
