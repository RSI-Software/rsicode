import type { DesktopUpdateChannel } from "@t3tools/contracts/ipc";
import { FORK_NIGHTLY_RELEASE_LABEL, forkCliReleaseChannelOf } from "@t3tools/shared/forkVersion";

/**
 * electron-updater matches releases and update-file names by the tag's first
 * prerelease identifier. Fork nightlies are `vX.Y.Z-rsi-nightly.*` and publish
 * `rsi-nightly-linux.yml` (see `scripts/build-desktop-artifact.ts`), so the
 * `nightly` channel must reach the updater as `rsi-nightly`.
 */
export const FORK_NIGHTLY_UPDATE_CHANNEL = FORK_NIGHTLY_RELEASE_LABEL;

export function resolveForkUpdaterChannel(channel: DesktopUpdateChannel): string {
  return channel === "nightly" ? FORK_NIGHTLY_UPDATE_CHANNEL : channel;
}

/**
 * True for a fork nightly (`X.Y.Z-rsi-nightly.YYYYMMDD.N`). Upstream only
 * matches a bare `-nightly.`, so a fork nightly would otherwise read as `latest`
 * and reject every nightly offered. A fork stable (`-rsi.N`) stays `latest`.
 */
export function isForkNightlyDesktopVersion(version: string): boolean {
  return forkCliReleaseChannelOf(version) === "nightly";
}
