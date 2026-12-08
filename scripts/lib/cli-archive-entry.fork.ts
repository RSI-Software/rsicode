import { forkRuntimeEntryName } from "@t3tools/shared/cliLauncherName.fork";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

/**
 * Names a fork Linux archive's executable `rsicode` (RSI-1887). Updaters that predate it unpack the
 * archive and run `<version>/t3`, so `t3` stays as a link to it.
 */
export const stageForkCliEntry = Effect.fn("stageForkCliEntry")(function* (
  executablePath: string,
  version: string,
  platform: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const name = forkRuntimeEntryName(version, platform);
  if (name !== "rsicode") return;
  yield* fs.rename(executablePath, path.join(path.dirname(executablePath), name));
  yield* fs.symlink(name, executablePath);
});

class ForkCliEntryError extends Schema.TaggedError<ForkCliEntryError>()("ForkCliEntryError", {
  message: Schema.String,
}) {}

/** Release smoke: a fork Linux archive runs `rsicode`, and its `t3` links to it. */
export const checkForkCliEntry = Effect.fn("checkForkCliEntry")(function* (
  contentDir: string,
  version: string,
  platform: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const name = forkRuntimeEntryName(version, platform);
  if (name !== "rsicode") return;
  const entry = yield* fs.stat(path.join(contentDir, name)).pipe(Effect.option);
  const link = yield* fs.readLink(path.join(contentDir, "t3")).pipe(Effect.option);
  if (Option.getOrUndefined(entry)?.type !== "File" || Option.getOrUndefined(link) !== name) {
    return yield* new ForkCliEntryError({
      message: `the archive must hold ${name}, with t3 linking to it`,
    });
  }
});
