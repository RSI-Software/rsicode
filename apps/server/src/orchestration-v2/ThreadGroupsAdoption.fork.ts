// oxlint-disable effecttsgo/node-builtin-import -- A SHA-256 digest keeps migrated IDs distinct within the allowed character set.
// Node crypto, as upstream's threadGroups.ts: a sha256 keeps adopted ids apart, a UUID each command.
// Fork-only (thread-ordering): moves the fork's retired `fork_thread_groups` into upstream's
// per-thread `group` once, and turns upstream's Thread groups on once for that machine.
import * as NodeCrypto from "node:crypto";

import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSettings from "../serverSettings.ts";
import { groupName } from "./threadGroups.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

const decodeThreadIds = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(ThreadId)));

/** Upstream ids allow `[a-zA-Z0-9_-]` only; fork ids were free text, so a hash keeps them apart. */
const adoptedGroupId = (legacyId: string) =>
  `${legacyId.replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 51)}-${NodeCrypto.createHash("sha256").update(legacyId).digest("hex").slice(0, 12)}`;

/** Whether `name` already ran on this database; `fork_once` records each one-time step. */
const ranOnce = Effect.fn("ThreadGroupsAdoption.ranOnce")(function* (
  sql: SqlClient.SqlClient,
  name: string,
) {
  yield* sql`CREATE TABLE IF NOT EXISTS fork_once (name TEXT PRIMARY KEY)`;
  return (yield* sql`SELECT 1 FROM fork_once WHERE name = ${name}`).length > 0;
});

/**
 * Turns Thread groups on once, then moves each legacy member into its group once, at the first
 * start with Thread groups on. The marker is written first, so a crash never replays a partial
 * pass. No retries: an already grouped member or a failed write is counted and left.
 * `fork_thread_groups` is never changed; it stays as the backup.
 */
export const adoptForkThreadGroups = Effect.fn("ThreadGroupsAdoption.adopt")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settings = yield* ServerSettings.ServerSettingsService;
  if (!(yield* ranOnce(sql, "thread-groups-on"))) {
    yield* settings.updateSettings({ threadGroupsEnabled: true });
    yield* sql`INSERT INTO fork_once (name) VALUES ('thread-groups-on')`;
  }
  if (yield* ranOnce(sql, "thread-groups-adopted")) return;
  const legacy = yield* sql`SELECT 1 FROM sqlite_schema WHERE name = 'fork_thread_groups'`;
  if (legacy.length > 0 && !(yield* settings.getSettings).threadGroupsEnabled) return;
  yield* sql`INSERT INTO fork_once (name) VALUES ('thread-groups-adopted')`;
  if (legacy.length > 0) {
    const threads = yield* ThreadManagement.ThreadManagementService;
    const rows = yield* sql<{ group_id: string; title: string; thread_ids_json: string }>`
      SELECT group_id, title, thread_ids_json FROM fork_thread_groups
    `;
    const counts = { moved: 0, grouped: 0, failed: 0, unreadable: 0 };
    for (const row of rows) {
      const members = decodeThreadIds(row.thread_ids_json);
      if (Option.isNone(members)) {
        counts.unreadable += 1;
        continue;
      }
      const group = { id: adoptedGroupId(row.group_id), name: groupName(row.title) };
      for (const threadId of members.value) {
        const shell = yield* threads.getThreadShell(threadId).pipe(Effect.option);
        if (Option.isNone(shell)) counts.failed += 1;
        if (Option.isNone(shell) || shell.value === null) continue;
        if (shell.value.group != null) {
          counts.grouped += 1;
          continue;
        }
        const joined = yield* threads
          .dispatch({
            type: "thread.group.set",
            commandId: CommandId.make(`fork-group-adoption:${NodeCrypto.randomUUID()}`),
            threadId,
            group,
            expectedGroup: null,
          })
          .pipe(Effect.isSuccess);
        counts[joined ? "moved" : "failed"] += 1;
      }
    }
    yield* Effect.log("Fork thread groups moved to Thread groups").pipe(
      Effect.annotateLogs({ groups: rows.length, ...counts }),
    );
  }
});

export const layer = Layer.effectDiscard(
  adoptForkThreadGroups().pipe(
    Effect.catchCause((cause) => Effect.logWarning("Thread group adoption failed", cause)),
  ),
);
