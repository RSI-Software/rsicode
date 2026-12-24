import { assert, it } from "@effect/vitest";
import type { OrchestrationV2ThreadShell, ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import * as ServerSettings from "../serverSettings.ts";
import { adoptForkThreadGroups } from "./ThreadGroupsAdoption.fork.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

/** Threads by id with their upstream group, the Labs switch, and threads whose write fails. */
const world = {
  groups: new Map<string, ThreadGroup | null>(),
  failing: new Set<string>(),
  crashing: new Set<string>(),
  enabled: false,
  writes: 0,
};

const services = Layer.mergeAll(
  Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadShell: (threadId: ThreadId) =>
      Effect.succeed(
        world.groups.has(threadId)
          ? ({ id: threadId, group: world.groups.get(threadId) } as OrchestrationV2ThreadShell)
          : null,
      ),
    // As the orchestrator: a group write is refused while Thread groups is off.
    dispatch: (command) => {
      if (command.type !== "thread.group.set") return Effect.die("unexpected command");
      world.writes += 1;
      if (world.crashing.has(command.threadId)) return Effect.die("server stopped");
      if (!world.enabled || world.failing.has(command.threadId)) return Effect.fail({} as never);
      world.groups.set(command.threadId, command.group);
      return Effect.succeed({} as never);
    },
  }),
  Layer.mock(ServerSettings.ServerSettingsService)({
    getSettings: Effect.sync(() => ({ threadGroupsEnabled: world.enabled }) as never),
    updateSettings: (patch) =>
      Effect.sync(() => {
        world.enabled = patch.threadGroupsEnabled ?? world.enabled;
        return {} as never;
      }),
  }),
);

const layer = it.layer(Layer.mergeAll(NodeSqliteClient.layer({ filename: ":memory:" }), services));

layer("ThreadGroupsAdoption", (it) => {
  it.effect("adopts once, never replays, and keeps the legacy table as the backup", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE fork_thread_groups (
        group_id TEXT PRIMARY KEY, position INTEGER NOT NULL, title TEXT NOT NULL,
        thread_ids_json TEXT NOT NULL, parent_thread_id TEXT
      )`;
      yield* sql`INSERT INTO fork_thread_groups VALUES
        ('billing', 0, 'Billing', '["a","b","d"]', 'a'),
        ('web', 1, 'Web', '["c"]', 'c'),
        ('broken', 2, 'Broken', 'not json', NULL)`;
      const backup = yield* sql`SELECT * FROM fork_thread_groups ORDER BY position`;
      world.groups.set("a", null).set("b", null).set("c", { id: "docs", name: "Docs" });
      world.groups.set("d", null);
      world.failing.add("b");
      world.crashing.add("d");

      // The first start turns groups on; the user turns them off before it adopts.
      yield* sql`CREATE TABLE fork_once (name TEXT PRIMARY KEY)`;
      yield* sql`INSERT INTO fork_once (name) VALUES ('thread-groups-on')`;
      yield* adoptForkThreadGroups();
      assert.strictEqual(world.writes, 0);

      // The first start with groups on adopts: b's write fails, c keeps its group, and the
      // server stops while writing d.
      world.enabled = true;
      yield* Effect.exit(adoptForkThreadGroups());
      assert.strictEqual(world.groups.get("a")?.name, "Billing");
      assert.strictEqual(world.groups.get("b"), null);
      assert.deepStrictEqual(world.groups.get("c"), { id: "docs", name: "Docs" });
      const writes = world.writes;

      // A restart replays nothing, though b and d could now be written.
      world.failing.clear();
      world.crashing.clear();
      yield* adoptForkThreadGroups();
      assert.strictEqual(world.writes, writes);
      assert.strictEqual(world.groups.get("d"), null);
      assert.deepStrictEqual(
        yield* sql`SELECT * FROM fork_thread_groups ORDER BY position`,
        backup,
      );
    }),
  );
});
