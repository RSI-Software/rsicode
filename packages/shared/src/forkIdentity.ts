import { isForkServiceVersion } from "./forkVersion.ts";

/**
 * RSI Code's own identity, so a fork build installs and runs beside stock T3 Code (RSI-1858).
 * Internals (`@t3tools/*`, `T3CODE_*` env vars, the renderer origin `t3code://app`) stay upstream's.
 */

/**
 * True only for a fork release version (`-rsi.N`, `-rsi-nightly.…`), which every published build
 * carries. Source runs, dev builds and upstream tests keep T3 Code's names, so upstream cases
 * pass unchanged and fork siblings test the fork names with a fork version.
 */
export const forkIdentityApplies = (version: string): boolean =>
  isForkServiceVersion(version) &&
  /^\d+\.\d+\.\d+-rsi(?:\.\d+(?:\+|$)|-nightly\.\d{8}\.\d+(?:\+|$))/.test(version);

/** Shown to people. */
export const FORK_APP_NAME = "RSI Code";
/** Files, ids, executables, the CLI command, and the OS link scheme. */
export const FORK_MACHINE_NAME = "rsicode";
/** Reverse-DNS app id: electron-builder appId, Windows AUMID, Linux window class and launcher. */
export const FORK_APP_ID = "nz.rsi.rsicode";
export const FORK_PUBLISHER = "RSI Software";
export const FORK_ATTRIBUTION = "An unofficial fork based on the T3 Code source code";

export const forkAppDisplayName = (stageLabel: string): string =>
  stageLabel === "Nightly" ? `${FORK_APP_NAME} Nightly` : FORK_APP_NAME;
