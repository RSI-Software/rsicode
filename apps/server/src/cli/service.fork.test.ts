import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as TestClock from "effect/testing/TestClock";
import * as TestConsole from "effect/testing/TestConsole";
import * as Command from "effect/cli/Command";
import { afterEach, vi } from "vite-plus/test";

import packageJson from "../../package.json" with { type: "json" };
import * as BootService from "../cloud/bootService.ts";
import { SERVICE_LAUNCHER_PROTOCOL } from "../cloud/serviceProtocol.ts";
import { serviceCommand } from "./service.ts";

afterEach(() => vi.restoreAllMocks());

const update = { id: "u", fromVersion: "1.2.3", targetVersion: "1.2.4" };
const stateWith = (status: "pending" | "committed") =>
  JSON.stringify({
    protocol: SERVICE_LAUNCHER_PROTOCOL,
    activeVersion: "1.2.3",
    update: { ...update, status },
  });

const runInstall = Effect.fn("test.run_service_install")(function* (
  install: BootService.BootService["Service"]["install"],
  state: "pending" | "committed",
  onStatus: (fs: FileSystem.FileSystem, statePath: string) => Effect.Effect<void> = () =>
    Effect.void,
) {
  const fs = yield* FileSystem.FileSystem;
  const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-fork-test-" });
  yield* fs.makeDirectory(`${baseDir}/runtime`, { recursive: true });
  const statePath = `${baseDir}/runtime/service-state.json`;
  yield* fs.writeFileString(statePath, stateWith(state));
  vi.spyOn(BootService, "layer").mockReturnValue(
    Layer.succeed(
      BootService.BootService,
      BootService.BootService.of({
        status: Effect.suspend(() => onStatus(fs, statePath)).pipe(
          Effect.as({
            supported: true,
            installed: true,
            current: false,
            unitPath: "/home/me/.config/systemd/user/rsicode.service",
            logPath: "/home/me/.rsicode/userdata/logs/boot-service.log",
          }),
        ),
        withStopped: (operation) => operation,
        restart: Effect.succeed("restarted"),
        install,
        uninstall: Effect.succeed(true),
      }),
    ),
  );
  const fiber = yield* Command.runWith(serviceCommand, { version: packageJson.version })([
    "install",
    "--base-dir",
    baseDir,
  ]).pipe(
    Effect.exit,
    Effect.provideService(HostProcess.Environment, {}),
    Effect.provide([
      ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
      FetchHttpClient.layer,
    ]),
    Effect.forkChild,
  );
  return { fiber };
});

it.layer(Layer.mergeAll(NodeServices.layer, NetService.layer, TestConsole.layer))(
  "service install (fork)",
  (it) => {
    // The desktop app installs on launch; stopping the service mid-update only to refuse
    // left it without a service.
    it.effect("installs only after a server update in flight commits", () =>
      Effect.gen(function* () {
        // The launcher commits as soon as the service is first checked; install must re-read it.
        const checked = yield* Deferred.make<void>();
        let statusReads = 0;
        const installedAfterReads: Array<number> = [];
        const { fiber } = yield* runInstall(
          () =>
            Effect.sync(() => {
              installedAfterReads.push(statusReads);
              return { program: [], baseDir: "", unitPath: "", logPath: "" };
            }),
          "pending",
          (fs, statePath) =>
            Effect.gen(function* () {
              statusReads += 1;
              if (statusReads === 1) {
                yield* fs.writeFileString(statePath, stateWith("committed")).pipe(Effect.orDie);
              }
              yield* Deferred.succeed(checked, undefined);
            }),
        );
        yield* Deferred.await(checked);
        yield* TestClock.adjust("1 second");
        yield* Fiber.join(fiber);
        // Without the wait, install follows its own first check, while the update is pending.
        expect(installedAfterReads).toEqual([2]);
      }),
    );

    // runMain logs an error without a user message to stdout; the app reads stderr.
    it.effect("prints a refused pending update on stderr", () =>
      Effect.gen(function* () {
        const { fiber } = yield* runInstall(
          () => Effect.fail(new BootService.BootServiceUpdatePendingError({})),
          "committed",
        );
        yield* Fiber.join(fiber);
        expect((yield* TestConsole.errorLines).join("\n")).toContain(
          "A remote server update is still pending.",
        );
      }),
    );
  },
);
