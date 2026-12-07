import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { LEGACY_COPY_PENDING_FILE, copyLegacyHomeFiles } from "@t3tools/shared/legacyDataCopy.fork";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as NodeSqlite from "node:sqlite";

import { copyLegacyServerHome } from "./legacyHome.fork.ts";
import { resolveBaseDir } from "./os-jank.ts";

const listTree = Effect.fn(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const entries = yield* fs.readDirectory(root, { recursive: true });
  return entries.filter((entry) => !/statev2\.sqlite-(?:wal|shm)$/.test(entry)).toSorted();
});

it.effect("copies stock T3 Code state once, skipping runtime files, from a live database", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const homeDirectory = yield* fs.makeTempDirectoryScoped({ prefix: "rsicode-legacy-home-" });
    const legacyHome = path.join(homeDirectory, ".t3");
    const home = path.join(homeDirectory, ".rsicode");
    const write = (relativePath: string) =>
      fs
        .makeDirectory(path.dirname(path.join(legacyHome, relativePath)), { recursive: true })
        .pipe(
          Effect.andThen(fs.writeFileString(path.join(legacyHome, relativePath), relativePath)),
        );
    for (const file of [
      "userdata/settings.json",
      "userdata/desktop-settings.json",
      "userdata/secrets/server-signing-key",
      "userdata/clerk/session.json",
      "userdata/attachments/a.png",
      "userdata/server-browser/profile/Preferences",
      "userdata/server-browser/profile/Cache/data_0",
      "userdata/server-browser/profile/SingletonLock",
      "userdata/server-browser/launchers/chrome",
      "userdata/logs/server.log",
      "userdata/server-runtime.json",
      "userdata/usage-scan-cache-v18.json",
      "userdata/state.sqlite",
      "project-icons/icon.png",
      "usage-host-id",
      "worktrees/repo/file",
      "caches/blob",
    ])
      yield* write(file);
    const writer = new NodeSqlite.DatabaseSync(path.join(legacyHome, "userdata", "statev2.sqlite"));
    yield* Effect.addFinalizer(() => Effect.sync(() => writer.close()));
    writer.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;");
    writer.exec("CREATE TABLE threads (id INTEGER PRIMARY KEY, title TEXT)");
    for (let id = 0; id < 50; id++) writer.exec(`INSERT INTO threads (title) VALUES ('t${id}')`);
    const legacyBefore = yield* listTree(legacyHome);

    // Desktop main copies only what it reads before its window, and leaves the rest pending.
    copyLegacyHomeFiles({ legacyHome, home, scope: "desktop" });
    assert.deepStrictEqual(yield* listTree(home), [
      "userdata",
      `userdata/${LEGACY_COPY_PENDING_FILE}`,
      "userdata/clerk",
      "userdata/clerk/session.json",
      "userdata/desktop-settings.json",
      "userdata/settings.json",
    ]);

    const run = copyLegacyServerHome({ baseDir: home, baseDirIsExplicit: false }).pipe(
      Effect.provideService(HostProcess.HomeDirectory, homeDirectory),
    );
    yield* run;
    assert.deepStrictEqual(yield* listTree(home), [
      "project-icons",
      "project-icons/icon.png",
      "usage-host-id",
      "userdata",
      "userdata/attachments",
      "userdata/attachments/a.png",
      "userdata/clerk",
      "userdata/clerk/session.json",
      "userdata/desktop-settings.json",
      "userdata/secrets",
      "userdata/secrets/server-signing-key",
      "userdata/server-browser",
      "userdata/server-browser/profile",
      "userdata/server-browser/profile/Preferences",
      "userdata/settings.json",
      "userdata/statev2.sqlite",
    ]);
    const copied = new NodeSqlite.DatabaseSync(path.join(home, "userdata", "statev2.sqlite"), {
      readOnly: true,
    });
    const { rows } = copied.prepare("SELECT count(*) AS rows FROM threads").get() as {
      rows: number;
    };
    copied.close();
    assert.equal(rows, 50);
    assert.deepStrictEqual(yield* listTree(legacyHome), legacyBefore);

    // A finished copy never runs again, even when stock T3 Code gains new state.
    yield* write("userdata/new-setting.json");
    yield* run;
    assert.isFalse(yield* fs.exists(path.join(home, "userdata", "new-setting.json")));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("an interrupted copy resumes and an explicit home copies nothing", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const homeDirectory = yield* fs.makeTempDirectoryScoped({ prefix: "rsicode-legacy-home-" });
    const legacyHome = path.join(homeDirectory, ".t3");
    const home = path.join(homeDirectory, ".rsicode");
    yield* fs.makeDirectory(path.join(legacyHome, "userdata"), { recursive: true });
    yield* fs.writeFileString(path.join(legacyHome, "userdata", "settings.json"), "{}");
    yield* fs.makeDirectory(path.join(home, "userdata", ".settings.json.copy-999999999"), {
      recursive: true,
    });
    yield* fs.writeFileString(path.join(home, "userdata", LEGACY_COPY_PENDING_FILE), legacyHome);
    const copy = (baseDir: string, baseDirIsExplicit: boolean) =>
      copyLegacyServerHome({ baseDir, baseDirIsExplicit }).pipe(
        Effect.provideService(HostProcess.HomeDirectory, homeDirectory),
      );

    yield* copy(home, true);
    yield* copy(path.join(homeDirectory, "elsewhere"), false);
    assert.isFalse(yield* fs.exists(path.join(home, "userdata", "settings.json")));
    assert.isFalse(yield* fs.exists(path.join(homeDirectory, "elsewhere")));

    yield* copy(home, false);
    assert.deepStrictEqual(yield* listTree(home), ["userdata", "userdata/settings.json"]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("defaults to ~/.rsicode outside dev, where an explicit home still wins", () =>
  Effect.gen(function* () {
    const resolve = (raw: string | undefined, env: NodeJS.ProcessEnv) =>
      resolveBaseDir(raw).pipe(
        Effect.provideService(HostProcess.HomeDirectory, "/home/alice"),
        Effect.provideService(HostProcess.Environment, env),
      );
    assert.equal(yield* resolve(undefined, {}), "/home/alice/.rsicode");
    assert.equal(yield* resolve("/data/t3", {}), "/data/t3");
    assert.equal(
      yield* resolve(undefined, { VITE_DEV_SERVER_URL: "http://localhost:5733" }),
      "/home/alice/.t3",
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
