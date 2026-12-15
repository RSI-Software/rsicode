// oxlint-disable effecttsgo/node-builtin-import -- Gives the upstream channel the raw fds it reads, bridged to a local socket.
// Fork: the background service never gets the app's browser fds, so every tab ran headless. This
// bridge hands the upstream channel its own pipe fds and relays them to whichever app is connected
// to an owner-only socket in the state dir. A closed app detaches its tabs; a relaunch rejoins.
import {
  desktopBrowserSocketPathFork,
  SERVER_MODE_FILE_FORK,
} from "@t3tools/shared/desktopBrowserSocket.fork";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as ServiceLauncherClient from "../cloud/serviceLauncherClient.ts";
import * as ServerConfig from "../config.ts";
import { writeAllToFileDescriptor } from "../resourceTelemetry/DesktopTelemetryReceiver.ts";

class DesktopBrowserBridgeErrorFork extends Schema.TaggedError<DesktopBrowserBridgeErrorFork>()(
  "DesktopBrowserBridgeErrorFork",
  {
    stage: Schema.Literals(["fifo", "open", "listen"]),
    path: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `The desktop browser bridge failed at ${this.stage}.`;
  }
}

const NEWLINE = 10;
const ATTACHED = '{"type":"attached",';
const DETACHED = '{"type":"detached",';
const TURN = '{"type":"turn",';
const MAX_APP_BUFFER = 64 * 1024 * 1024;

// A malformed line is relayed as is; the channel's own decoder drops it.
const parse = (line: string): Record<string, unknown> | undefined => {
  try {
    return JSON.parse(line) as Record<string, unknown>;
  } catch {
    return undefined;
  }
};

const tabKey = (line: string) => {
  const event = parse(line);
  return event === undefined ? undefined : JSON.stringify([event.threadId, event.tabId]);
};

/** Calls `onLine` with each complete line, scanning each chunk once; a partial line at a disconnect is dropped. */
const splitLines = (onLine: (line: string) => void) => {
  let pending: Array<Buffer> = [];
  return (chunk: Buffer) => {
    let start = 0;
    let end = chunk.indexOf(NEWLINE);
    while (end >= 0) {
      pending.push(chunk.subarray(start, end));
      const line = Buffer.concat(pending);
      pending = [];
      if (line.length > 0) onLine(line.toString());
      start = end + 1;
      end = chunk.indexOf(NEWLINE, start);
    }
    if (start < chunk.length) pending.push(chunk.subarray(start));
  };
};

const attempt = <A>(stage: DesktopBrowserBridgeErrorFork["stage"], path: string, run: () => A) =>
  Effect.try({
    try: run,
    catch: (cause) => new DesktopBrowserBridgeErrorFork({ stage, path, cause }),
  });

const openFd = (path: string, flags: string | number) =>
  Effect.acquireRelease(
    attempt("open", path, () => NodeFS.openSync(path, flags)),
    (fd) => Effect.sync(() => NodeFS.closeSync(fd)),
  );

/** An fd closed here only until a socket takes it over. */
const handedFd = (path: string, flags: string | number) => {
  let handedOver = false;
  return Effect.acquireRelease(
    attempt("open", path, () => NodeFS.openSync(path, flags)),
    (fd) =>
      Effect.sync(() => {
        if (!handedOver) NodeFS.closeSync(fd);
      }),
  ).pipe(
    Effect.map((fd) => ({
      fd,
      handOver: () => {
        handedOver = true;
      },
    })),
  );
};

/** The upstream channel's fds, relayed to the app on `<stateDir>/desktop-browser.sock`. */
const bridge = Effect.fn("DesktopBrowserBridgeFork.bridge")(function* (
  stateDir: string,
  socketPath: string,
) {
  const events = NodePath.join(stateDir, "desktop-browser-events.fifo");
  const commands = NodePath.join(stateDir, "desktop-browser-commands.fifo");
  const removeFifos = () => {
    NodeFS.rmSync(events, { force: true });
    NodeFS.rmSync(commands, { force: true });
  };
  yield* Effect.acquireRelease(
    attempt("fifo", events, () => {
      removeFifos();
      try {
        NodeChildProcess.execFileSync("mkfifo", ["-m", "600", events, commands]);
      } catch (error) {
        removeFifos();
        throw error;
      }
    }),
    () => Effect.sync(removeFifos),
  );
  // A read-write open never blocks or sees EOF, so the channel's events outlive every app.
  const channelEvents = yield* handedFd(events, "r+");
  const eventsWriter = yield* openFd(events, "w");
  const commandsReader = yield* handedFd(
    commands,
    NodeFS.constants.O_RDONLY | NodeFS.constants.O_NONBLOCK,
  );
  // Write-only, so a write blocked on a full pipe fails once the reader closes.
  const channelCommands = yield* openFd(commands, "w");
  const commandsSocket = yield* Effect.acquireRelease(
    attempt("open", commands, () => {
      const socket = new NodeNet.Socket({ fd: commandsReader.fd, readable: true, writable: false });
      commandsReader.handOver();
      return socket;
    }),
    (socket) => Effect.sync(() => socket.destroy()),
  );
  // Open fds keep the pipes; no other process can open them now.
  yield* attempt("fifo", events, () => {
    NodeFS.rmSync(events);
    NodeFS.rmSync(commands);
  });

  // One writer keeps app lines and synthetic detaches in order.
  const toChannel = yield* Queue.unbounded<string>();
  yield* Stream.fromQueue(toChannel).pipe(
    Stream.runForEach((line) =>
      writeAllToFileDescriptor(eventsWriter, Buffer.from(`${line}\n`)).pipe(Effect.ignore),
    ),
    Effect.forkScoped,
  );

  let app: NodeNet.Socket | null = null;
  const attached = new Set<string>();
  const turns = new Map<string, string>();

  const drop = (socket: NodeNet.Socket) => {
    if (app !== socket) return;
    app = null;
    socket.destroy();
    for (const key of attached) {
      const [threadId, tabId] = JSON.parse(key) as [string, string];
      Queue.offerUnsafe(toChannel, JSON.stringify({ type: "detached", threadId, tabId }));
    }
    attached.clear();
  };

  commandsSocket.on("error", () => {});
  commandsSocket.on(
    "data",
    splitLines((line) => {
      if (line.startsWith(TURN)) {
        const turn = parse(line);
        if (typeof turn?.threadId === "string") {
          if (turn.active === true) turns.set(turn.threadId, line);
          else turns.delete(turn.threadId);
        }
      }
      if (app === null) return;
      app.write(`${line}\n`);
      // A stalled app would grow this buffer without bound; its next launch rejoins.
      if (app.writableLength > MAX_APP_BUFFER) drop(app);
    }),
  );

  const server = NodeNet.createServer((socket) => {
    // One app at a time: a relaunch replaces a connection the old app never closed.
    if (app !== null) drop(app);
    app = socket;
    socket.on("error", () => {});
    socket.on("close", () => drop(socket));
    // A relaunched app starts with no agent turns.
    for (const line of turns.values()) socket.write(`${line}\n`);
    socket.on(
      "data",
      splitLines((line) => {
        if (app !== socket) return;
        const key =
          line.startsWith(ATTACHED) || line.startsWith(DETACHED) ? tabKey(line) : undefined;
        if (key !== undefined) {
          if (line.startsWith(ATTACHED)) attached.add(key);
          else attached.delete(key);
        }
        Queue.offerUnsafe(toChannel, line);
      }),
    );
  });
  yield* Effect.acquireRelease(
    Effect.callback<void, DesktopBrowserBridgeErrorFork>((resume) => {
      server.once("error", (cause) =>
        resume(
          Effect.fail(
            new DesktopBrowserBridgeErrorFork({ stage: "listen", path: socketPath, cause }),
          ),
        ),
      );
      try {
        NodeFS.rmSync(socketPath, { force: true });
        // Owner-only before it exists: the state dir is 0700 and the socket gets 0600.
        server.listen(socketPath, () => {
          try {
            NodeFS.chmodSync(socketPath, 0o600);
            resume(Effect.void);
          } catch (error) {
            server.close();
            resume(
              Effect.fail(
                new DesktopBrowserBridgeErrorFork({
                  stage: "listen",
                  path: socketPath,
                  cause: error,
                }),
              ),
            );
          }
        });
      } catch (error) {
        resume(
          Effect.fail(
            new DesktopBrowserBridgeErrorFork({ stage: "listen", path: socketPath, cause: error }),
          ),
        );
      }
    }),
    () =>
      Effect.sync(() => {
        if (app !== null) drop(app);
        server.close();
        NodeFS.rmSync(socketPath, { force: true });
      }),
  );
  // The channel's read socket closes this fd from here on.
  channelEvents.handOver();
  return { desktopBrowserFd: channelEvents.fd, desktopBrowserControlFd: channelCommands };
});

/** A launcher-managed server without the app's fds takes them from the bridge; anything else is unchanged. */
export const layer = Layer.effect(
  ServerConfig.ServerConfig,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const platform = yield* HostProcess.Platform;
    if (
      config.desktopBrowserFd !== undefined ||
      platform === "win32" ||
      !(yield* ServiceLauncherClient.ServiceLauncherClient).managed
    ) {
      return config;
    }
    // Only a service the app runs: a server-only install keeps tabs headless without waiting.
    const mode = yield* attempt("open", config.stateDir, () =>
      NodeFS.readFileSync(NodePath.join(config.stateDir, SERVER_MODE_FILE_FORK), "utf8"),
    ).pipe(Effect.orElseSucceed(() => ""));
    if (mode.trim() !== "service") return config;
    const socketPath = desktopBrowserSocketPathFork({
      stateDir: config.stateDir,
      platform,
      xdgRuntimeDir: (yield* HostProcess.Environment).XDG_RUNTIME_DIR,
      tmpdir: NodeOS.tmpdir(),
    });
    if (socketPath === undefined) {
      yield* Effect.logWarning("desktop browser socket path too long; tabs run headless");
      return config;
    }
    // Its own scope, so a failed setup releases what it opened before the fallback.
    const scope = yield* Scope.fork(yield* Effect.scope);
    return yield* bridge(config.stateDir, socketPath).pipe(
      Scope.provide(scope),
      Effect.map((fds) => ({ ...config, ...fds })),
      Effect.tapCause((cause) => Scope.close(scope, Exit.failCause(cause))),
      Effect.catchCause((cause) =>
        Effect.logWarning("desktop browser bridge unavailable; tabs run headless", {
          cause,
        }).pipe(Effect.as(config)),
      ),
    );
  }),
);
