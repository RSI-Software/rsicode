import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import { ensureForkSchema, hasPendingForkSchema } from "./ForkSchema.ts";
import { runMigrations } from "./Migrations.ts";
import * as Sqlite from "./Sqlite.ts";

const layer = it.layer(Layer.mergeAll(NodeSqliteClient.layer({ filename: ":memory:" })));

layer("ForkSchema", (it) => {
  it.effect("rewrites fork-shaped issue links to upstream's shape", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const link = {
        url: "https://linear.app/acme/issue/PLAT-24/fix",
        linkedAt: "2026-09-01T00:00:00.000Z",
      };
      const shell = {
        projectId: "project-1",
        issues: [
          {
            ...link,
            host: "linear.app",
            repository: "acme/plat",
            number: 24,
            source: "handoff",
            snapshot: null,
          },
          {
            host: "github.com",
            repository: "Acme/Web",
            number: 7,
            url: "https://github.com/Acme/Web/issues/7",
            source: "agent",
            linkedAt: link.linkedAt,
            snapshot: { title: "Broken build" },
          },
        ],
      };
      yield* sql`
        INSERT INTO fork_colleague_shares (subject, thread_id, colleague_name, created_at, frozen_shell_json)
        VALUES ('s', 'thread-1', 'Sam', ${link.linkedAt}, ${JSON.stringify(shell)})
      `;
      assert.isTrue(yield* hasPendingForkSchema());
      yield* ensureForkSchema();
      assert.isFalse(yield* hasPendingForkSchema());
      const [row] = yield* sql<{ readonly json: string }>`
        SELECT frozen_shell_json AS json FROM fork_colleague_shares
      `;
      assert.deepStrictEqual(JSON.parse(row!.json).issues, [
        {
          tracker: "linear",
          host: "linear.app",
          scope: "PLAT",
          key: "PLAT-24",
          projectId: "project-1",
          url: link.url,
          source: "manual",
          linkedAt: link.linkedAt,
          displayKey: "PLAT-24",
          title: "PLAT-24",
        },
        {
          tracker: "github",
          host: "github.com",
          scope: "acme/web",
          key: "7",
          projectId: "project-1",
          url: "https://github.com/Acme/Web/issues/7",
          source: "agent",
          linkedAt: link.linkedAt,
          displayKey: "#7",
          title: "Broken build",
        },
      ]);
    }),
  );
});

layer("ForkSchema columns", (it) => {
  it.effect("drops retired fork tables on startup even at the upstream migration head", () =>
    Effect.gen(function* () {
      const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const dbPath = (yield* Path.Path).join(dir, "state.sqlite");
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations();
        yield* sql`CREATE TABLE auth_device_authorizations (device_code_hash TEXT PRIMARY KEY)`;
        yield* sql`CREATE TABLE auth_external_mcp_grants (session_id TEXT PRIMARY KEY)`;
        yield* sql`CREATE TABLE auth_external_mcp_requests (session_id TEXT NOT NULL)`;
        assert.isTrue(yield* hasPendingForkSchema());
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const left = yield* sql`
          SELECT name FROM sqlite_schema
          WHERE name = 'auth_device_authorizations' OR name LIKE 'auth_external_mcp_%'
        `;
        assert.deepStrictEqual(left, []);
      }).pipe(Effect.provide(Sqlite.layerFromPath(dbPath)));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("adds fork columns to rows saved before them, left null", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* sql`ALTER TABLE fork_collaborator_messages DROP COLUMN force_reply`;
      assert.isTrue(yield* hasPendingForkSchema());
      yield* sql`
        INSERT INTO fork_collaborator_messages
          (id, thread_id, subject, collaborator_name, text, submitted_at)
        VALUES ('m', 't', 's', 'Sam', 'hi', '2026-11-20T00:00:00.000Z')
      `;
      yield* runMigrations();
      assert.isFalse(yield* hasPendingForkSchema());
      // A collaborator request saved before "Ask the agent" loads as a normal one.
      const requests = yield* sql<{ readonly text: string; readonly force: number | null }>`
        SELECT text, force_reply AS "force" FROM fork_collaborator_messages
      `;
      assert.deepStrictEqual(requests, [{ text: "hi", force: null }]);
    }),
  );

  it.effect("rebuilds colleagues one row per machine, copying each saved one over", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* sql`DROP TABLE fork_colleagues`;
      yield* sql`
        CREATE TABLE fork_colleagues (
          subject TEXT PRIMARY KEY, name TEXT NOT NULL, environment_id TEXT NOT NULL,
          url TEXT NOT NULL, secret_name TEXT NOT NULL, saved_at TEXT NOT NULL,
          grant_session_id TEXT, saved_by_session_id TEXT, github_login TEXT
        )
      `;
      yield* sql`
        INSERT INTO fork_colleagues
          (subject, name, environment_id, url, secret_name, saved_at, grant_session_id,
            saved_by_session_id, github_login)
        VALUES ('colleague:sam', 'Sam', 'env-sam', 'http://sam', 'colleague-1', 'a', 'g', NULL,
          'sam-gh')
      `;
      assert.isTrue(yield* hasPendingForkSchema());
      yield* ensureForkSchema();
      assert.isFalse(yield* hasPendingForkSchema());
      const rows = yield* sql`SELECT * FROM fork_colleagues`;
      assert.deepStrictEqual(rows, [
        {
          environment_id: "env-sam",
          subject: "colleague:sam",
          name: "Sam",
          url: "http://sam",
          secret_name: "colleague-1",
          saved_at: "a",
          grant_session_id: "g",
          github_login: "sam-gh",
          their_subject: null,
          last_seen_at: null,
        },
      ]);
      // Keyed by machine now: a second machine of Sam's saves beside the first.
      yield* sql`
        INSERT INTO fork_colleagues (environment_id, subject, name, url, secret_name, saved_at)
        VALUES ('env-sam-2', 'colleague:sam', 'Sam', 'http://sam-2', 'colleague-2', 'b')
      `;
      // A person id a later build kept goes; the rows stay.
      yield* sql`ALTER TABLE fork_colleagues ADD COLUMN person_id TEXT`;
      assert.isTrue(yield* hasPendingForkSchema());
      yield* ensureForkSchema();
      assert.isFalse(yield* hasPendingForkSchema());
      const left = yield* sql`SELECT environment_id FROM fork_colleagues ORDER BY environment_id`;
      assert.deepStrictEqual(left, [
        { environment_id: "env-sam" },
        { environment_id: "env-sam-2" },
      ]);
    }),
  );
});
