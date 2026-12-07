import * as NodeWorkerThreads from "node:worker_threads";

import {
  DATABASE_MIGRATIONS_FINISHED_MESSAGE,
  DATABASE_MIGRATIONS_STARTED_MESSAGE,
} from "@t3tools/shared/databaseMigrationLog";
import { FORK_HOME_DIR_NAME, LEGACY_HOME_DIR_NAME } from "@t3tools/shared/forkIdentity";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  copyLegacyHomeFiles,
  finishLegacyHomeCopy,
  isProcessAlive,
} from "@t3tools/shared/legacyDataCopy.fork";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { forkSnapshotWorkerSource } from "./persistence/initializeV2Database.ts";

export const forkHomeDirectory = Effect.gen(function* () {
  const path = yield* Path.Path;
  return path.join(yield* HostProcess.HomeDirectory, FORK_HOME_DIR_NAME);
});

/** Dev servers keep upstream's `~/.t3`; the dev runner always sets this. */
export const isDevServerProcess = Effect.gen(function* () {
  const env = yield* HostProcess.Environment;
  return (env.VITE_DEV_SERVER_URL?.trim() ?? "") !== "";
});

export class LegacyHomeCopyError extends Schema.TaggedError<LegacyHomeCopyError>()(
  "LegacyHomeCopyError",
  { from: Schema.String, to: Schema.String, cause: Schema.Defect() },
) {
  override get message() {
    return `Could not copy T3 Code data from ${this.from} to ${this.to}. T3 Code's data is unchanged.`;
  }
}

const isLegacyHomeCopyError = Schema.is(LegacyHomeCopyError);

/** A consistent copy of a live WAL database: VACUUM INTO from a read-only connection, off the event loop. */
const snapshotDatabase = (sourcePath: string, snapshotPath: string) =>
  Effect.callback<void, LegacyHomeCopyError>((resume) => {
    const fail = (cause: unknown) =>
      resume(Effect.fail(new LegacyHomeCopyError({ from: sourcePath, to: snapshotPath, cause })));
    const worker = new NodeWorkerThreads.Worker(forkSnapshotWorkerSource, {
      eval: true,
      workerData: { sourcePath, snapshotPath },
    });
    worker.once("error", fail);
    worker.once("exit", (code) =>
      code === 0 ? resume(Effect.void) : fail(`Snapshot worker exited with ${code}`),
    );
    return Effect.promise(() => worker.terminate());
  });

/**
 * First start of RSI Code's default home copies stock T3 Code's `~/.t3` state (RSI-1861).
 * An explicit home (`T3CODE_HOME`, `--base-dir`) copies nothing.
 */
export const copyLegacyServerHome = Effect.fn("copyLegacyServerHome")(function* (input: {
  readonly baseDir: string;
  readonly baseDirIsExplicit: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  if (input.baseDirIsExplicit || input.baseDir !== path.join(homeDirectory, FORK_HOME_DIR_NAME))
    return;
  const legacyHome = path.join(homeDirectory, LEGACY_HOME_DIR_NAME);
  const copyError = (cause: unknown) =>
    new LegacyHomeCopyError({ from: legacyHome, to: input.baseDir, cause });
  const [filesDuration, files] = yield* Effect.try({
    try: () => copyLegacyHomeFiles({ legacyHome, home: input.baseDir, scope: "all" }),
    catch: copyError,
  }).pipe(Effect.timed);
  if (files === undefined) return;
  yield* Effect.logInfo("copied T3 Code data into RSI Code", {
    from: legacyHome,
    ...files,
    durationMs: Duration.toMillis(filesDuration),
  });

  const legacyDbPath = path.join(legacyHome, "userdata", "statev2.sqlite");
  const dbPath = path.join(input.baseDir, "userdata", "statev2.sqlite");
  if ((yield* fs.exists(legacyDbPath)) && !(yield* fs.exists(dbPath))) {
    // The desktop keeps its loading screen past its readiness budget while these lines bracket the copy.
    yield* Effect.logInfo(`${DATABASE_MIGRATIONS_STARTED_MESSAGE}: copying the T3 Code database`, {
      from: legacyDbPath,
      bytes: (yield* fs.stat(legacyDbPath)).size,
    });
    // A killed copy leaves a partial snapshot as large as the database.
    for (const entry of yield* fs.readDirectory(path.dirname(dbPath))) {
      const pid = /^\.legacy-db-(\d+)-/.exec(entry)?.[1];
      if (pid !== undefined && !isProcessAlive(Number(pid)))
        yield* fs.remove(path.join(path.dirname(dbPath), entry), { recursive: true });
    }
    const [dbDuration] = yield* Effect.gen(function* () {
      const directory = yield* fs.makeTempDirectoryScoped({
        directory: path.dirname(dbPath),
        prefix: `.legacy-db-${process.pid}-`,
      });
      const snapshotPath = path.join(directory, "snapshot.sqlite");
      yield* snapshotDatabase(legacyDbPath, snapshotPath);
      // Never replace a database a concurrent first start already published.
      yield* fs.link(snapshotPath, dbPath).pipe(
        Effect.catchIf(
          (error) => error.reason._tag === "AlreadyExists",
          () => Effect.void,
        ),
      );
    }).pipe(
      Effect.scoped,
      Effect.mapError((cause) => (isLegacyHomeCopyError(cause) ? cause : copyError(cause))),
      Effect.timed,
    );
    yield* Effect.logInfo(`${DATABASE_MIGRATIONS_FINISHED_MESSAGE}: copied the T3 Code database`, {
      to: dbPath,
      bytes: (yield* fs.stat(dbPath)).size,
      durationMs: Duration.toMillis(dbDuration),
    });
  }
  yield* Effect.try({ try: () => finishLegacyHomeCopy(input.baseDir), catch: copyError });
});
