/**
 * RSI Code's own identity, so a fork build installs and runs beside stock T3 Code (RSI-1858).
 * Internals (`@t3tools/*`, `T3CODE_*` env vars, the renderer origin `t3code://app`) stay upstream's.
 */

/** Shown to people. */
export const FORK_APP_NAME = "RSI Code";
/** Files, ids, executables, the CLI command, and the OS link scheme. */
export const FORK_MACHINE_NAME = "rsicode";
/** Reverse-DNS app id: electron-builder appId, Windows AUMID, Linux window class and launcher. */
export const FORK_APP_ID = "nz.rsi.rsicode";
export const FORK_PUBLISHER = "RSI Software";
export const FORK_ATTRIBUTION = "An unofficial fork based on the T3 Code source code";

/** Server data home (`~/.rsicode`); `T3CODE_HOME` still overrides it. */
export const FORK_HOME_DIR_NAME = `.${FORK_MACHINE_NAME}`;
/** Electron userData folder under the OS app-data dir (`~/.config/rsicode`). */
export const FORK_USER_DATA_DIR_NAME = FORK_MACHINE_NAME;

/** Stock T3 Code's folders, copied once on first start; never moved or written. */
export const LEGACY_HOME_DIR_NAME = ".t3";
export const LEGACY_USER_DATA_DIR_NAME = "t3code-v2";
