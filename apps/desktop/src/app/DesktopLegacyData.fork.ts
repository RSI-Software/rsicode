// @effect-diagnostics nodeBuiltinImport:off - runs before Electron is ready, where nothing may yield.
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  FORK_HOME_DIR_NAME,
  copyLegacyHomeFiles,
  copyProfileOnce,
} from "@t3tools/shared/legacyDataCopy.fork";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import { FORK_USER_DATA_DIR_NAME, usesForkDesktopData } from "./DesktopDataPaths.fork.ts";

const isSet = (value: string | undefined) => (value?.trim() ?? "") !== "";

class LegacyDataCopyError extends Schema.TaggedError<LegacyDataCopyError>()("LegacyDataCopyError", {
  cause: Schema.Defect(),
}) {}

/**
 * First start copies stock T3 Code's Electron profile and the userdata files desktop main reads
 * before its window (RSI-1861). The backend copies the rest of `~/.t3`, the database included.
 * Must run before anything opens the profile or reads desktop settings.
 */
export const copyLegacyDesktopData = Effect.gen(function* () {
  const env = yield* HostProcess.Environment;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  if (
    !usesForkDesktopData({
      appVersion: Electron.app.getVersion(),
      platform: yield* HostProcess.Platform,
      isDevelopment: isSet(env.VITE_DEV_SERVER_URL),
    })
  )
    return;
  const [duration, copied] = yield* Effect.try({
    try: () => {
      const appData = Electron.app.getPath("appData");
      const profile = copyProfileOnce({
        from: NodePath.join(appData, "t3code-v2"),
        to: NodePath.join(appData, FORK_USER_DATA_DIR_NAME),
      });
      const state = isSet(env.T3CODE_HOME)
        ? undefined
        : copyLegacyHomeFiles({
            legacyHome: NodePath.join(homeDirectory, ".t3"),
            home: NodePath.join(homeDirectory, FORK_HOME_DIR_NAME),
            scope: "desktop",
          });
      return { profile, state };
    },
    catch: (cause) => new LegacyDataCopyError({ cause }),
  }).pipe(Effect.timed);
  if (copied.profile !== undefined || copied.state !== undefined)
    yield* Effect.logInfo("copied T3 Code data into RSI Code", {
      ...copied,
      durationMs: Duration.toMillis(duration),
    });
}).pipe(
  Effect.catch((error) =>
    Effect.logWarning("could not copy T3 Code data into RSI Code", { cause: error.cause }),
  ),
);
