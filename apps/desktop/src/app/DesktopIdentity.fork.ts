import type { DesktopAppBranding, DesktopAppStageLabel } from "@t3tools/contracts";
import { forkAppDisplayName } from "@t3tools/shared/forkAppName.fork";
import {
  FORK_APP_ID,
  FORK_APP_NAME,
  FORK_ATTRIBUTION,
  FORK_PUBLISHER,
} from "@t3tools/shared/forkIdentity";
import * as Option from "effect/Option";

// Packaged builds run as RSI Code beside stock T3 Code (RSI-1858); dev keeps upstream's names and ids.

export const forkDesktopAppBranding = (
  isDevelopment: boolean,
  stageLabel: DesktopAppStageLabel,
): DesktopAppBranding | null =>
  isDevelopment
    ? null
    : { baseName: FORK_APP_NAME, stageLabel, displayName: forkAppDisplayName(stageLabel) };

/** Also names the Wayland app id and the Linux window class, which Chromium derives from it. */
const FORK_LINUX_DESKTOP_ENTRY_NAME = `${FORK_APP_ID}.desktop`;

type ForkDesktopIdentity = Partial<Record<"appUserModelId" | "linuxDesktopEntryName", string>>;

export const forkLinuxDesktopEntry = (isDevelopment: boolean): ForkDesktopIdentity =>
  isDevelopment ? {} : { linuxDesktopEntryName: FORK_LINUX_DESKTOP_ENTRY_NAME };

export const forkDesktopIdentity = (
  isDevelopment: boolean,
  appUserModelIdOverride: Option.Option<string>,
): ForkDesktopIdentity => ({
  ...forkLinuxDesktopEntry(isDevelopment),
  ...(isDevelopment || Option.isSome(appUserModelIdOverride)
    ? {}
    : { appUserModelId: FORK_APP_ID }),
});

/**
 * The Electron app name: menus, notifications, and Linux's "<name> Safe Storage" keyring entry,
 * which encrypts saved secrets and cookies. Upstream's `${baseName} ${stageLabel}` would read
 * "RSI Code Beta" on stable.
 */
export const forkElectronAppName = (environment: {
  readonly isDevelopment: boolean;
  readonly displayName: string;
}): string | undefined => (environment.isDevelopment ? undefined : environment.displayName);

/** Linux shows no credits, so the copyright line carries the attribution on every platform. */
export const FORK_ABOUT_PANEL_OPTIONS = {
  copyright: `© ${FORK_PUBLISHER} · ${FORK_ATTRIBUTION}`,
};
