import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Layer from "effect/Layer";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopConfig from "./DesktopConfig.ts";
import { resolveUserDataPath } from "./DesktopUserData.ts";
const appVersion = "0.1.15-rsi-nightly.20261208.1";
const defaultInput = {
  dirname: "/repo/apps/desktop/dist-electron",
  homeDirectory: "/home/alice",
  platform: "linux",
  processArch: "x64",
  appVersion,
  appPath: "/opt/rsicode/resources/app.asar",
  isPackaged: false,
  resourcesPath: "/opt/rsicode/resources",
  runningUnderArm64Translation: false,
} satisfies DesktopEnvironment.MakeDesktopEnvironmentInput;
const makeEnvironmentLayer = (
  overrides: Partial<DesktopEnvironment.MakeDesktopEnvironmentInput> = {},
  env: Record<string, string | undefined> = {},
) =>
  DesktopEnvironment.layer({
    ...defaultInput,
    ...overrides,
  }).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest(env))));
const makeEnvironment = (
  overrides: Partial<DesktopEnvironment.MakeDesktopEnvironmentInput> = {},
  env: Record<string, string | undefined> = {},
) =>
  DesktopEnvironment.DesktopEnvironment.pipe(Effect.provide(makeEnvironmentLayer(overrides, env)));
describe("DesktopEnvironment", () => {
  it.effect("a dev profile override wins in development and is ignored when packaged", () =>
    Effect.gen(function* () {
      const override = { T3CODE_DEV_ELECTRON_USER_DATA: "/repo/.t3/electron" };
      const dev = yield* makeEnvironment(
        {},
        { ...override, VITE_DEV_SERVER_URL: "http://localhost:5173" },
      );
      assert.equal(yield* resolveUserDataPath(dev), "/repo/.t3/electron");
      const packaged = yield* makeEnvironment({ isPackaged: true }, override);
      assert.isTrue(Option.isNone(packaged.devElectronUserData));
      assert.equal(yield* resolveUserDataPath(packaged), "/home/alice/.config/rsicode");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodePath.layerPosix,
          FileSystem.layerNoop({ exists: () => Effect.succeed(false) }),
        ),
      ),
    ),
  );
  it.effect("keeps RSI Code production state in ~/.rsicode, apart from development state", () =>
    Effect.gen(function* () {
      const development = yield* makeEnvironment(
        {},
        { VITE_DEV_SERVER_URL: "http://localhost:5173" },
      );
      const production = yield* makeEnvironment();
      const explicit = yield* makeEnvironment({}, { T3CODE_HOME: "/data/t3" });
      assert.equal(development.stateDir, "/home/alice/.t3/dev");
      assert.equal(production.stateDir, "/home/alice/.rsicode/userdata");
      assert.equal(explicit.stateDir, "/data/t3/userdata");
    }),
  );
  it.effect("keeps devtools on by default and lets a dev run opt out", () =>
    Effect.gen(function* () {
      const defaults = yield* makeEnvironment({}, { VITE_DEV_SERVER_URL: "http://localhost:5173" });
      assert.equal(defaults.devToolsEnabled, true);
      for (const value of ["0", "false", "off"]) {
        const environment = yield* makeEnvironment(
          {},
          { VITE_DEV_SERVER_URL: "http://localhost:5173", T3CODE_DESKTOP_DEVTOOLS: value },
        );
        assert.equal(environment.devToolsEnabled, false, value);
      }
    }),
  );
});
