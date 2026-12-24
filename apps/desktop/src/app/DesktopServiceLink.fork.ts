// Fork: the app feeds the background service what it feeds a spawned server's fds, so the service
// feels local: tabs render natively, and host power and the login shell arrive. Each link retries
// while the app runs, since the service outlives it (RSI-1958).
import * as NodeStream from "@effect/platform-node/NodeStream";
import { DesktopTelemetryControlMessage } from "@t3tools/contracts/resourceTelemetry";
import { type DesktopChannelFork, desktopSocketPathFork } from "@t3tools/shared/desktopSocket.fork";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";

import * as DesktopBrowserHost from "../preview/DesktopBrowserHost.ts";
import * as DesktopTelemetryPublisher from "../telemetry/DesktopTelemetryPublisher.ts";

const RETRY = Duration.seconds(2);
// The service is one control source, as each spawned backend is.
const SERVICE_SOURCE = "service";
const decodeControlLine = Schema.decodeUnknownEffect(
  Schema.fromJsonString(DesktopTelemetryControlMessage),
);

class DesktopServiceLinkLostFork extends Schema.TaggedError<DesktopServiceLinkLostFork>()(
  "DesktopServiceLinkLostFork",
  { cause: Schema.Defect() },
) {}

const connect = (path: string) =>
  Effect.acquireRelease(
    Effect.callback<NodeNet.Socket, Error>((resume) => {
      const socket = NodeNet.connect(path);
      // Later errors also end the read; a socket with no error listener would crash the app.
      socket.on("error", (error) => resume(Effect.fail(error)));
      socket.once("connect", () => resume(Effect.succeed(socket)));
    }),
    (socket) => Effect.sync(() => socket.destroy()),
  );

const write = (socket: NodeNet.Socket, bytes: Uint8Array) =>
  Effect.callback<void, Error>((resume) => {
    socket.write(bytes, (error) => resume(error ? Effect.fail(error) : Effect.void));
  });

/** Streams `outbound` to one channel's socket and hands back its lines; each service restart rejoins. */
const link = Effect.fn("DesktopServiceLinkFork.link")(function* (
  stateDir: string,
  channel: DesktopChannelFork,
  outbound: Stream.Stream<Uint8Array>,
  onLine: (line: string) => Effect.Effect<void>,
  onClose: Effect.Effect<void>,
) {
  const path = desktopSocketPathFork({
    channel,
    stateDir,
    platform: yield* HostProcess.Platform,
    xdgRuntimeDir: (yield* HostProcess.Environment).XDG_RUNTIME_DIR,
    tmpdir: NodeOS.tmpdir(),
  });
  if (path === undefined) return;
  const session = Effect.gen(function* () {
    const socket = yield* connect(path);
    const toService = outbound.pipe(Stream.runForEach((bytes) => write(socket, bytes)));
    const fromService = NodeStream.fromReadable<Uint8Array, DesktopServiceLinkLostFork>({
      evaluate: () => socket,
      onError: (cause) => new DesktopServiceLinkLostFork({ cause }),
    }).pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.filter((line) => line.length > 0),
      Stream.runForEach(onLine),
    );
    // Outbound first: the browser host's event subscription resets its turns, which the service resends.
    yield* Effect.raceFirst(toService, fromService);
  }).pipe(Effect.scoped, Effect.ignore, Effect.ensuring(onClose));
  return yield* session.pipe(Effect.repeat(Schedule.spaced(RETRY)), Effect.asVoid);
});

/** Runs for the app's life: the browser channel (fds 6/7) and the telemetry channel (fds 4/5). */
export const linkAll = Effect.fn("DesktopServiceLinkFork.linkAll")(function* (stateDir: string) {
  // Optional, so upstream tests that start the app without the preview layer still run.
  const host = yield* Effect.serviceOption(DesktopBrowserHost.DesktopBrowserHost);
  const publisher = yield* DesktopTelemetryPublisher.DesktopTelemetryPublisher;
  yield* Effect.all(
    [
      Option.isSome(host)
        ? link(stateDir, "browser", host.value.events, host.value.handleCommandLine, Effect.void)
        : Effect.void,
      link(
        stateDir,
        "telemetry",
        publisher.encoded,
        (line) =>
          decodeControlLine(line).pipe(
            Effect.flatMap((message) => publisher.handleControlForSource(SERVICE_SOURCE, message)),
            Effect.catchCause((cause) =>
              Effect.logWarning("ignored invalid service control line", { cause }),
            ),
          ),
        publisher.removeControlSource(SERVICE_SOURCE),
      ),
    ],
    { concurrency: "unbounded", discard: true },
  );
});
