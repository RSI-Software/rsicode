import * as HostProcess from "@t3tools/shared/HostProcess";
import { FORK_HOME_DIR_NAME } from "@t3tools/shared/legacyDataCopy.fork";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

export const FORK_SEED_DESCRIPTION = `Seed an empty worktree database on first start (read-only, via migrate-dev-db) if the source is at most 500 MiB: from ~/${FORK_HOME_DIR_NAME}, or ~/.t3 when ~/${FORK_HOME_DIR_NAME} is missing. On by default; --no-seed or T3CODE_DEV_SEED=0 skips it.`;

/**
 * Seeds an empty worktree database from RSI Code's live `~/.rsicode` data. Where RSI Code is
 * installed, it also turns off upstream's seed, whose `~/.t3` is a stale stock T3 install here.
 */
export const seedFromForkHome = Effect.fn("dev-runner.seedFromForkHome")(function* <E, R>(
  input: {
    readonly mode: string;
    readonly seed: boolean;
    readonly worktreeHome: string | undefined;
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
  const forkHome = path.join(yield* HostProcess.HomeDirectory, FORK_HOME_DIR_NAME);
  const owned: { readonly seed?: boolean } = { seed: false };
  if (!(yield* exists(forkHome))) return {};
  if (!input.seed || input.worktreeHome === undefined || input.mode === "dev:web") return owned;
  const stateDir = path.join(input.worktreeHome, "userdata");
  if (
    (yield* exists(path.join(stateDir, "statev2.sqlite"))) ||
    (yield* exists(path.join(stateDir, "state.sqlite")))
  ) {
    return owned;
  }
  const source = path.join(forkHome, "userdata", "statev2.sqlite");
  const info = yield* fs.stat(source).pipe(Effect.option);
  if (Option.isNone(info)) return owned;
  if (Number(info.value.size) > input.maxBytes) {
    yield* Effect.logWarning(
      `[dev-runner] ${source} exceeds 500 MiB; skipping its automatic seed. Run \`vp run migrate-dev-db\` manually with dev stopped if needed.`,
    );
    return owned;
  }
  yield* Effect.logInfo(
    `[dev-runner] seeding ${input.worktreeHome} from ${source} (read-only). --no-seed or T3CODE_DEV_SEED=0 skips this.`,
  );
  yield* runRepoScript(
    "apps/server/scripts/migrate-dev-db.ts",
    ["--base-dir", input.worktreeHome, "--source", source],
    input.env,
  );
  return owned;
});
