// oxlint-disable effecttsgo/node-builtin-import -- Tests exercise relaunch at the subprocess boundary.
import * as NodeChildProcess from "node:child_process";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { vi } from "vite-plus/test";

import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopLifecycle from "./DesktopLifecycle.ts";
import * as DesktopShutdown from "./DesktopShutdown.ts";
import * as DesktopState from "./DesktopState.ts";

vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof NodeChildProcess>()),
  spawn: vi.fn(() => ({ unref: () => undefined })),
}));

const relaunch = (env: NodeJS.ProcessEnv) =>
  Effect.gen(function* () {
    vi.mocked(NodeChildProcess.spawn).mockClear();
    const relaunched: Array<unknown> = [];
    const exited = yield* Deferred.make<void>();
    const layer = Layer.mergeAll(
      Layer.succeed(ElectronApp.ElectronApp, {
        relaunch: (options: unknown) => Effect.sync(() => relaunched.push(options)),
        exit: () => Deferred.succeed(exited, undefined).pipe(Effect.asVoid),
      } as unknown as ElectronApp.ElectronApp["Service"]),
      Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
        isDevelopment: false,
      } as DesktopEnvironment.DesktopEnvironment["Service"]),
      Layer.succeed(DesktopWindow.DesktopWindow, {
        flushMainWindowBounds: Effect.void,
      } as DesktopWindow.DesktopWindow["Service"]),
      Layer.succeed(ElectronTheme.ElectronTheme, {} as ElectronTheme.ElectronTheme["Service"]),
      DesktopLifecycle.layer(() => {}),
      DesktopShutdown.layer,
      DesktopState.layer,
    );
    yield* Effect.gen(function* () {
      yield* (yield* DesktopShutdown.DesktopShutdown).markComplete;
      const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
      yield* lifecycle.relaunch("background service changed");
      yield* Deferred.await(exited);
    }).pipe(
      Effect.provide(layer),
      Effect.provideService(HostProcess.Environment, env),
      Effect.provideService(HostProcess.ExecutablePath, "/tmp/.mount_rsiAbc/rsicode"),
      Effect.provideService(HostProcess.Arguments, ["/tmp/.mount_rsiAbc/rsicode", "--no-sandbox"]),
    );
    return { relaunched, spawned: vi.mocked(NodeChildProcess.spawn).mock.calls.map(([, a]) => a) };
  });

describe("DesktopLifecycle relaunch", () => {
  it.effect("starts an AppImage from its file, not through Electron's relauncher", () =>
    Effect.gen(function* () {
      const appImage = "/home/qa/Applications/rsicode-x86_64.AppImage";
      const ours = yield* relaunch({ APPIMAGE: appImage, APPDIR: "/tmp/.mount_rsiAbc" });
      assert.deepEqual(ours.relaunched, []);
      assert.deepEqual(ours.spawned[0]?.slice(4), [appImage, "--no-sandbox"]);
      // An APPIMAGE inherited from another AppImage's terminal is not ours.
      const inherited = yield* relaunch({ APPIMAGE: appImage, APPDIR: "/tmp/.mount_other" });
      assert.deepEqual(inherited.spawned, []);
      assert.deepEqual(inherited.relaunched, [
        { execPath: "/tmp/.mount_rsiAbc/rsicode", args: ["--no-sandbox"] },
      ]);
    }),
  );
});
