import * as HostProcess from "@t3tools/shared/HostProcess";
import { FORK_HOME_DIR_NAME } from "@t3tools/shared/legacyDataCopy.fork";
import {
  LEGACY_UNIT_FILE,
  LegacyServiceError,
  findLegacyUnit,
  retireLegacyUnit,
} from "@t3tools/shared/legacyService.fork";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

import { usesForkServerHome } from "../legacyHome.fork.ts";
import { SERVICE_UNIT_ENV } from "./serviceProtocol.ts";

type FileEffect<A> = Effect.Effect<
  A,
  PlatformError.PlatformError,
  FileSystem.FileSystem | Path.Path
>;

/** The CLI's own `service.env` reader and writer, passed in so this never imports the CLI. */
interface ServiceEnv {
  readonly read: (baseDir: string) => FileEffect<{ readonly entries: Record<string, string> }>;
  readonly write: (
    baseDir: string,
    entries: Record<string, string | undefined>,
  ) => FileEffect<void>;
}

/**
 * `rsicode service install` beside a live old fork `t3code.service`: once `check` passes, a first
 * install takes over its drop-ins, bind, and port, then stops and disables it, all before
 * `install` reads `~/.t3`. The copy, the id, and the install then run as if no old server ran.
 * A failed install after that says how to bring the old server back.
 */
export const retireLegacyServiceFirst =
  <EC, RC>(
    explicitBaseDir: Option.Option<string>,
    serviceEnv: ServiceEnv,
    /** The install's own refusals, run without copying `~/.t3`; returns its unit path. */
    check: Effect.Effect<string, EC, RC>,
  ) =>
  <A, E, R>(install: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const env = yield* HostProcess.Environment;
      // The old unit sets T3CODE_HOME itself; that home is not one the user chose.
      const inside = env[SERVICE_UNIT_ENV] === LEGACY_UNIT_FILE;
      const explicit =
        Option.isSome(explicitBaseDir) || (!inside && (env.T3CODE_HOME?.trim() ?? "") !== "");
      if (explicit || !usesForkServerHome()) return yield* install;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const homeDirectory = yield* HostProcess.HomeDirectory;
      const baseDir = path.join(homeDirectory, FORK_HOME_DIR_NAME);
      const unit = yield* findLegacyUnit({ homeDirectory, baseDir });
      if (unit === undefined) return yield* install;
      if (inside) {
        return yield* new LegacyServiceError({ stage: "inside", unit: LEGACY_UNIT_FILE });
      }
      const unitPath = yield* check;
      if (unitPath !== "" && !(yield* fs.exists(unitPath))) {
        yield* fs.makeDirectory(`${unitPath}.d`, { recursive: true });
        for (const source of unit.dropInPaths) {
          const target = path.join(`${unitPath}.d`, path.basename(source));
          if (yield* fs.exists(target)) continue;
          // These would run the old binary or point RSI Code back at T3 Code's home.
          if (/^\s*ExecStart\s*=|T3CODE_HOME=/m.test(yield* fs.readFileString(source))) continue;
          yield* fs.copyFile(source, target);
        }
        const current = (yield* serviceEnv.read(baseDir)).entries;
        // Parsed as the server parses it; T3 Code's service listened on the local network by default.
        const lan = yield* Config.Boolean("T3CODE_LAN")
          .pipe(Config.option)
          .parse(ConfigProvider.fromEnv({ env: unit.env }))
          .pipe(Effect.orElseSucceed(() => Option.none<boolean>()));
        const host = unit.env.T3CODE_HOST;
        const keepsBind = current.T3CODE_LAN === undefined && current.T3CODE_HOST === undefined;
        yield* serviceEnv.write(baseDir, {
          ...(keepsBind && {
            T3CODE_HOST: host,
            T3CODE_LAN: Option.isSome(lan)
              ? String(lan.value)
              : host === undefined
                ? "true"
                : undefined,
          }),
          ...(current.T3CODE_PORT === undefined && { T3CODE_PORT: unit.env.T3CODE_PORT }),
        });
      }
      yield* retireLegacyUnit();
      // A copy no RSI Code server has used was taken while the old server wrote; take it again.
      const userdata = path.join(baseDir, "userdata");
      if (!(yield* fs.exists(path.join(userdata, "environment-id"))))
        yield* fs.remove(userdata, { recursive: true, force: true });
      return yield* install.pipe(
        Effect.mapError(
          (cause) => new LegacyServiceError({ stage: "install", unit: LEGACY_UNIT_FILE, cause }),
        ),
      );
    }).pipe(Effect.withSpan("LegacyService.takeOver"));
