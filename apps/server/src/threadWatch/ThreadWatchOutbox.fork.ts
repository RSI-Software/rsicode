// Fork-owned (thread-watch): an outside client's watches append what they find here, and the client
// polls it as the `thread.watch` MCP event (SEP-3415). The cursor is the row's seq, so it outlives
// restarts. Retention drops a client's oldest rows and leaves one marker row (empty `watch_id`) at
// the highest dropped seq, which a poll past it reports as `truncated`.
import { ThreadWatchEventFork, type ThreadWatchEventFork as WatchEvent } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { McpSchema, type McpServer } from "effect/ai";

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

const read = Effect.fn("ThreadWatchOutbox.read")(function* (
  watcherId: string,
  request: McpServer.EventPollRequest,
) {
  const sql = yield* SqlClient.SqlClient;
  // "From now": the newest seq any client got, so nothing stored before it is replayed.
  if (request.cursor === null) {
    const [latest] = yield* sql<{ seq: number }>`SELECT seq FROM sqlite_sequence
      WHERE name = 'fork_thread_watch_outbox'`;
    return { events: [], cursor: String(latest?.seq ?? 0) };
  }
  if (!/^\d+$/.test(request.cursor)) {
    return yield* new McpSchema.InvalidParams({ message: "Unknown thread.watch cursor" });
  }
  const after = Number(request.cursor);
  yield* sql.withTransaction(prune(watcherId));
  const limit = Math.min(request.maxEvents ?? DEFAULT_EVENTS, MAX_EVENTS);
  const rows = yield* sql<Row>`SELECT seq, watch_id, payload_json, created_at
    FROM fork_thread_watch_outbox WHERE watcher_id = ${watcherId} AND seq > ${after}
    ORDER BY seq LIMIT ${limit + 1}`;
  const page = rows.slice(0, limit);
  return {
    events: page
      .filter((row) => row.watch_id !== "")
      .map((row) => ({
        eventId: `thread_watch_${row.seq}`,
        timestamp: row.created_at,
        data: decodeEvent(row.payload_json),
      })),
    cursor: String(page.at(-1)?.seq ?? after),
    truncated: page.some((row) => row.watch_id === ""),
    hasMore: rows.length > limit,
  };
});

/** `thread.watch` for outside clients to poll; McpHttpServer registers it with the tools. */
export const eventFork = Effect.map(SqlClient.SqlClient, (sql) => ({
  name: "thread.watch",
  description:
    "A thread you watch with t3_thread_watch ended a run, needs input, or went quiet. Poll only; a null cursor starts from now.",
  payload: ThreadWatchEventFork,
  annotations: Context.make(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromThreads),
  poll: Effect.fn("ThreadWatchOutbox.poll")(function* (
    _args: {},
    request: McpServer.EventPollRequest,
  ) {
    const scope = yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext);
    const watcherId = clientWatcherId(Option.getOrUndefined(scope));
    if (watcherId === undefined) {
      return yield* new McpSchema.Forbidden({
        message: "thread.watch needs an outside client's sign-in",
      });
    }
    return yield* read(watcherId, request).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      // The SQL error stays in the log; an outside client gets a fixed message.
      Effect.catchTags({
        SqlError: (error) =>
          Effect.logWarning("thread.watch poll failed", error).pipe(
            Effect.andThen(
              Effect.fail(new McpSchema.InternalError({ message: "thread.watch poll failed" })),
            ),
          ),
      }),
    );
  }),
}));
