// oxlint-disable effecttsgo/node-builtin-import -- Gives upstream channels the raw fds they read, bridged to local sockets.
// Fork: the background service never gets the app's fds, so tabs ran headless and host power and the
// login shell never arrived. This bridge hands each upstream channel its own pipe fds and relays them
// to whichever app is connected to that channel's owner-only socket; a relaunch rejoins.
import { DesktopHostTelemetryMessage } from "@t3tools/contracts/resourceTelemetry";
import {
  type DesktopChannelFork,
  desktopSocketPathFork,
  SERVER_MODE_FILE_FORK,
} from "@t3tools/shared/desktopSocket.fork";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveTelemetryStatus } from "@t3tools/shared/otelEnvironment";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as ServiceLauncherClient from "./cloud/serviceLauncherClient.ts";
import * as ServerConfig from "./config.ts";
import { writeAllToFileDescriptor } from "./resourceTelemetry/DesktopTelemetryReceiver.ts";

class DesktopBridgeErrorFork extends Schema.TaggedError<DesktopBridgeErrorFork>()(
  "DesktopBridgeErrorFork",
  {
    stage: Schema.Literals(["fifo", "open", "listen"]),
    path: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `The desktop bridge failed at ${this.stage}.`;
  }
}

const NEWLINE = 10;
const MAX_APP_BUFFER = 64 * 1024 * 1024;

// A malformed line is relayed as is; the channel's own decoder drops it.
const parse = (line: string): Record<string, unknown> | undefined => {
  try {
    return JSON.parse(line) as Record<string, unknown>;
  } catch {
    return undefined;
  }
};

/** What a channel's app session leaves behind: state a relaunch needs, and what a gone app undoes. */
interface ChannelRules {
  /** A server line to the app, seen whether or not an app is connected. */
  readonly sent: (line: string) => void;
  /** Lines a newly connected app hears first. */
  readonly replay: () => Iterable<string>;
  /** An app line to the server, as forwarded; undefined drops it. */
  readonly received: (line: string) => string | undefined;
  /** Lines the server hears when the app goes. */
  readonly dropped: () => Iterable<string>;
}

const browserRules = (): ChannelRules => {
  const attached = new Set<string>();
  const turns = new Map<string, string>();
  return {
    sent: (line) => {
      if (!line.startsWith('{"type":"turn",')) return;
      const turn = parse(line);
      if (typeof turn?.threadId !== "string") return;
      if (turn.active === true) turns.set(turn.threadId, line);
      else turns.delete(turn.threadId);
    },
    // A relaunched app starts with no agent turns.
    replay: () => turns.values(),
    received: (line) => {
      const event = parse(line);
      if (event?.type === "attached" || event?.type === "detached") {
        const key = JSON.stringify([event.threadId, event.tabId]);
        if (event.type === "attached") attached.add(key);
        else attached.delete(key);
      }
      return line;
    },
    // A gone app took its tabs with it.
    dropped: () => {
      const lines = [...attached].map((key) => {
        const [threadId, tabId] = JSON.parse(key) as [string, string];
        return JSON.stringify({ type: "detached", threadId, tabId });
      });
      attached.clear();
      return lines;
    },
  };
};

const decodeTelemetry = Schema.decodeUnknownOption(
  Schema.fromJsonString(DesktopHostTelemetryMessage),
);

/** `startup` is the service's own environment, from its unit and `service.env`. */
const telemetryRules = (startup: NodeJS.ProcessEnv, now: () => number): ChannelRules => {
  const settings = new Map<string, string>();
  let sample: string | null = null;
  // An opt-out the app sent holds until the service restarts; a later profile cannot undo it.
  let optedOut = false;
  return {
    sent: (line) => {
      const type = parse(line)?.type;
      if (type === "setHostPowerIntervals" || type === "setDiagnosticsDemand") {
        settings.set(type, line);
      }
    },
    // The server sends these once and on change, so a relaunched app would sample at defaults.
    replay: () => settings.values(),
    received: (line) => {
      // The service outlives app versions; an undecodable line would stop the receiver for good.
      const message = decodeTelemetry(line);
      if (Option.isNone(message)) return undefined;
      if (message.value.type === "desktopTelemetry") sample = line;
      if (message.value.type !== "shellEnvironment") return line;
      // The service's own settings win, so the app never clears its opt-out; an opt-out from the
      // app still applies. The login shell's PATH, with its mise metadata, replaces the unit's.
      const parsed = JSON.parse(line) as { environment: Record<string, string | null> };
      const environment = Object.fromEntries(
        Object.entries(parsed.environment).filter(([name, value]) => {
          if (name === "DO_NOT_TRACK") {
            const { lockDetail } = resolveTelemetryStatus({
              env: { DO_NOT_TRACK: value ?? undefined },
            });
            if (lockDetail === "DO_NOT_TRACK") return (optedOut = true);
            return !optedOut && startup[name] === undefined;
          }
          return name === "PATH" || name === "__MISE_DIFF" || startup[name] === undefined;
        }),
      );
      return JSON.stringify({ ...parsed, environment });
    },
    // The last sample, dated past the receiver's stale limit: its next stale check, within 30s,
    // marks power stale, which stops pauses, and reports the source degraded.
    dropped: () => {
      if (sample === null) return [];
      const last = JSON.parse(sample) as {
        electronPid: number;
        electronProcesses: Array<{ pid: number }>;
      };
      sample = null;
      const intervals = parse(settings.get("setHostPowerIntervals") ?? "{}");
      const longest = Math.max(
        Number(intervals?.activeIntervalMs ?? 30_000),
        Number(intervals?.idleIntervalMs ?? 120_000),
      );
      // The receiver's limit: `resolveDesktopTelemetrySnapshotStaleAfterMs`.
      const staleAfterMs = Math.max(90_000, longest + 30_000);
      // Only the gone root stays listed: its start time keeps a reused PID out of the totals.
      const electronProcesses = last.electronProcesses.filter(
        ({ pid }) => pid === last.electronPid,
      );
      const sampledAtUnixMs = Math.max(0, now() - staleAfterMs);
      return [JSON.stringify({ ...last, sampledAtUnixMs, electronProcesses })];
    },
  };
};

const CHANNELS = {
  browser: {
    rules: browserRules,
    inherited: (config: ServerConfig.ServerConfig["Service"]) => config.desktopBrowserFd,
    fds: (events: number, commands: number) => ({
      desktopBrowserFd: events,
      desktopBrowserControlFd: commands,
    }),
  },
  telemetry: {
    rules: telemetryRules,
    inherited: (config: ServerConfig.ServerConfig["Service"]) => config.desktopTelemetryFd,
    fds: (events: number, commands: number) => ({
      desktopTelemetryFd: events,
      desktopTelemetryControlFd: commands,
    }),
  },
} satisfies Record<DesktopChannelFork, unknown>;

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

const attempt = <A>(stage: DesktopBridgeErrorFork["stage"], path: string, run: () => A) =>
  Effect.try({
    try: run,
    catch: (cause) => new DesktopBridgeErrorFork({ stage, path, cause }),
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

/** One upstream channel's fds, relayed to the app on `socketPath`. */
const bridge = Effect.fn("DesktopBridgeFork.bridge")(function* (
  channel: DesktopChannelFork,
  stateDir: string,
  socketPath: string,
  rules: ChannelRules,
) {
  const events = NodePath.join(stateDir, `desktop-${channel}-events.fifo`);
  const commands = NodePath.join(stateDir, `desktop-${channel}-commands.fifo`);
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

  const drop = (socket: NodeNet.Socket) => {
    if (app !== socket) return;
    app = null;
    socket.destroy();
    for (const line of rules.dropped()) Queue.offerUnsafe(toChannel, line);
  };

  commandsSocket.on("error", () => {});
  commandsSocket.on(
    "data",
    splitLines((line) => {
      rules.sent(line);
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
    for (const line of rules.replay()) socket.write(`${line}\n`);
    socket.on(
      "data",
      splitLines((line) => {
        if (app !== socket) return;
        const forwarded = rules.received(line);
        if (forwarded !== undefined) Queue.offerUnsafe(toChannel, forwarded);
      }),
    );
  });
  yield* Effect.acquireRelease(
    Effect.callback<void, DesktopBridgeErrorFork>((resume) => {
      server.once("error", (cause) =>
        resume(
          Effect.fail(new DesktopBridgeErrorFork({ stage: "listen", path: socketPath, cause })),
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
                new DesktopBridgeErrorFork({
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
            new DesktopBridgeErrorFork({ stage: "listen", path: socketPath, cause: error }),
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
  return CHANNELS[channel].fds(channelEvents.fd, channelCommands);
});

/** A launcher-managed service the app runs, without the app's fds for `channel`, takes them from its bridge. */
const layerFor = (channel: DesktopChannelFork) =>
  Layer.effect(
    ServerConfig.ServerConfig,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const platform = yield* HostProcess.Platform;
      if (
        CHANNELS[channel].inherited(config) !== undefined ||
        platform === "win32" ||
        !(yield* ServiceLauncherClient.ServiceLauncherClient).managed
      ) {
        return config;
      }
      // Only a service the app runs: a server-only install does without the app at once.
      const mode = yield* attempt("open", config.stateDir, () =>
        NodeFS.readFileSync(NodePath.join(config.stateDir, SERVER_MODE_FILE_FORK), "utf8"),
      ).pipe(Effect.orElseSucceed(() => ""));
      if (mode.trim() !== "service") return config;
      const environment = yield* HostProcess.Environment;
      const socketPath = desktopSocketPathFork({
        channel,
        stateDir: config.stateDir,
        platform,
        xdgRuntimeDir: environment.XDG_RUNTIME_DIR,
        tmpdir: NodeOS.tmpdir(),
      });
      if (socketPath === undefined) {
        yield* Effect.logWarning("desktop socket path too long; the service runs without the app", {
          channel,
        });
        return config;
      }
      const clock = yield* Clock.Clock;
      const rules = CHANNELS[channel].rules({ ...environment }, () =>
        clock.currentTimeMillisUnsafe(),
      );
      // Its own scope, so a failed setup releases what it opened before the fallback.
      const scope = yield* Scope.fork(yield* Effect.scope);
      return yield* bridge(channel, config.stateDir, socketPath, rules).pipe(
        Scope.provide(scope),
        Effect.map((fds) => ({ ...config, ...fds })),
        Effect.tapCause((cause) => Scope.close(scope, Exit.failCause(cause))),
        Effect.catchCause((cause) =>
          Effect.logWarning("desktop bridge unavailable; the service runs without the app", {
            channel,
            cause,
          }).pipe(Effect.as(config)),
        ),
      );
    }),
  );

export const browserLayer = layerFor("browser");
export const telemetryLayer = layerFor("telemetry");
