import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { LegacyServiceError } from "@t3tools/shared/legacyService.fork";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { afterEach, vi } from "vite-plus/test";

import { readServiceEnv, writeServiceEnv } from "../cli/service.ts";
import { retireLegacyServiceFirst } from "./legacyService.fork.ts";

// An RSI Code build; this checkout's version is stock.
vi.mock("../legacyHome.fork.ts", () => ({ usesForkServerHome: () => true }));
afterEach(() => vi.unstubAllEnvs());
const isLegacyServiceError = Schema.is(LegacyServiceError);

/** A temp HOME holding an old fork install, its `t3code.service`, and a fake `systemctl`. */
const setup = Effect.fn(function* (input: {
  readonly legacyVersion?: string;
  readonly legacyEnv?: string;
  readonly unitHome?: string;
  readonly unitFile?: string;
  readonly unitState?: ReadonlyArray<string>;
  readonly failOn?: string;
  readonly serviceUnit?: string;
  readonly shownExtra?: (homeDirectory: string) => string;
  readonly refuse?: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeDirectory = yield* fs.makeTempDirectoryScoped({ prefix: "rsicode-legacy-service-" });
  const legacyHome = path.join(homeDirectory, ".t3");
  const unitDir = path.join(homeDirectory, ".config/systemd/user");
  const baseDir = path.join(homeDirectory, ".rsicode");
  // Where BootService installs, which need not be the old unit's directory.
  const newUnitDir = path.join(homeDirectory, ".local/share/systemd/user");
  const bin = path.join(homeDirectory, "bin");
  yield* fs.makeDirectory(path.join(unitDir, "t3code.service.d"), { recursive: true });
  yield* fs.makeDirectory(path.join(legacyHome, "userdata"), { recursive: true });
  yield* fs.makeDirectory(bin);
  yield* fs.writeFileString(
    path.join(unitDir, "t3code.service"),
    (input.unitFile ?? "").replace("~/.t3", legacyHome),
  );
  yield* fs.writeFileString(path.join(legacyHome, "service.env"), input.legacyEnv ?? "");
  yield* fs.writeFileString(
    path.join(legacyHome, "userdata/desktop-last-started-version"),
    input.legacyVersion ?? "0.1.15-hyprws.3",
  );
  const dropIns = ["override.conf", "limits.conf", "home.conf", "exec.conf"].map((name) =>
    path.join(unitDir, "t3code.service.d", name),
  );
  for (const dropIn of dropIns) yield* fs.writeFileString(dropIn, "old");
  // What systemd loaded, which may differ from the unit file's text.
  const shown = [
    `Environment=T3CODE_HOME=${input.unitHome ?? legacyHome} T3_BOOT_SERVICE_UNIT=t3code.service`,
    `FragmentPath=${unitDir}/t3code.service`,
    `DropInPaths=${dropIns.join(" ")}`,
    ...(input.unitState ?? ["UnitFileState=enabled", "ActiveState=active"]),
    ...(input.shownExtra === undefined ? [] : [input.shownExtra(homeDirectory)]),
  ]
    .map((line) => `'${line}'`)
    .join(" ");
  yield* fs.writeFileString(
    path.join(bin, "systemctl"),
    [
      "#!/bin/sh",
      `echo "$@" >> "${bin}/calls"`,
      `case "$2" in ${input.failOn ?? "none"}) echo boom >&2; exit 1;; show) printf '%s\\n' ${shown};; esac`,
    ].join("\n"),
  );
  yield* fs.chmod(path.join(bin, "systemctl"), 0o755);
  vi.stubEnv("PATH", bin);
  const calls = fs.readFileString(path.join(bin, "calls")).pipe(Effect.orElseSucceed(() => ""));
  const install = (explicitBaseDir = Option.none<string>(), fail = false) =>
    Effect.gen(function* () {
      // Install runs only once the old server is off.
      const before = yield* calls;
      return fail ? yield* Effect.fail("install failed") : before;
    }).pipe(
      retireLegacyServiceFirst(
        explicitBaseDir,
        { read: readServiceEnv, write: writeServiceEnv },
        input.refuse
          ? Effect.fail("refused")
          : Effect.succeed(path.join(newUnitDir, "rsicode.service")),
      ),
      Effect.provideService(HostProcess.HomeDirectory, homeDirectory),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Environment, {
        T3_BOOT_SERVICE_UNIT: input.serviceUnit,
        // The old unit sets its home for everything it runs.
        T3CODE_HOME: input.serviceUnit === undefined ? undefined : legacyHome,
      }),
    );
  return { fs, path, newUnitDir, baseDir, dropIns, calls, install };
});

const RETIRE = "--user disable --now t3code.service\n";

it.effect(
  "a first install takes over the old unit's drop-ins and port, then retires it first",
  () =>
    Effect.gen(function* () {
      const { fs, path, newUnitDir, baseDir, dropIns, install } = yield* setup({
        legacyEnv: "T3CODE_LAN=false\nT3CODE_PORT=4000\n",
      });
      const [, , home, exec] = dropIns;
      yield* fs.makeDirectory(path.join(newUnitDir, "rsicode.service.d"), { recursive: true });
      yield* fs.writeFileString(path.join(newUnitDir, "rsicode.service.d/limits.conf"), "mine");
      // A copy taken while the old server still wrote, which no RSI Code server used.
      yield* fs.makeDirectory(path.join(baseDir, "userdata"), { recursive: true });
      yield* fs.writeFileString(path.join(baseDir, "userdata/statev2.sqlite"), "stale");
      yield* fs.writeFileString(home!, "[Service]\nEnvironment=T3CODE_HOME=/old\n");
      yield* fs.writeFileString(exec!, "[Service]\nExecStart=\nExecStart=/old/t3 serve\n");

      assert.include(yield* install(), RETIRE);
      assert.equal(
        yield* fs.readFileString(path.join(baseDir, "service.env")),
        "T3CODE_LAN=false\nT3CODE_PORT=4000\n",
      );
      assert.deepStrictEqual(
        (yield* fs.readDirectory(path.join(newUnitDir, "rsicode.service.d"))).toSorted(),
        ["limits.conf", "override.conf"],
      );
      assert.equal(
        yield* fs.readFileString(path.join(newUnitDir, "rsicode.service.d/limits.conf")),
        "mine",
      );
      assert.isFalse(yield* fs.exists(path.join(baseDir, "userdata")));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect.each([
  { label: "nothing set listens on the network", legacyEnv: "", expected: "T3CODE_LAN=true\n" },
  {
    label: "LAN off as no stays off",
    legacyEnv: "T3CODE_LAN=no\n",
    expected: "T3CODE_LAN=false\n",
  },
  {
    label: "LAN off in an EnvironmentFile stays off",
    legacyEnv: "",
    shownExtra: (homeDirectory: string) =>
      `EnvironmentFiles=${homeDirectory}/t3.env (ignore_errors=yes)`,
    unitEnvFile: "T3CODE_LAN=false\n",
    expected: "T3CODE_LAN=false\n",
  },
  {
    label: "a host stays",
    legacyEnv: "T3CODE_HOST=127.0.0.1\n",
    expected: "T3CODE_HOST=127.0.0.1\n",
  },
])("the old service's bind carries over: $label", (input) =>
  Effect.gen(function* () {
    const { fs, path, baseDir, install } = yield* setup(input);
    if (input.unitEnvFile !== undefined)
      yield* fs.writeFileString(path.join(path.dirname(baseDir), "t3.env"), input.unitEnvFile);
    yield* install();
    assert.equal(yield* fs.readFileString(path.join(baseDir, "service.env")), input.expected);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect.each([
  { label: "stock T3 Code's unit", legacyVersion: "0.1.15" },
  // systemd ignores the commented line; only what it loaded decides.
  {
    label: "a unit for another home with a commented default home",
    unitHome: "/srv/other/.t3",
    unitFile:
      "[Service]\nEnvironment=T3CODE_HOME=/srv/other/.t3\n# Environment=T3CODE_HOME=~/.t3\n",
  },
  { label: "a retired unit", unitState: ["UnitFileState=disabled", "ActiveState=inactive"] },
  // No login session: no user manager, so no old unit runs.
  { label: "an unreachable user manager", failOn: "show" },
  { label: "an install into another home", explicitBaseDir: "/scratch/.rsicode" },
])("$label is left alone", (input) =>
  Effect.gen(function* () {
    const { fs, path, baseDir, calls, install } = yield* setup(input);
    yield* install(Option.fromUndefinedOr(input.explicitBaseDir));
    assert.notInclude(yield* calls, "disable");
    assert.isFalse(yield* fs.exists(path.join(baseDir, "service.env")));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("a refused install leaves the old unit running", () =>
  Effect.gen(function* () {
    const { calls, install } = yield* setup({ refuse: true });
    assert.equal(yield* Effect.flip(install()), "refused");
    assert.notInclude(yield* calls, "disable");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect.each([
  { label: "a failed retirement", failOn: "disable", stage: "retire", says: "Could not stop" },
  {
    label: "a run inside the old unit",
    serviceUnit: "t3code.service",
    stage: "inside",
    says: "outside",
  },
  { label: "a failed install", fail: true, stage: "install", says: "enable --now t3code.service" },
])("$label fails with its stage, never systemd's output", (input) =>
  Effect.gen(function* () {
    const { install } = yield* setup(input);
    const error = yield* Effect.flip(install(Option.none(), input.fail));
    if (!isLegacyServiceError(error)) return assert.fail(String(error));
    assert.equal(error.stage, input.stage);
    assert.include(error.message, input.says);
    assert.notInclude(error.message, "boom");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
