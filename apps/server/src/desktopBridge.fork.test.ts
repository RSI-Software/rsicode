import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  type DesktopChannelFork,
  desktopSocketPathFork,
  SERVER_MODE_FILE_FORK,
} from "@t3tools/shared/desktopSocket.fork";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";

import * as ServiceLauncherClient from "./cloud/serviceLauncherClient.ts";
import {
  SERVICE_LAUNCHER_CONTEXT_ENV,
  SERVICE_LAUNCHER_PROTOCOL,
} from "./cloud/serviceProtocol.ts";
import * as ServerConfig from "./config.ts";
import * as DesktopBridge from "./desktopBridge.fork.ts";
import * as DesktopBrowserChannel from "./preview/DesktopBrowserChannel.ts";
import * as ProcessRunner from "./processRunner.ts";
import * as DesktopTelemetryReceiver from "./resourceTelemetry/DesktopTelemetryReceiver.ts";
import * as ServerSettings from "./serverSettings.ts";

const connect = (path: string) =>
  Effect.callback<NodeNet.Socket>((resume) => {
    const socket = NodeNet.connect(path, () => resume(Effect.succeed(socket)));
    socket.once("error", (error) => resume(Effect.die(error)));
  });

/** Each call takes the socket's next JSON line. */
const lines = (socket: NodeNet.Socket) => {
  const queue: Array<unknown> = [];
  const waiting: Array<(line: unknown) => void> = [];
  let text = "";
  socket.on("data", (chunk) => {
    text += chunk.toString();
    for (let end = text.indexOf("\n"); end >= 0; end = text.indexOf("\n")) {
      const line: unknown = JSON.parse(text.slice(0, end));
      text = text.slice(end + 1);
      const next = waiting.shift();
      if (next) next(line);
      else queue.push(line);
    }
  });
  return Effect.callback<unknown>((resume) => {
    if (queue.length > 0) resume(Effect.succeed(queue.shift()));
    else waiting.push((line) => resume(Effect.succeed(line)));
  });
};

const socketPath = (stateDir: string, channel: DesktopChannelFork) =>
  Effect.gen(function* () {
    return desktopSocketPathFork({
      channel,
      stateDir,
      platform: yield* HostProcess.Platform,
      xdgRuntimeDir: (yield* HostProcess.Environment).XDG_RUNTIME_DIR,
      tmpdir: NodeOS.tmpdir(),
    })!;
  });

const managedLauncher = Layer.effect(
  ServiceLauncherClient.ServiceLauncherClient,
  ServiceLauncherClient.make({ currentVersion: "1.0.0" }).pipe(
    Effect.provide(ProcessRunner.layer),
    Effect.provideService(ServiceLauncherClient.ServiceLauncherHostProcess, {
      ...ServiceLauncherClient.ServiceLauncherHostProcess.defaultValue(),
      connected: true,
      send: () => expect.unreachable("The bridge must not send launcher messages"),
    }),
    Effect.provideService(HostProcess.Environment, {
      [SERVICE_LAUNCHER_CONTEXT_ENV]: JSON.stringify({
        protocol: SERVICE_LAUNCHER_PROTOCOL,
        childVersion: "1.0.0",
      }),
    }),
  ),
);

const writeMode = (mode: string) =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    yield* (yield* FileSystem.FileSystem).writeFileString(
      `${config.stateDir}/${SERVER_MODE_FILE_FORK}`,
      mode,
    );
  });

// Bridged config for a launcher-managed server, given what the app wrote as this home's mode.
const bridgedConfig = (mode: string | null) =>
  Effect.gen(function* () {
    if (mode !== null) yield* writeMode(mode);
    // Built in the test's scope, so the bridge lives as long as the test.
    const services = yield* Layer.build(
      DesktopBridge.browserLayer.pipe(Layer.provide(managedLauncher)),
    );
    return Context.get(services, ServerConfig.ServerConfig);
  });

const testHome = Effect.provide(
  ServerConfig.layerTest(process.cwd(), { prefix: "desktop-browser-bridge-" }).pipe(
    Layer.provideMerge(NodeServices.layer),
  ),
);

it.effect("a server-only service keeps tabs headless without waiting for an app", () =>
  bridgedConfig(null).pipe(
    Effect.map((config) => expect(config.desktopBrowserFd).toBeUndefined()),
    Effect.scoped,
    testHome,
  ),
);

it.effect(
  "the service's bridge detaches a closed app's tabs and resumes its turns on relaunch",
  () =>
    Effect.gen(function* () {
      const config = yield* bridgedConfig("service");
      expect(config.desktopBrowserFd).toBeDefined();
      const path = yield* socketPath(config.stateDir, "browser");
      const key = { threadId: "thread-1", tabId: "tab-1" };
      const attached = `${JSON.stringify({ type: "attached", ...key })}\n`;
      yield* Effect.gen(function* () {
        const channel = yield* DesktopBrowserChannel.DesktopBrowserChannel;
        const app = yield* connect(path);
        app.write(attached);
        expect(yield* channel.awaitAttached(key, "5 seconds")).toBe(true);

        const detached = yield* channel.detached.pipe(Stream.runHead, (run) =>
          Effect.forkChild(run, { startImmediately: true }),
        );
        app.destroy();
        expect(yield* Fiber.join(detached)).toMatchObject({ value: key });
        expect(yield* channel.isAttached(key)).toBe(false);

        // A turn that starts while no app is connected reaches the next launch.
        yield* channel.turn(key.threadId, true);
        const relaunched = yield* connect(path);
        expect(yield* lines(relaunched)).toEqual({
          type: "turn",
          threadId: key.threadId,
          active: true,
        });
        relaunched.write(attached);
        expect(yield* channel.awaitAttached(key, "5 seconds")).toBe(true);
        relaunched.destroy();
      }).pipe(
        Effect.provide(DesktopBrowserChannel.layer.pipe(Layer.provide(ServerConfig.layer(config)))),
      );
    }).pipe(Effect.scoped, testHome),
);

it.effect(
  "the service's bridge feeds it each app launch's power state and shell environment",
  () => {
    const sample = {
      version: 1,
      type: "desktopTelemetry",
      sequence: 1,
      sampledAtUnixMs: 0,
      electronPid: 42,
      speedLimitPercent: null,
      electronProcesses: [42, 43].map((pid) => ({
        pid,
        creationTimeMs: 1,
        type: pid === 42 ? "Browser" : "GPU",
        cpuPercent: 0,
        idleWakeupsPerSecond: 0,
        workingSetBytes: 0,
        peakWorkingSetBytes: 0,
      })),
      power: {
        source: "electron-main",
        idle: "false",
        idleSeconds: 0,
        locked: "true",
        suspended: false,
        onBattery: "true",
        lowPowerMode: "unknown",
        thermalState: "nominal",
        stale: false,
        updatedAt: "1970-01-01T00:00:00.000Z",
      },
    };
    const shellEnvironment = (platform: string, environment: Record<string, string | null>) => ({
      version: 1,
      type: "shellEnvironment",
      discovered: true,
      platform,
      environment,
    });
    const send = (socket: NodeNet.Socket, messages: ReadonlyArray<unknown>) =>
      socket.write(messages.map((message) => `${JSON.stringify(message)}\n`).join(""));
    return Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      yield* writeMode("service");
      const path = yield* socketPath(config.stateDir, "telemetry");
      const platform = yield* HostProcess.Platform;
      // The service's own setting, from its unit or service.env.
      const environment: NodeJS.ProcessEnv = {
        GH_CONFIG_DIR: "/service/gh",
        XDG_RUNTIME_DIR: (yield* HostProcess.Environment).XDG_RUNTIME_DIR,
      };
      yield* Effect.gen(function* () {
        const receiver = yield* DesktopTelemetryReceiver.DesktopTelemetryReceiver;
        const nextSample = Stream.runHead(receiver.changes).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        const app = yield* connect(path);
        const next = lines(app);
        // Sent at startup, before any app: the bridge keeps it for each launch.
        expect(yield* next).toMatchObject({ type: "setHostPowerIntervals" });
        const sampled = yield* nextSample;
        send(app, [
          { version: 2, type: "fromANewerApp" },
          { version: 1, type: "desktopTelemetryHello", electronPid: 42 },
          shellEnvironment(platform, {
            SSH_AUTH_SOCK: "/run/user/agent.sock",
            GH_CONFIG_DIR: "/app/gh",
            DO_NOT_TRACK: "1",
          }),
          sample,
        ]);
        expect(yield* Fiber.join(sampled)).toMatchObject({
          value: { power: { locked: "true", stale: false } },
        });
        expect(environment).toMatchObject({
          SSH_AUTH_SOCK: "/run/user/agent.sock",
          GH_CONFIG_DIR: "/service/gh",
          DO_NOT_TRACK: "1",
        });
        yield* receiver.revealItemInFolder("/work/a.txt");
        expect(yield* next).toMatchObject({ type: "revealItemInFolder", path: "/work/a.txt" });

        // A gone app's last sample expires at the receiver's next stale check.
        const staled = yield* receiver.changes.pipe(
          Stream.filter((snapshot) => snapshot.power.stale),
          Stream.runHead,
          Effect.forkChild({ startImmediately: true }),
        );
        app.destroy();
        yield* TestClock.adjust("10 minutes");
        expect(yield* Fiber.join(staled)).toMatchObject({
          value: { power: { locked: "true", stale: true }, electronProcesses: [{ pid: 42 }] },
        });
        expect(yield* receiver.health).toMatchObject({ status: "degraded" });

        // A relaunch whose profile lacks the opt-out cannot clear it.
        const relaunched = yield* connect(path);
        expect(yield* lines(relaunched)).toMatchObject({ type: "setHostPowerIntervals" });
        const resampled = yield* nextSample;
        send(relaunched, [shellEnvironment(platform, { DO_NOT_TRACK: null }), sample]);
        yield* Fiber.join(resampled);
        expect(environment.DO_NOT_TRACK).toBe("1");
        relaunched.destroy();
      }).pipe(
        Effect.provide(
          DesktopTelemetryReceiver.layer.pipe(
            Layer.provide(ServerSettings.layerTest()),
            Layer.provide(DesktopBridge.telemetryLayer),
            Layer.provide(managedLauncher),
            Layer.provide(ServerConfig.layer(config)),
          ),
        ),
        Effect.provideService(HostProcess.Environment, environment),
      );
    }).pipe(Effect.scoped, testHome);
  },
);
