import { vi } from "vite-plus/test";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as DesktopAppUpdate from "../desktopUpdate/DesktopAppUpdate.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as DesktopTelemetryReceiver from "../resourceTelemetry/DesktopTelemetryReceiver.ts";
import { repointLaunchersFork } from "./launcherRepoint.fork.ts";
import { posixLauncherScript } from "./pinnedRuntime.ts";
import * as ServerSelfUpdate from "./selfUpdate.ts";
import * as ServiceLauncherClient from "./serviceLauncherClient.ts";
import { SERVICE_LAUNCHER_PROTOCOL } from "./serviceProtocol.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";

vi.mock("../../package.json", () => ({ default: { version: "1.0.0-rsi.1" } }));

// A home with an installed old runtime and an install.sh-style launcher
// symlink pointing at it.
const makeHome = Effect.fn("test.make_launcher_home")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-launcher-repoint-test-" });
  const baseDir = path.join(root, "home");
  const versionsDir = path.join(baseDir, "runtime", "versions");
  const binDir = path.join(root, "bin");
  yield* fs.makeDirectory(path.join(versionsDir, "1.0.0-rsi.1"), { recursive: true });
  yield* fs.makeDirectory(binDir, { recursive: true });
  yield* fs.writeFileString(path.join(versionsDir, "1.0.0-rsi.1", "t3"), "#!/bin/sh\n");
  const launcher = path.join(binDir, "rsicode");
  // The installed 1.0.0 predates the rsicode executable; the update target runs it.
  const target = (version: string) =>
    path.join(versionsDir, version, version === "1.0.0-rsi.1" ? "t3" : "rsicode");
  return { fs, path, root, baseDir, binDir, launcher, target };
});

const repoint = (
  home: Effect.Success<ReturnType<typeof makeHome>>,
  environment: NodeJS.ProcessEnv,
) =>
  repointLaunchersFork(home.fs, home.path, home.baseDir, "1.1.0-rsi.1").pipe(
    Effect.provideService(HostProcess.Environment, environment),
    Effect.provideService(HostProcess.Platform, "linux"),
  );

const runResult = (stdout: string) => ({
  stdout,
  stderr: "",
  code: ChildProcessSpawner.ExitCode(0),
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});

// The self-update service with a fake release download, tar, and preflight,
// so the hook is proven at its seam rather than only in isolation.
const makeSelfUpdate = Effect.fn("test.make_launcher_self_update")(function* (
  home: Effect.Success<ReturnType<typeof makeHome>>,
  preflight: "ready" | "blocked",
) {
  const { fs, path } = home;
  const archiveBytes = new TextEncoder().encode("not really a tarball");
  const digest = yield* Effect.promise(() => crypto.subtle.digest("SHA-256", archiveBytes));
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0"));
  const httpClient = HttpClient.make((request) =>
    Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(
          request.url.endsWith("/SHA256SUMS")
            ? `${hex.join("")}  rsicode-1.1.0-rsi.1-linux-x64.tar.gz\n`
            : archiveBytes,
        ),
      ),
    ),
  );
  const preflightResult =
    preflight === "ready"
      ? {
          status: "ready",
          version: "1.1.0-rsi.1",
          launcherProtocol: SERVICE_LAUNCHER_PROTOCOL,
        }
      : {
          status: "blocked",
          version: "1.1.0-rsi.1",
          reason: "local update required",
        };
  const preflightStdout = JSON.stringify(preflightResult);
  const runner = ProcessRunner.ProcessRunner.of({
    run: (input) => {
      if (input.command !== "tar") return Effect.succeed(runResult(preflightStdout));
      const stagingDir = input.args[input.args.indexOf("-C") + 1];
      if (stagingDir === undefined) return Effect.die("missing tar target");
      return fs
        .writeFileString(path.join(stagingDir, "t3"), "")
        .pipe(Effect.orDie, Effect.as(runResult("")));
    },
  });
  const config = yield* ServerConfig.ServerConfig.pipe(
    Effect.provide(ServerConfig.layerTest(process.cwd(), home.baseDir)),
  );
  const secrets = yield* ServerSecretStore.make.pipe(
    Effect.provideService(ServerConfig.ServerConfig, config),
    Effect.provide(NodeCrypto.layer),
  );
  return yield* ServerSelfUpdate.make().pipe(
    Effect.provide(ServerSelfUpdate.layerRefusedUpdates),
    Effect.provideService(ServerSecretStore.ServerSecretStore, secrets),
    Effect.provideService(ProcessRunner.ProcessRunner, runner),
    Effect.provideService(
      ServiceLauncherClient.ServiceLauncherClient,
      ServiceLauncherClient.ServiceLauncherClient.of({
        managed: true,
        protocol: SERVICE_LAUNCHER_PROTOCOL,
        requestUpdate: () => Effect.succeed("launcher-id"),
        prepareTrial: () => Effect.undefined,
      }),
    ),
    Effect.provide(
      DesktopAppUpdate.layer.pipe(
        Layer.provide(DesktopTelemetryReceiver.layerTest()),
        Layer.provide(NodeCrypto.layer),
      ),
    ),
    Effect.provideService(HttpClient.HttpClient, httpClient),
    Effect.provideService(HostProcess.Platform, "linux"),
    Effect.provideService(HostProcess.Architecture, "x64"),
    Effect.provide(ServerConfig.layer({ ...config, mode: "web" })),
  );
});

it.layer(Layer.mergeAll(NodeServices.layer, ManagedPolicy.layerTest()))(
  "launcher repoint on a client update",
  (it) => {
    it.effect("repoints the owned launcher once the service launcher accepts the update", () =>
      Effect.gen(function* () {
        const home = yield* makeHome();
        yield* home.fs.symlink(home.target("1.0.0-rsi.1"), home.launcher);
        const selfUpdate = yield* makeSelfUpdate(home, "ready");
        yield* selfUpdate
          .update({ targetVersion: "1.1.0-rsi.1" })
          .pipe(Effect.provideService(HostProcess.Environment, { PATH: home.binDir }));
        expect(yield* home.fs.readFileString(home.launcher)).toBe(
          posixLauncherScript(home.target("1.1.0-rsi.1")),
        );
      }),
    );

    it.effect("leaves the launcher when the staged preflight refuses the update", () =>
      Effect.gen(function* () {
        const home = yield* makeHome();
        yield* home.fs.symlink(home.target("1.0.0-rsi.1"), home.launcher);
        const selfUpdate = yield* makeSelfUpdate(home, "blocked");
        const failure = yield* selfUpdate
          .update({ targetVersion: "1.1.0-rsi.1" })
          .pipe(Effect.provideService(HostProcess.Environment, { PATH: home.binDir }), Effect.flip);
        expect(failure.reason).toContain("local update required");
        expect(yield* home.fs.readLink(home.launcher)).toBe(home.target("1.0.0-rsi.1"));
      }),
    );

    it.effect("finds the install default bin dir when the service PATH omits it", () =>
      Effect.gen(function* () {
        const home = yield* makeHome();
        const defaultBin = home.path.join(home.root, ".local", "bin");
        yield* home.fs.makeDirectory(defaultBin, { recursive: true });
        const defaultLauncher = home.path.join(defaultBin, "rsicode");
        const launchers = [defaultLauncher, home.launcher];
        for (const launcher of launchers) {
          yield* home.fs.writeFileString(
            launcher,
            posixLauncherScript(home.target("1.0.0-rsi.1")),
            {
              mode: 0o755,
            },
          );
        }
        yield* home.fs.writeFileString(
          home.path.join(home.baseDir, "runtime", "launchers"),
          `${home.launcher}\n`,
        );
        const stock = home.path.join(defaultBin, "t3");
        yield* home.fs.symlink(home.target("1.0.0-rsi.1"), stock);
        expect(yield* repoint(home, { HOME: home.root, PATH: "/nonexistent" })).toEqual([
          defaultLauncher,
        ]);
        for (const launcher of launchers) {
          expect(yield* home.fs.readFileString(launcher)).toBe(
            posixLauncherScript(home.target("1.1.0-rsi.1")),
          );
        }
        expect(yield* home.fs.readLink(stock)).toBe(home.target("1.0.0-rsi.1"));
      }),
    );

    it.effect("leaves a launcher for another home and a plain copy alone", () =>
      Effect.gen(function* () {
        const home = yield* makeHome();
        const foreignTarget = home.path.join(
          home.root,
          "other",
          "runtime",
          "versions",
          "1.0.0-rsi.1",
          "t3",
        );
        yield* home.fs.symlink(foreignTarget, home.launcher);
        const copyDir = home.path.join(home.root, "copy");
        yield* home.fs.makeDirectory(copyDir);
        yield* home.fs.writeFileString(home.path.join(copyDir, "rsicode"), "#!/bin/sh\n");
        expect(yield* repoint(home, { PATH: `${home.binDir}:${copyDir}` })).toEqual([]);
        expect(yield* home.fs.readLink(home.launcher)).toBe(foreignTarget);
        expect(yield* home.fs.readFileString(home.path.join(copyDir, "rsicode"))).toBe(
          "#!/bin/sh\n",
        );
      }),
    );

    it.effect("does nothing when no launcher is installed", () =>
      Effect.gen(function* () {
        const home = yield* makeHome();
        expect(yield* repoint(home, { PATH: home.binDir })).toEqual([]);
      }),
    );
  },
);
