import { forkRuntimeEntryName } from "@t3tools/shared/cliLauncherName.fork";
import { FORK_MACHINE_NAME } from "@t3tools/shared/forkIdentity";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

/**
 * A fork Linux version runs `rsicode`; its archive keeps a `t3` link for updaters that predate it
 * (RSI-1887). Archives and installs that predate it hold only `t3`, so link `rsicode` to that.
 */
export const linkLegacyForkEntry = Effect.fn("cloud.pinned_runtime.link_legacy_entry")(
  function* (
    fs: FileSystem.FileSystem,
    path: Path.Path,
    versionDir: string,
    version: string,
    platform: NodeJS.Platform,
  ) {
    const entry = path.join(versionDir, FORK_MACHINE_NAME);
    if (forkRuntimeEntryName(version, platform) !== FORK_MACHINE_NAME) return;
    if ((yield* fs.exists(entry)) || !(yield* fs.exists(path.join(versionDir, "t3")))) return;
    yield* fs.symlink("t3", entry);
  },
  (effect) => Effect.ignore(effect),
);

/** Whether `relative`, under the versions folder, is `<version>/rsicode`. */
export const isForkVersionExecutable = (path: Path.Path, relative: string) =>
  !path.isAbsolute(relative) &&
  new RegExp(`^(?!\\.\\.)[^\\\\/]+[\\\\/]${FORK_MACHINE_NAME}$`).test(relative);

/** A launcher link, never a version's own `t3 -> rsicode` link that a nightly .11 update runs. */
export const readLauncherLink = Effect.fn("cloud.pinned_runtime.read_launcher_link")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  launchedAs: string,
) {
  const versionsDir = path.dirname(path.dirname(path.resolve(launchedAs)));
  if (
    path.basename(versionsDir) === "versions" &&
    path.basename(path.dirname(versionsDir)) === "runtime"
  ) {
    return Option.none<string>();
  }
  return yield* fs.readLink(launchedAs).pipe(Effect.option);
});
