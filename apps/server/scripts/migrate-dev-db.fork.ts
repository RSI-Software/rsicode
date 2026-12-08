import * as HostProcess from "@t3tools/shared/HostProcess";
import { FORK_HOME_DIR_NAME } from "@t3tools/shared/legacyDataCopy.fork";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

export const FORK_SOURCE_DESCRIPTION = `Source database. Defaults to ~/${FORK_HOME_DIR_NAME}/userdata/statev2.sqlite, or ~/.t3/userdata/statev2.sqlite when ~/${FORK_HOME_DIR_NAME} is missing.`;
export const FORK_COMMAND_DESCRIPTION = `Rebuild the worktree dev database from a pruned snapshot of the live ~/${FORK_HOME_DIR_NAME} (else ~/.t3) data, then run migrations.`;

export class ForkLiveHomeError extends Schema.TaggedError<ForkLiveHomeError>()(
  "ForkLiveHomeError",
  {},
) {
  override get message(): string {
    return `Refusing to write RSI Code's live ~/${FORK_HOME_DIR_NAME} database. Use an isolated --base-dir.`;
  }
}

const forkLiveHome = Effect.gen(function* () {
  const path = yield* Path.Path;
  return path.join(yield* HostProcess.HomeDirectory, FORK_HOME_DIR_NAME);
});

/** Where RSI Code is installed, its live database is the default source, not upstream's `~/.t3`. */
export const forkDevDbSource = Effect.fn("migrate-dev-db.forkDevDbSource")(function* (
  source: Option.Option<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* forkLiveHome;
  // Without RSI Code installed, upstream's `~/.t3` default stays.
  if (Option.isNone(source) && !(yield* fs.exists(home).pipe(Effect.orElseSucceed(() => false))))
    return {};
  const result: { readonly source?: string } = {
    source: Option.getOrElse(source, () => path.join(home, "userdata", "statev2.sqlite")),
  };
  return result;
});

/** Upstream's guards protect only `~/.t3`; this refuses a path that is, or links to, RSI Code's live database or its WAL files. */
export const refuseForkLiveDatabase = Effect.fn("migrate-dev-db.refuseForkLiveDatabase")(function* (
  databasePath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const live = path.join(yield* forkLiveHome, "userdata", "statev2.sqlite");
  // stat follows symlinks, and a hard link shares the inode.
  const identity = (file: string) =>
    fs.stat(file).pipe(
      Effect.map((info) => Option.map(info.ino, (ino) => `${info.dev}:${ino}`)),
      Effect.orElseSucceed(() => Option.none<string>()),
    );
  // A symlinked ancestor can name the live database before it or its folder exists.
  const resolve = (file: string): Effect.Effect<string> =>
    fs
      .realPath(file)
      .pipe(
        Effect.catch(() =>
          path.dirname(file) === file
            ? Effect.succeed(file)
            : Effect.map(resolve(path.dirname(file)), (dir) => path.join(dir, path.basename(file))),
        ),
      );
  const target = yield* identity(databasePath);
  const liveIdentities = yield* Effect.forEach([live, `${live}-wal`, `${live}-shm`], identity);
  if (
    (yield* resolve(databasePath)) === (yield* resolve(live)) ||
    (Option.isSome(target) &&
      liveIdentities.some(
        (candidate) => Option.isSome(candidate) && candidate.value === target.value,
      ))
  ) {
    return yield* new ForkLiveHomeError();
  }
});
