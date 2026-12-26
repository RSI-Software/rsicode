// oxlint-disable effecttsgo/node-builtin-import -- Exercise the launcher's native filesystem and SQLite process boundary.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { afterEach, expect, it } from "@effect/vitest";

import { migrationManifest } from "../persistence/Migrations.ts";
import { runServicePreflight } from "./servicePreflight.ts";
import { SERVICE_LAUNCHER_PROTOCOL } from "./serviceProtocol.ts";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => NodeFSP.rm(root, { recursive: true, force: true })),
  );
});

const latest = Math.max(...migrationManifest.map(([id]) => id));

it.each([
  [latest, "ready", false],
  [latest - 1, "ready", true],
  [null, "ready", true],
  [latest + 1, "blocked", undefined],
  ["invalid", "blocked", undefined],
] as const)("reports migration state for applied id %s", async (applied, status, pending) => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-preflight-fork-"));
  roots.push(root);
  const databasePath = NodePath.join(root, "state.sqlite");
  const database = new NodeSqlite.DatabaseSync(databasePath);
  try {
    database.exec("CREATE TABLE effect_sql_migrations (migration_id, name TEXT)");
    const insert = database.prepare("INSERT INTO effect_sql_migrations VALUES (?, ?)");
    if (typeof applied === "number") {
      for (const [id, name] of migrationManifest) {
        if (id <= applied) insert.run(id, name);
      }
      if (applied > latest) insert.run(applied, "future");
    } else if (applied !== null) {
      insert.run(applied, "invalid");
    }
  } finally {
    database.close();
  }
  const before = await NodeFSP.readFile(databasePath);
  const result = runServicePreflight({ databasePath, launcherProtocol: SERVICE_LAUNCHER_PROTOCOL });
  expect(result.status).toBe(status);
  expect(result.status === "ready" ? result.pendingMigrationsFork : undefined).toBe(pending);
  expect(await NodeFSP.readFile(databasePath)).toEqual(before);
  expect(await NodeFSP.readdir(root)).toEqual(["state.sqlite"]);
});

it.each(["missing", "corrupt", "missing-table"])("fails safe for a %s database", async (kind) => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-preflight-fork-"));
  roots.push(root);
  const databasePath = NodePath.join(root, "state.sqlite");
  if (kind === "corrupt") await NodeFSP.writeFile(databasePath, "not a sqlite database");
  if (kind === "missing-table") new NodeSqlite.DatabaseSync(databasePath).close();
  const result = runServicePreflight({ databasePath, launcherProtocol: SERVICE_LAUNCHER_PROTOCOL });
  expect(result).toEqual(
    kind === "corrupt"
      ? {
          status: "blocked",
          version: expect.any(String),
          reason: expect.stringContaining("Could not read this database"),
          untilRestart: false,
        }
      : {
          status: "ready",
          version: expect.any(String),
          launcherProtocol: SERVICE_LAUNCHER_PROTOCOL,
        },
  );
  if (kind === "missing")
    await expect(NodeFSP.stat(databasePath)).rejects.toMatchObject({ code: "ENOENT" });
});

it("points a fork version's launcher recovery at the fork installer", () => {
  const version = "0.1.10-rsi-nightly.20261111.1344";
  const result = runServicePreflight({
    databasePath: "/missing/state.sqlite",
    launcherProtocol: 0,
    version,
  });
  const reason = result.status === "blocked" ? result.reason : "";
  expect(reason).toContain(
    `curl -fsSL https://raw.githubusercontent.com/RSI-Software/rsicode/rsi/scripts/install.sh | T3CODE_VERSION=${version} sh`,
  );
  expect(reason).toContain("~/.local/bin/rsicode service install");
  expect(reason).toContain("rsicode --version");
  expect(reason).not.toContain("t3.codes");
});
