// oxlint-disable effecttsgo/node-builtin-import -- runs before Electron is ready, where nothing may yield.
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  FORK_HOME_DIR_NAME,
  copyLegacyHomeFiles,
  copyProfileOnce,
  readText,
} from "@t3tools/shared/legacyDataCopy.fork";
import { findLegacyUnit, retireLegacyUnit } from "@t3tools/shared/legacyService.fork";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import { FORK_USER_DATA_DIR_NAME, usesForkDesktopData } from "./DesktopDataPaths.fork.ts";
import type * as DesktopEnvironment from "./DesktopEnvironment.ts";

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

/**
 * The desktop serves RSI Code in-app, so it stops and disables a live old fork `t3code.service`
 * before it picks its port; its backend then copies `~/.t3` and keeps the id. Returns that
 * service's port, kept for later starts, so saved endpoints still reach it. A failure is logged;
 * the next start retries.
 */
export const retireLegacyService = Effect.fn("desktop.legacy_service.retire")(
  function* (
    environment: Pick<
      DesktopEnvironment.DesktopEnvironment["Service"],
      "appVersion" | "platform" | "isDevelopment" | "homeDirectory" | "baseDir"
    >,
  ) {
    if (!usesForkDesktopData(environment)) return Option.none<number>();
    const fs = yield* FileSystem.FileSystem;
    const portFile = NodePath.join(environment.baseDir, "legacy-service-port");
    const unit = yield* findLegacyUnit(environment);
    if (unit === undefined)
      return Option.filter(Option.some(Number(readText(portFile))), (port) => port > 0);
    // Read before the stop: the desktop's own T3CODE_PORT still wins over it.
    const port = yield* Config.Port("T3CODE_PORT")
      .pipe(Config.option)
      .parse(ConfigProvider.fromEnv({ env: unit.env }))
      .pipe(Effect.orElseSucceed(() => Option.none<number>()));
    yield* retireLegacyUnit();
    if (Option.isSome(port))
      yield* fs
        .makeDirectory(environment.baseDir, { recursive: true })
        .pipe(Effect.andThen(fs.writeFileString(portFile, String(port.value))), Effect.ignore);
    yield* Effect.logInfo("stopped and disabled the old T3 Code service", { port });
    return port;
  },
  Effect.catchTags({
    LegacyServiceError: (error) =>
      Effect.logWarning("could not retire the old T3 Code service", {
        stage: error.stage,
        unit: error.unit,
      }).pipe(Effect.as(Option.none<number>())),
  }),
);
