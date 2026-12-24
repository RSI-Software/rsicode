import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Fork-owned columns, added after the upstream migration sequence has run. A numbered fork
 * migration would collide with the next upstream release, so this idempotent pass checks each
 * column with `PRAGMA table_info` and adds it when missing, whatever the migration table says.
 */
const FORK_COLUMNS: ReadonlyArray<{
  readonly table: string;
  readonly column: string;
  readonly definition: string;
}> = [
  { table: "fork_collaborator_messages", column: "mentions_json", definition: "TEXT" },
  { table: "fork_colleague_outbox", column: "mentions_json", definition: "TEXT" },
  // A stopped collaborator share's thread shell, frozen when sharing stopped; null while live.
  { table: "fork_colleague_shares", column: "frozen_shell_json", definition: "TEXT" },
  // What a live share's collaborator messages may do: `send`, or `approve` to wait for the host.
  { table: "fork_colleague_shares", column: "access", definition: "TEXT" },
  // `dismissed` once the host dismisses a collaborator's message, `granted` once it grants an ask
  // for access; null while it waits.
  { table: "fork_collaborator_messages", column: "outcome", definition: "TEXT" },
  // 1 when the collaborator chose "Ask the agent"; null sends it to be judged like any line.
  { table: "fork_collaborator_messages", column: "force_reply", definition: "INTEGER" },
  // `send` when the row asks the host for that access instead of carrying a message.
  { table: "fork_collaborator_messages", column: "asks_access", definition: "TEXT" },
  // A waiting message's files, stored as its thread's; null for text only or once dismissed.
  { table: "fork_collaborator_messages", column: "attachments_json", definition: "TEXT" },
  // An offline colleague's queued message's files, stored on this server; null for text only.
  { table: "fork_colleague_outbox", column: "attachments_json", definition: "TEXT" },
  // Until when one sender holds a queued message to deliver it; null while no one does.
  { table: "fork_colleague_outbox", column: "claimed_until", definition: "TEXT" },
  // The GitHub login a saved colleague linked, for their picture; null when they linked none.
  { table: "fork_colleagues", column: "github_login", definition: "TEXT" },
  // The machine a colleague invite saved first; only it saves with the invite again.
  { table: "fork_colleague_invites", column: "environment_id", definition: "TEXT" },
  // The subject a colleague machine's grant names this side by there; null for older rows.
  { table: "fork_colleagues", column: "their_subject", definition: "TEXT" },
  // 1 when the user's agent queued it, so it goes out as theirs; null for the user's own.
  { table: "fork_colleague_outbox", column: "agent", definition: "INTEGER" },
  // 1 when the row leaves the thread instead of sending its text; null for a message.
  { table: "fork_colleague_outbox", column: "leave", definition: "INTEGER" },
  // When their last app session here closed; null until one has.
  { table: "fork_colleagues", column: "last_seen_at", definition: "TEXT" },
  // The person a removed machine went with; null when only the grant it held here was revoked.
  { table: "fork_colleague_removed_machines", column: "subject", definition: "TEXT" },
];

// Saved colleagues (colleague-collab), one row per machine: a subject repeats for each machine of
// one person. Each machine's grant for this server lives in the secret store under `secret_name`;
// shares stay in `fork_colleague_shares` under `subject`.
const colleaguesTable = (name: string) => `CREATE TABLE IF NOT EXISTS ${name} (
    environment_id TEXT PRIMARY KEY,
    subject TEXT NOT NULL,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    secret_name TEXT NOT NULL,
    saved_at TEXT NOT NULL,
    grant_session_id TEXT,
    github_login TEXT,
    their_subject TEXT,
    last_seen_at TEXT
  )`;

/**
 * Fork-owned tables, created idempotently after the upstream migrations for
 * the same reason as the columns above. They report nothing: a fresh database
 * and an upgraded one both simply have them afterwards.
 */
const FORK_TABLES = [
  `CREATE TABLE IF NOT EXISTS fork_person_mention_reads (
    recipient_subject TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    PRIMARY KEY (recipient_subject, thread_id, message_id)
  )`,
  // An agent's mention of a thread participant, at the reply that names them.
  `CREATE TABLE IF NOT EXISTS fork_agent_mentions (
    recipient_subject TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    provider_instance_id TEXT NOT NULL,
    driver TEXT NOT NULL,
    sender_name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    read_at TEXT,
    PRIMARY KEY (recipient_subject, thread_id, message_id)
  )`,
  `CREATE INDEX IF NOT EXISTS fork_person_mention_messages_idx
    ON orchestration_v2_projection_messages (created_at)
    WHERE role = 'user' AND instr(payload_json, '"person-fork"') > 0`,
  // Threads shared with a collaborator's pairing subject for the colleague-collab domain.
  `CREATE TABLE IF NOT EXISTS fork_colleague_shares (
    subject TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    colleague_name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (subject, thread_id)
  )`,
  colleaguesTable("fork_colleagues"),
  // Colleagues removed as a person (colleague-collab): nothing saves under the subject again.
  `CREATE TABLE IF NOT EXISTS fork_colleague_removals (
    subject TEXT PRIMARY KEY,
    removed_at TEXT NOT NULL
  )`,
  // Their machines (colleague-collab): none comes back through another of my machines.
  `CREATE TABLE IF NOT EXISTS fork_colleague_removed_machines (
    environment_id TEXT PRIMARY KEY,
    removed_at TEXT NOT NULL
  )`,
  // Colleague invites a link carries (colleague-collab), by token digest; a save binds one.
  `CREATE TABLE IF NOT EXISTS fork_colleague_invites (
    token_hash TEXT PRIMARY KEY,
    subject TEXT NOT NULL,
    name TEXT NOT NULL,
    expires_at TEXT NOT NULL
  )`,
  // Grants a colleague invite gave (colleague-collab), until the sweep settles the accept.
  `CREATE TABLE IF NOT EXISTS fork_colleague_grants (
    session_id TEXT PRIMARY KEY,
    environment_id TEXT NOT NULL,
    issued_at TEXT NOT NULL
  )`,
  // Collaborator messages waiting for the host to send or dismiss them (colleague-collab).
  `CREATE TABLE IF NOT EXISTS fork_collaborator_messages (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    subject TEXT NOT NULL,
    collaborator_name TEXT NOT NULL,
    text TEXT NOT NULL,
    submitted_at TEXT NOT NULL
  )`,
  // Messages for an offline colleague's thread (colleague-collab), in insertion order.
  `CREATE TABLE IF NOT EXISTS fork_colleague_outbox (
    id TEXT PRIMARY KEY,
    environment_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    text TEXT NOT NULL,
    queued_at TEXT NOT NULL
  )`,
  // A caller's watch on a thread (thread-watch); the cursor is what it was already told.
  `CREATE TABLE IF NOT EXISTS fork_thread_watches (
    id TEXT PRIMARY KEY,
    watcher_kind TEXT NOT NULL,
    watcher_id TEXT NOT NULL,
    target_environment_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    events_json TEXT NOT NULL,
    cursor_json TEXT NOT NULL,
    suspended TEXT,
    attempt INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (watcher_kind, watcher_id, target_environment_id, thread_id)
  )`,
  // What an outside client's watches found, until it polls the `thread.watch` event (thread-watch).
  `CREATE TABLE IF NOT EXISTS fork_thread_watch_outbox (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    watcher_id TEXT NOT NULL,
    watch_id TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS fork_thread_watch_outbox_watcher_idx
    ON fork_thread_watch_outbox (watcher_id, seq)`,
  // Projects marked team for the colleague-collab domain; unmarking deletes the row.
  `CREATE TABLE IF NOT EXISTS fork_team_projects (
    project_id TEXT PRIMARY KEY,
    marked_at TEXT NOT NULL
  )`,
] as const;

// Retired device grant and external MCP storage, dropped where an older build created it.
const RETIRED_FORK_TABLES = [
  "auth_device_authorizations",
  "auth_external_mcp_grants",
  "auth_external_mcp_requests",
  // colleague-collab: my environments are the ones my app added; nothing marks or vouches them.
  "fork_person",
  "fork_my_machines",
] as const;

// Retired fork columns, dropped where an older build added them. colleague-collab: a colleague's
// machines join under one subject when my app copies them, not by a stored person id.
const RETIRED_FORK_COLUMNS = [{ table: "fork_colleagues", column: "person_id" }] as const;

const hasColumn = (sql: SqlClient.SqlClient, table: string, column: string) =>
  sql<{ readonly name: string }>`PRAGMA table_info(${sql.literal(table)})`.pipe(
    Effect.map((columns) => columns.some((existing) => existing.name === column)),
  );

// Payload columns that hold thread issue links under `$.issues`.
const ISSUE_LINK_PAYLOADS = [
  { table: "orchestration_v2_projection_threads", key: "thread_id", column: "payload_json" },
  { table: "fork_colleague_shares", key: "rowid", column: "frozen_shell_json" },
] as const;

type LegacyIssueLink = {
  readonly host: string;
  readonly repository: string;
  readonly number: number;
  readonly url: string;
  readonly source?: string;
  readonly linkedAt: string;
  readonly snapshot?: { readonly title?: string } | null;
};

/**
 * A link the retired fork issue panel stored (`host`, `repository`, `number`) in upstream's
 * tracker-keyed shape. Linear kept `workspace/TEAM` in `repository`; GitHub its `owner/repo`.
 */
function upstreamIssueLinkFork(link: LegacyIssueLink, projectId: string) {
  const linear = link.host.toLowerCase() === "linear.app";
  const scope = linear
    ? (link.repository.split("/")[1] ?? link.repository).toUpperCase()
    : link.repository.toLowerCase();
  const key = linear ? `${scope}-${link.number}` : String(link.number);
  const displayKey = linear ? key : `#${link.number}`;
  return {
    tracker: linear ? "linear" : "github",
    host: link.host.toLowerCase(),
    scope,
    key,
    projectId,
    url: link.url,
    source: link.source === "agent" ? "agent" : "manual",
    linkedAt: link.linkedAt,
    displayKey,
    title: link.snapshot?.title?.trim() || displayKey,
  };
}

type IssueLinkIdentity = {
  readonly tracker: string;
  readonly host: string;
  readonly scope: string;
  readonly key: string;
};

/** A payload with each legacy link rewritten and repeats of one issue dropped. */
function rewriteLegacyIssueLinksFork(json: string): string {
  const payload = JSON.parse(json) as {
    projectId: string;
    issues: ReadonlyArray<LegacyIssueLink | IssueLinkIdentity>;
  };
  const seen = new Set<string>();
  payload.issues = payload.issues.flatMap((link) => {
    const next = "tracker" in link ? link : upstreamIssueLinkFork(link, payload.projectId);
    const identity = JSON.stringify([next.tracker, next.host, next.scope, next.key]);
    if (seen.has(identity)) return [];
    seen.add(identity);
    return [next];
  });
  return JSON.stringify(payload);
}

const LEGACY_ISSUE_LINK_FILTER = (column: string) => `${column} IS NOT NULL
  AND json_valid(${column})
  AND EXISTS (
    SELECT 1 FROM json_each(${column}, '$.issues')
    WHERE json_extract(value, '$.tracker') IS NULL
  )`;

/** `fork_colleagues` was keyed by subject, one machine each, so its rows copy over 1:1. */
const colleaguesKeyedBySubject = Effect.fn("colleaguesKeyedBySubject")(function* (
  sql: SqlClient.SqlClient,
) {
  const columns = yield* sql<{ readonly name: string; readonly pk: number }>`
    PRAGMA table_info(fork_colleagues)
  `;
  return columns.some((column) => column.name === "subject" && column.pk > 0);
});

const rebuildColleaguesByMachine = Effect.fn("rebuildColleaguesByMachine")(function* (
  sql: SqlClient.SqlClient,
) {
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql.unsafe(colleaguesTable("fork_colleagues_by_machine"));
      yield* sql`
        INSERT OR IGNORE INTO fork_colleagues_by_machine
          (environment_id, subject, name, url, secret_name, saved_at, grant_session_id,
            github_login, their_subject)
        SELECT environment_id, subject, name, url, secret_name, saved_at, grant_session_id,
          github_login, their_subject
        FROM fork_colleagues ORDER BY saved_at DESC
      `;
      yield* sql`DROP TABLE fork_colleagues`;
      yield* sql`ALTER TABLE fork_colleagues_by_machine RENAME TO fork_colleagues`;
    }),
  );
});

const tableExists = (sql: SqlClient.SqlClient, table: string) =>
  sql`SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ${table}`.pipe(
    Effect.map((rows) => rows.length > 0),
  );

/** Rewrites every stored fork-shaped issue link so thread payloads decode under upstream. */
const repairForkIssueLinks = Effect.fn("repairForkIssueLinks")(function* () {
  const sql = yield* SqlClient.SqlClient;
  let repaired = 0;
  for (const { table, key, column } of ISSUE_LINK_PAYLOADS) {
    if (!(yield* tableExists(sql, table))) continue;
    const rows = yield* sql<{ readonly id: string | number; readonly payload: string }>`
      SELECT ${sql.literal(key)} AS id, ${sql.literal(column)} AS payload
      FROM ${sql.literal(table)}
      WHERE ${sql.literal(LEGACY_ISSUE_LINK_FILTER(column))}
    `;
    for (const row of rows) {
      yield* sql`
        UPDATE ${sql.literal(table)} SET ${sql.literal(column)} = ${rewriteLegacyIssueLinksFork(row.payload)}
        WHERE ${sql.literal(key)} = ${row.id}
      `;
      repaired += 1;
    }
  }
  if (repaired > 0) {
    yield* Effect.log("Fork issue links rewritten for upstream Issues").pipe(
      Effect.annotateLogs({ repaired }),
    );
  }
});

const hasLegacyIssueLinks = Effect.fn("hasLegacyIssueLinks")(function* () {
  const sql = yield* SqlClient.SqlClient;
  for (const { table, column } of ISSUE_LINK_PAYLOADS) {
    if (!(yield* tableExists(sql, table))) continue;
    const rows = yield* sql`
      SELECT 1 FROM ${sql.literal(table)} WHERE ${sql.literal(LEGACY_ISSUE_LINK_FILTER(column))} LIMIT 1
    `;
    if (rows.length > 0) return true;
  }
  return false;
});

export const hasPendingForkSchema = Effect.fn("hasPendingForkSchema")(function* () {
  const sql = yield* SqlClient.SqlClient;
  if (yield* hasLegacyIssueLinks()) return true;
  for (const table of RETIRED_FORK_TABLES) {
    if (yield* tableExists(sql, table)) return true;
  }
  if (yield* colleaguesKeyedBySubject(sql)) return true;
  for (const { table, column } of RETIRED_FORK_COLUMNS) {
    if (yield* hasColumn(sql, table, column)) return true;
  }
  for (const { table, column } of FORK_COLUMNS) {
    if (!(yield* hasColumn(sql, table, column))) return true;
  }
  for (const statement of FORK_TABLES) {
    const indexedTable = /CREATE INDEX.*\sON (\w+)/s.exec(statement)?.[1];
    if (indexedTable !== undefined && !(yield* tableExists(sql, indexedTable))) continue;
    const name = /CREATE (?:TABLE|INDEX) IF NOT EXISTS (\w+)/.exec(statement)![1]!;
    const rows = yield* sql`SELECT 1 FROM sqlite_schema WHERE name = ${name}`;
    if (rows.length === 0) return true;
  }
  return false;
});

export const ensureForkSchema = Effect.fn("ensureForkSchema")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const added: string[] = [];
  if (!(yield* hasPendingForkSchema())) return added;

  for (const table of RETIRED_FORK_TABLES) {
    yield* sql`DROP TABLE IF EXISTS ${sql.literal(table)}`;
  }

  // Tables first, so a column can extend a fork table on a fresh database.
  for (const statement of FORK_TABLES) {
    const indexedTable = /CREATE INDEX.*\sON (\w+)/s.exec(statement)?.[1];
    if (indexedTable !== undefined && !(yield* tableExists(sql, indexedTable))) continue;
    yield* sql.unsafe(statement);
  }

  for (const { table, column, definition } of FORK_COLUMNS) {
    if (yield* hasColumn(sql, table, column)) continue;
    yield* sql`ALTER TABLE ${sql.literal(table)} ADD COLUMN ${sql.literal(column)} ${sql.literal(definition)}`;
    added.push(`${table}.${column}`);
  }

  // After the columns, so the rebuild copies each column a table saved before them lacked.
  if (yield* colleaguesKeyedBySubject(sql)) {
    yield* rebuildColleaguesByMachine(sql);
    added.push("fork_colleagues.environment_id");
  }

  for (const { table, column } of RETIRED_FORK_COLUMNS) {
    if (!(yield* hasColumn(sql, table, column))) continue;
    yield* sql`ALTER TABLE ${sql.literal(table)} DROP COLUMN ${sql.literal(column)}`;
  }

  yield* repairForkIssueLinks();

  if (added.length > 0) {
    yield* Effect.log("Fork schema columns added").pipe(Effect.annotateLogs({ added }));
  }
  return added;
});
