import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { LEGACY_COPY_PENDING_FILE, copyLegacyHomeFiles } from "@t3tools/shared/legacyDataCopy.fork";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as NodeSqlite from "node:sqlite";

import { copyLegacyServerHome } from "./legacyHome.fork.ts";
import { resolveBaseDir } from "./os-jank.ts";

const version = "0.1.15-rsi-nightly.20261208.1";

const listTree = Effect.fn(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const entries = yield* fs.readDirectory(root, { recursive: true });
  return entries.filter((entry) => !/statev2\.sqlite-(?:wal|shm)$/.test(entry)).toSorted();
});

it.effect("copies an old fork install once and adopts its environment id", () =>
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
      "dotfiles/settings.json",
      "userdata/desktop-settings.json",
      "userdata/secrets/server-signing-key.bin",
      "userdata/clerk/session.json",
      "userdata/attachments/a.png",
      "userdata/server-browser/profile/Preferences",
      "userdata/server-browser/profile/Cache/data_0",
      "userdata/server-browser/profile/SingletonLock",
      "userdata/server-browser/launchers/chrome",
      "userdata/logs/server.log",
      "userdata/server-runtime.json",
      "userdata/environment-id",
      "userdata/usage-scan-cache-v18.json",
      "userdata/state.sqlite",
      "project-icons/icon.png",
      "usage-host-id",
      "workflows/nightly.ts",
      "worktrees/repo/file",
      "caches/blob",
    ])
      yield* write(file);
    // The old fork app records its version; stock T3 Code's carries no fork label.
    yield* fs.writeFileString(
      path.join(legacyHome, "userdata/desktop-last-started-version"),
      "0.1.15-hyprws.3",
    );
    yield* fs.symlink(
      path.join(legacyHome, "dotfiles/settings.json"),
      path.join(legacyHome, "userdata/settings.json"),
    );
    const writer = new NodeSqlite.DatabaseSync(path.join(legacyHome, "userdata", "statev2.sqlite"));
    yield* Effect.addFinalizer(() => Effect.sync(() => writer.close()));
    writer.exec(
      "PRAGMA auto_vacuum = INCREMENTAL; PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;",
    );
    writer.exec("CREATE TABLE threads (id INTEGER PRIMARY KEY, title TEXT)");
    writer.exec("INSERT INTO threads (title) VALUES ('live')");
    const legacyBefore = yield* listTree(legacyHome);

    // Desktop main copies only what it reads before its window, and leaves the rest pending.
    copyLegacyHomeFiles({ legacyHome, home, scope: "desktop" });
    assert.deepStrictEqual(yield* listTree(home), [
      "userdata",
      `userdata/${LEGACY_COPY_PENDING_FILE}`,
      "userdata/clerk",
      "userdata/clerk/session.json",
      "userdata/desktop-last-started-version",
      "userdata/desktop-settings.json",
      "userdata/settings.json",
    ]);
    const copiedSettings = path.join(home, "userdata/settings.json");
    assert.equal(yield* fs.readFileString(copiedSettings), "dotfiles/settings.json");
    assert.isTrue(Exit.isFailure(yield* Effect.exit(fs.readLink(copiedSettings))));

    // Another process made these folders, and minted a key, while the copy was pending.
    yield* fs.makeDirectory(path.join(home, "userdata/attachments"));
    yield* fs.makeDirectory(path.join(home, "userdata/secrets"));
    yield* fs.writeFileString(path.join(home, "userdata/secrets/server-signing-key.bin"), "minted");

    const run = copyLegacyServerHome({ baseDir: home, baseDirIsExplicit: false, version }).pipe(
      Effect.provideService(HostProcess.HomeDirectory, homeDirectory),
    );
    yield* run;
    // Tokens T3 Code issued still verify.
    assert.equal(
      yield* fs.readFileString(path.join(home, "userdata/secrets/server-signing-key.bin")),
      "userdata/secrets/server-signing-key.bin",
    );
    assert.deepStrictEqual(yield* listTree(home), [
      "project-icons",
      "project-icons/icon.png",
      "usage-host-id",
      "userdata",
      "userdata/attachments",
      "userdata/attachments/a.png",
      "userdata/clerk",
      "userdata/clerk/session.json",
      "userdata/desktop-last-started-version",
      "userdata/desktop-settings.json",
      "userdata/environment-id",
      "userdata/secrets",
      "userdata/secrets/server-signing-key.bin",
      "userdata/server-browser",
      "userdata/server-browser/profile",
      "userdata/server-browser/profile/Preferences",
      "userdata/settings.json",
      "userdata/statev2.sqlite",
      "workflows",
      "workflows/nightly.ts",
    ]);
    const copied = new NodeSqlite.DatabaseSync(path.join(home, "userdata", "statev2.sqlite"), {
      readOnly: true,
    });
    const { rows } = copied.prepare("SELECT count(*) AS rows FROM threads").get() as {
      rows: number;
    };
    copied.close();
    assert.equal(rows, 1);
    // RSI Code answers with T3 Code's id; stock T3 Code mints a fresh one next start.
    assert.equal(
      yield* fs.readFileString(path.join(home, "userdata/environment-id")),
      "userdata/environment-id",
    );
    assert.deepStrictEqual(
      yield* listTree(legacyHome),
      legacyBefore
        .map((entry) =>
          entry === "userdata/environment-id" ? `${entry}.adopted-by-rsicode` : entry,
        )
        .toSorted(),
    );

    // A finished copy never runs again, even when stock T3 Code gains new state.
    yield* write("userdata/new-setting.json");
    yield* run;
    assert.isFalse(yield* fs.exists(path.join(home, "userdata", "new-setting.json")));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect.each([
  { label: "stock T3 Code beside a stale fork runtime", version: "0.1.15", pid: 0, stale: true },
  { label: "a fork install whose server still runs", version: "0.1.15-hyprws.3", pid: process.pid },
])("$label keeps its environment id", (input) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const homeDirectory = yield* fs.makeTempDirectoryScoped({ prefix: "rsicode-legacy-home-" });
    const legacyHome = path.join(homeDirectory, ".t3");
    const home = path.join(homeDirectory, ".rsicode");
    const userdata = path.join(legacyHome, "userdata");
    yield* fs.makeDirectory(userdata, { recursive: true });
    yield* fs.writeFileString(path.join(userdata, "environment-id"), "legacy-id");
    yield* fs.writeFileString(path.join(userdata, "desktop-last-started-version"), input.version);
    if ("stale" in input) {
      const runtime = path.join(legacyHome, "runtime/versions/0.1.10-hyprws.1");
      yield* fs.makeDirectory(runtime, { recursive: true });
      yield* fs.utimes(runtime, 0, 0);
    }
    yield* fs.writeFileString(
      path.join(userdata, "server-runtime.json"),
      JSON.stringify({ pid: input.pid }),
    );

    copyLegacyHomeFiles({ legacyHome, home, scope: "all" });
    assert.equal(yield* fs.readFileString(path.join(userdata, "environment-id")), "legacy-id");
    assert.isFalse(yield* fs.exists(path.join(home, "userdata/environment-id")));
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
    // A home that never ran a V2 build keeps only the V1 database.
    const v1 = new NodeSqlite.DatabaseSync(path.join(legacyHome, "userdata", "state.sqlite"));
    v1.exec("PRAGMA journal_mode = WAL; CREATE TABLE projection_threads (id TEXT)");
    v1.close();
    yield* fs.makeDirectory(path.join(home, "userdata", ".settings.json.copy-999999999"), {
      recursive: true,
    });
    yield* fs.writeFileString(path.join(home, "userdata", LEGACY_COPY_PENDING_FILE), legacyHome);
    const copy = (baseDir: string, baseDirIsExplicit: boolean, appVersion = version) =>
      copyLegacyServerHome({ baseDir, baseDirIsExplicit, version: appVersion }).pipe(
        Effect.provideService(HostProcess.HomeDirectory, homeDirectory),
      );

    yield* copy(home, false, "0.1.15");
    yield* copy(home, true);
    yield* copy(path.join(homeDirectory, "elsewhere"), false);
    assert.isFalse(yield* fs.exists(path.join(home, "userdata", "settings.json")));
    assert.isFalse(yield* fs.exists(path.join(homeDirectory, "elsewhere")));

    yield* copy(home, false);
    assert.deepStrictEqual(yield* listTree(home), [
      "userdata",
      "userdata/settings.json",
      "userdata/state.sqlite",
    ]);
    assert.deepStrictEqual(yield* listTree(legacyHome), [
      "userdata",
      "userdata/settings.json",
      "userdata/state.sqlite",
    ]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps the source CLI on the stock home", () =>
  Effect.gen(function* () {
    assert.equal(yield* resolveBaseDir(undefined), "/home/alice/.t3");
  }).pipe(
    Effect.provideService(HostProcess.HomeDirectory, "/home/alice"),
    Effect.provide(NodeServices.layer),
  ),
);
