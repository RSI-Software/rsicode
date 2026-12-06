const SEMVER_NUMBER = "(?:0|[1-9]\\d*)";
const SEMVER_PRERELEASE = `(?:${SEMVER_NUMBER}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)`;
/** Exact `major.minor.patch` SemVer only: never a dist-tag or a range. The
    web client passes this the exact version string off the wire, and matching
    loosely could send an upstream client at a fork-only release or a fork
    client at the npm registry. */
const EXACT_SEMVER = new RegExp(
  `^${SEMVER_NUMBER}\\.${SEMVER_NUMBER}\\.${SEMVER_NUMBER}(?:-${SEMVER_PRERELEASE}(?:\\.${SEMVER_PRERELEASE})*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$`,
);

/**
 * The label fork stables carry: `rsi.<n>`. Nightlies stay `hyprws-nightly.<date>.<run>`, since
 * builds before the rename read any other `-nightly.` tag as stable (RSI-1746). Parsing accepts
 * both labels on both channels. `rsi` sorts after `hyprws`, so the same core updates.
 */
export const FORK_RELEASE_LABEL = "rsi";
const LABEL = "(?:rsi|hyprws)";

/** The version core holds no hyphen, so the first one always starts the prerelease. */
const FORK_PRERELEASE = new RegExp(`^[^-]+-${LABEL}(?:-nightly)?\\.`);

/**
 * True for an exact fork release version, such as `0.0.38-rsi.1`. Shared
 * so the version-skew rule below and the web client (the manual update
 * command) agree on one predicate.
 */
export function isForkServiceVersion(version: string): boolean {
  return EXACT_SEMVER.test(version) && FORK_PRERELEASE.test(version);
}

/**
 * The repository fork releases publish to. `cliRelease.ts` reads it through a
 * marked hook, so `t3 update`, the pinned runtime, and the SSH runner resolve
 * the release index and archive downloads here instead of upstream's
 * repository. `T3CODE_RELEASE_BASE_URL` still overrides the download origin.
 */
export const FORK_RELEASE_REPOSITORY = "RSI-Software/t3code-hyprws";

/** The `curl | sh` installer for fork releases; `t3.codes/install.sh` installs only upstream ones. */
export const FORK_INSTALL_SCRIPT_URL = `https://raw.githubusercontent.com/${FORK_RELEASE_REPOSITORY}/hyprws/scripts/install.sh`;

const FORK_NIGHTLY_VERSION = new RegExp(`^[^-+]+-${LABEL}-nightly\\.\\d{8}\\.\\d+$`);

/**
 * `"nightly"` for a fork nightly version, otherwise `undefined` so upstream's
 * channel rule decides. Upstream reads a train from the first prerelease
 * identifier, which a fork nightly spells `hyprws-nightly`; a fork stable
 * (`rsi.<n>`) already falls through to upstream's `"stable"`.
 */
export function forkCliReleaseChannelOf(version: string): "nightly" | undefined {
  return FORK_NIGHTLY_VERSION.test(version) ? "nightly" : undefined;
}

/**
 * True when the version-skew check should compare full versions: both are fork releases on the
 * same channel. Upstream's core-only rule would read `0.0.43-rsi.3` against `0.0.43-rsi.2`
 * as equal, since fork builds share a core. A fork stable against a fork nightly keeps upstream's
 * core comparison.
 */
export function forkComparesFullVersions(clientVersion: string, serverVersion: string): boolean {
  return (
    isForkServiceVersion(clientVersion) &&
    isForkServiceVersion(serverVersion) &&
    forkCliReleaseChannelOf(clientVersion) === forkCliReleaseChannelOf(serverVersion)
  );
}
