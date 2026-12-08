import * as HostProcess from "@t3tools/shared/HostProcess";
import { FORK_HOME_DIR_NAME } from "@t3tools/shared/legacyDataCopy.fork";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

/**
 * Seeds an empty worktree database from RSI Code's live data before upstream's `~/.t3` seed,
 * which then finds the database and skips. Upstream's seed still runs when this one leaves it
 * empty: no RSI Code data, too large, or a failed seed.
 */
export const seedFromForkHome = Effect.fn("dev-runner.seedFromForkHome")(function* <E, R>(
  input: {
    readonly seed: boolean;
    readonly stateDir: string;
    readonly worktreeHome: string;
    readonly maxBytes: number;
    readonly env: NodeJS.ProcessEnv;
  },
  runRepoScript: (
    script: string,
    args: ReadonlyArray<string>,
    env: NodeJS.ProcessEnv,
  ) => Effect.Effect<void, E, R>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const exists = (file: string) => fs.exists(file).pipe(Effect.orElseSucceed(() => false));
  if (
    !input.seed ||
    (yield* exists(path.join(input.stateDir, "statev2.sqlite"))) ||
    (yield* exists(path.join(input.stateDir, "state.sqlite")))
  ) {
    return;
  }
  const home = yield* HostProcess.HomeDirectory;
  const source = path.join(home, FORK_HOME_DIR_NAME, "userdata", "statev2.sqlite");
  const info = yield* fs.stat(source).pipe(Effect.option);
  if (Option.isNone(info)) return;
  if (Number(info.value.size) > input.maxBytes) {
    yield* Effect.logWarning(
      `[dev-runner] ${source} exceeds 500 MiB; skipping its automatic seed. Run \`vp run migrate-dev-db\` manually with dev stopped if needed.`,
    );
    return;
  }
  yield* Effect.logInfo(
    `[dev-runner] seeding ${input.worktreeHome} from ${source} (read-only). --no-seed or T3CODE_DEV_SEED=0 skips this.`,
  );
  yield* runRepoScript(
    "apps/server/scripts/migrate-dev-db.ts",
    ["--base-dir", input.worktreeHome, "--source", source],
    input.env,
  );
});
