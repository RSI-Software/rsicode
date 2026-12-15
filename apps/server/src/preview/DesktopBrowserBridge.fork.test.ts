import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  desktopBrowserSocketPathFork,
  SERVER_MODE_FILE_FORK,
} from "@t3tools/shared/desktopBrowserSocket.fork";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";

import * as ServiceLauncherClient from "../cloud/serviceLauncherClient.ts";
import * as ServerConfig from "../config.ts";
import * as DesktopBrowserBridge from "./DesktopBrowserBridge.fork.ts";
import * as DesktopBrowserChannel from "./DesktopBrowserChannel.ts";

const connect = (path: string) =>
  Effect.callback<NodeNet.Socket>((resume) => {
    const socket = NodeNet.connect(path, () => resume(Effect.succeed(socket)));
    socket.once("error", (error) => resume(Effect.die(error)));
  });

const firstLine = (socket: NodeNet.Socket) =>
  Effect.callback<unknown>((resume) => {
    let text = "";
    socket.on("data", (chunk) => {
      text += chunk.toString();
      const end = text.indexOf("\n");
      if (end >= 0) resume(Effect.succeed(JSON.parse(text.slice(0, end))));
    });
  });

const managedLauncher = Layer.succeed(
  ServiceLauncherClient.ServiceLauncherClient,
  ServiceLauncherClient.ServiceLauncherClient.of({
    managed: true,
    protocol: undefined,
    requestUpdate: () => Effect.die("unused"),
    prepareTrial: () => Effect.die("unused"),
  }),
);

// Bridged config for a launcher-managed server, given what the app wrote as this home's mode.
const bridgedConfig = (mode: string | null) =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    if (mode !== null) {
      yield* (yield* FileSystem.FileSystem).writeFileString(
        `${config.stateDir}/${SERVER_MODE_FILE_FORK}`,
        mode,
      );
    }
    // Built in the test's scope, so the bridge lives as long as the test.
    const services = yield* Layer.build(
      DesktopBrowserBridge.layer.pipe(Layer.provide(managedLauncher)),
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
      const path = desktopBrowserSocketPathFork({
        stateDir: config.stateDir,
        platform: yield* HostProcess.Platform,
        xdgRuntimeDir: (yield* HostProcess.Environment).XDG_RUNTIME_DIR,
        tmpdir: NodeOS.tmpdir(),
      })!;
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
        expect(yield* firstLine(relaunched)).toEqual({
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
