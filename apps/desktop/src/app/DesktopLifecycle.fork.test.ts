import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as HostProcess from "@t3tools/shared/HostProcess";

import type * as Electron from "electron";

import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopLifecycle from "./DesktopLifecycle.ts";
import * as DesktopShutdown from "./DesktopShutdown.ts";
import * as DesktopState from "./DesktopState.ts";

const relaunchOptions = (env: NodeJS.ProcessEnv) =>
  Effect.gen(function* () {
    const relaunched = yield* Deferred.make<Electron.RelaunchOptions>();
    const layer = Layer.mergeAll(
      Layer.succeed(ElectronApp.ElectronApp, {
        relaunch: (options: Electron.RelaunchOptions) =>
          Deferred.succeed(relaunched, options).pipe(Effect.asVoid),
        exit: () => Effect.void,
      } as unknown as ElectronApp.ElectronApp["Service"]),
      Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
        isDevelopment: false,
      } as DesktopEnvironment.DesktopEnvironment["Service"]),
      Layer.succeed(DesktopWindow.DesktopWindow, {
        flushMainWindowBounds: Effect.void,
      } as DesktopWindow.DesktopWindow["Service"]),
      Layer.succeed(ElectronTheme.ElectronTheme, {} as ElectronTheme.ElectronTheme["Service"]),
      DesktopShutdown.layer,
      DesktopState.layer,
    );
    return yield* Effect.gen(function* () {
      yield* (yield* DesktopShutdown.DesktopShutdown).markComplete;
      yield* DesktopLifecycle.make.relaunch("background service changed");
      return yield* Deferred.await(relaunched);
    }).pipe(
      Effect.provide(layer),
      Effect.provideService(HostProcess.Environment, env),
      Effect.provideService(HostProcess.ExecutablePath, "/tmp/.mount_rsiAbc/rsicode"),
      Effect.provideService(HostProcess.Arguments, ["/tmp/.mount_rsiAbc/rsicode", "--no-sandbox"]),
    );
  });

describe("DesktopLifecycle relaunch", () => {
  it.effect("relaunches an AppImage through its file, since its mount goes with the app", () =>
    Effect.gen(function* () {
      const appImage = "/home/qa/Applications/rsicode-x86_64.AppImage";
      assert.deepEqual(
        yield* relaunchOptions({ APPIMAGE: appImage, APPDIR: "/tmp/.mount_rsiAbc" }),
        { execPath: appImage, args: ["--no-sandbox"] },
      );
      // An APPIMAGE inherited from another AppImage's terminal is not ours.
      assert.deepEqual(
        yield* relaunchOptions({ APPIMAGE: appImage, APPDIR: "/tmp/.mount_other" }),
        { execPath: "/tmp/.mount_rsiAbc/rsicode", args: ["--no-sandbox"] },
      );
    }),
  );
});
