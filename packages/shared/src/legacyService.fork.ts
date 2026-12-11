// oxlint-disable effecttsgo/node-builtin-import -- desktop main runs this before its backend starts.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as HostProcess from "./HostProcess.ts";
import { FORK_HOME_DIR_NAME, isLegacyForkInstall, readText } from "./legacyDataCopy.fork.ts";

// macOS and Windows reuse T3 Code's launchd label and task file; only the systemd unit was renamed.
export const LEGACY_UNIT_FILE = "t3code.service";

const messages = {
  retire: (unit: string) => `Could not stop and disable ${unit}. Run the command again to retry.`,
  inside: (unit: string) =>
    `This runs inside ${unit}, and stopping it would end this command. Run it from a terminal outside T3 Code.`,
  install: (unit: string) =>
    `The install failed after ${unit} was stopped and disabled. Run the command again, or run \`systemctl --user enable --now ${unit}\` to bring the old server back.`,
};

export class LegacyServiceError extends Schema.TaggedError<LegacyServiceError>()(
  "LegacyServiceError",
  {
    stage: Schema.Literals(["retire", "inside", "install"]),
    unit: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message() {
    return messages[this.stage](this.unit);
  }
}

const systemctl = (args: ReadonlyArray<string>) =>
  Effect.try({
    try: () => {
      const result = NodeChildProcess.spawnSync(
        "systemctl",
        ["--user", ...args, LEGACY_UNIT_FILE],
        { encoding: "utf8", timeout: 30_000 },
      );
      if (result.error !== undefined) throw result.error;
      if (result.status !== 0) throw result;
      return result.stdout;
    },
    catch: (cause) => new LegacyServiceError({ stage: "retire", unit: LEGACY_UNIT_FILE, cause }),
  });

const assignments = (words: ReadonlyArray<string>): Record<string, string> =>
  Object.fromEntries(
    words.flatMap((word) => {
      const at = word.indexOf("=");
      return at > 0 ? [[word.slice(0, at), word.slice(at + 1)]] : [];
    }),
  );

/**
 * The old fork build's `t3code.service`, as systemd loaded it, when it serves `~/.t3` and still
 * runs or starts at login, and `baseDir` is RSI Code's default home. Stock T3 Code's unit is not one.
 * A user manager systemd cannot reach, as on a host with no login session, runs none.
 * Its `env` is the unit's, its `EnvironmentFile`s over it, then `~/.t3/service.env` over both.
 */
export const findLegacyUnit = Effect.fn("LegacyService.find")(function* (input: {
  readonly homeDirectory: string;
  readonly baseDir: string;
}) {
  const legacyHome = NodePath.join(input.homeDirectory, ".t3");
  if (input.baseDir !== NodePath.join(input.homeDirectory, FORK_HOME_DIR_NAME)) return undefined;
  if ((yield* HostProcess.Platform) !== "linux" || !isLegacyForkInstall(legacyHome))
    return undefined;
  const shown = yield* systemctl([
    "show",
    "--property=Environment,EnvironmentFiles,FragmentPath,DropInPaths,UnitFileState,ActiveState",
  ]).pipe(Effect.orElseSucceed(() => undefined));
  if (shown === undefined) return undefined;
  const lines = shown.split("\n");
  const properties = assignments(lines);
  const fileEnv = lines
    .filter((line) => line.startsWith("EnvironmentFiles="))
    .map((line) => line.slice("EnvironmentFiles=".length).replace(/ \(ignore_errors=\w+\)$/, ""))
    .map((file) => NodeUtil.parseEnv(readText(file)) as Record<string, string>);
  // `systemctl show` quotes an assignment that holds spaces.
  const unitEnv = assignments(
    [...(properties.Environment ?? "").matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)].map(
      (match) => match[1] ?? match[2] ?? "",
    ),
  );
  const live =
    properties.UnitFileState === "enabled" ||
    ["active", "activating", "reloading"].includes(properties.ActiveState ?? "");
  if (!properties.FragmentPath || unitEnv.T3CODE_HOME !== legacyHome || !live) return undefined;
  const serviceEnv = readText(NodePath.join(legacyHome, "service.env"));
  return {
    fragmentPath: properties.FragmentPath,
    dropInPaths: (properties.DropInPaths ?? "").split(/\s+/).filter(Boolean),
    env: Object.assign(
      { ...unitEnv },
      ...fileEnv,
      NodeUtil.parseEnv(serviceEnv) as Record<string, string>,
    ),
  };
});

/** Stops and disables the old server, so one server owns the port and its id can move over. */
export const retireLegacyUnit = Effect.fn("LegacyService.retire")(function* () {
  yield* systemctl(["disable", "--now"]);
});
