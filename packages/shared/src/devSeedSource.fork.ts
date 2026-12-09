import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as HostProcess from "./HostProcess.ts";
import { FORK_HOME_DIR_NAME } from "./legacyDataCopy.fork.ts";

export const FORK_SEED_DESCRIPTION = `Seed an empty worktree database on first start (read-only, via migrate-dev-db) if the source is at most 500 MiB: from ~/${FORK_HOME_DIR_NAME}, or ~/.t3 when ~/${FORK_HOME_DIR_NAME} is missing. On by default; --no-seed or T3CODE_DEV_SEED=0 skips it.`;

/** RSI Code's live database, which dev scripts read but never write. */
export const forkLiveDatabase = Effect.gen(function* () {
  const path = yield* Path.Path;
  return path.join(
    yield* HostProcess.HomeDirectory,
    FORK_HOME_DIR_NAME,
    "userdata",
    "statev2.sqlite",
  );
});

/** The live database dev data comes from: RSI Code's where `~/.rsicode` exists, else upstream's `~/.t3`. */
export const devSeedSource = Effect.fn("devSeedSource")(function* (upstreamSource?: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const forkHome = path.join(home, FORK_HOME_DIR_NAME);
  // Only a missing ~/.rsicode entry falls back: a dangling link or a probe error fails, never reading stale ~/.t3 data.
  const missing = yield* fs.stat(forkHome).pipe(
    Effect.as(false),
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      (error) =>
        fs.readLink(forkHome).pipe(
          Effect.as(false),
          Effect.catchIf(
            (linkError) => linkError.reason._tag === "NotFound",
            () => Effect.succeed(true),
          ),
          Effect.flatMap((absent) => (absent ? Effect.succeed(true) : Effect.fail(error))),
        ),
    ),
  );
  return missing
    ? (upstreamSource ?? path.join(home, ".t3", "userdata", "statev2.sqlite"))
    : yield* forkLiveDatabase;
});

/** dev-runner's seed source, probed only when called: a failed probe warns and names RSI Code's unreadable database, so the seed skips. */
export const forkDevRunnerSeedSource = (upstreamSource: string) =>
  Effect.fn("forkDevRunnerSeedSource")(function* () {
    return yield* devSeedSource(upstreamSource).pipe(
      Effect.catch((error) =>
        Effect.logWarning(
          `[dev-runner] cannot read ~/${FORK_HOME_DIR_NAME} (${error.message}); skipping database seeding.`,
        ).pipe(Effect.andThen(forkLiveDatabase)),
      ),
    );
  });
