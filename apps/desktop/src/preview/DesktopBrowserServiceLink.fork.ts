// Fork: the app's browser tabs reach the background service as they reach a spawned server's fds, so
// they render natively; the link retries while the app runs, since the service outlives it (RSI-1958).
import * as NodeStream from "@effect/platform-node/NodeStream";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { desktopBrowserSocketPathFork } from "@t3tools/shared/desktopBrowserSocket.fork";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";

import * as DesktopBrowserHost from "./DesktopBrowserHost.ts";

const RETRY = Duration.seconds(2);

class DesktopBrowserServiceLinkLostFork extends Schema.TaggedError<DesktopBrowserServiceLinkLostFork>()(
  "DesktopBrowserServiceLinkLostFork",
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

/** Runs for the app's life; each service restart drops the link and the next attempt rejoins. */
export const link = Effect.fn("DesktopBrowserServiceLinkFork.link")(function* (stateDir: string) {
  // Optional, so upstream tests that start the app without the preview layer still run.
  const found = yield* Effect.serviceOption(DesktopBrowserHost.DesktopBrowserHost);
  if (Option.isNone(found)) return;
  const host = found.value;
  const path = desktopBrowserSocketPathFork({
    stateDir,
    platform: yield* HostProcess.Platform,
    xdgRuntimeDir: (yield* HostProcess.Environment).XDG_RUNTIME_DIR,
    tmpdir: NodeOS.tmpdir(),
  });
  if (path === undefined) return;
  const session = Effect.gen(function* () {
    const socket = yield* connect(path);
    const toService = host.events.pipe(Stream.runForEach((bytes) => write(socket, bytes)));
    const fromService = NodeStream.fromReadable<Uint8Array, DesktopBrowserServiceLinkLostFork>({
      evaluate: () => socket,
      onError: (cause) => new DesktopBrowserServiceLinkLostFork({ cause }),
    }).pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.filter((line) => line.length > 0),
      Stream.runForEach(host.handleCommandLine),
    );
    // Events first: their subscription resets the host's turns, which the service then resends.
    yield* Effect.raceFirst(toService, fromService);
  }).pipe(Effect.scoped, Effect.ignore);
  return yield* session.pipe(Effect.repeat(Schedule.spaced(RETRY)), Effect.asVoid);
});
