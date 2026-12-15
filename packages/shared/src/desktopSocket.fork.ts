// oxlint-disable effecttsgo/node-builtin-import -- The app and the service derive one socket path without services.
// Fork: where the app reaches each of the background service's desktop channels (RSI-1958).
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";

/** The app writes `service` here when this home's server runs as its background service. */
export const SERVER_MODE_FILE_FORK = "server-mode.fork";

/** What a spawned server reads on inherited fds: browser tabs (6/7); host power, shell environment, and control (4/5). */
export type DesktopChannelFork = "browser" | "telemetry";

// Linux allows 108 bytes and macOS 104 for a socket path.
const MAX_SOCKET_PATH = 103;

/**
 * The owner-only state dir, else a hashed name in the user's owner-only runtime dir (Linux
 * `XDG_RUNTIME_DIR`, macOS per-user temp dir). Undefined when neither fits.
 */
export const desktopSocketPathFork = (input: {
  readonly channel: DesktopChannelFork;
  readonly stateDir: string;
  readonly platform: string;
  readonly xdgRuntimeDir: string | undefined;
  readonly tmpdir: string;
}): string | undefined => {
  const { channel, stateDir } = input;
  const inHome = NodePath.join(stateDir, `desktop-${channel}.sock`);
  if (Buffer.byteLength(inHome) <= MAX_SOCKET_PATH) return inHome;
  const runtimeDir = input.platform === "darwin" ? input.tmpdir : input.xdgRuntimeDir;
  if (runtimeDir === undefined || runtimeDir === "") return undefined;
  const hash = NodeCrypto.createHash("sha256").update(stateDir).digest("hex").slice(0, 16);
  const fallback = NodePath.join(runtimeDir, `rsicode-${channel}-${hash}.sock`);
  return Buffer.byteLength(fallback) <= MAX_SOCKET_PATH ? fallback : undefined;
};
