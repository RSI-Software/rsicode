import type { DesktopAppBranding, DesktopAppStageLabel } from "@t3tools/contracts/ipc";
import {
  FORK_APP_ID,
  FORK_APP_NAME,
  FORK_ATTRIBUTION,
  FORK_PUBLISHER,
  forkAppDisplayName,
  forkIdentityApplies,
} from "@t3tools/shared/forkIdentity";

export const forkDesktopAppBranding = (
  input: { readonly appVersion: string; readonly isDevelopment: boolean },
  stageLabel: DesktopAppStageLabel,
): DesktopAppBranding | undefined =>
  !input.isDevelopment && forkIdentityApplies(input.appVersion)
    ? { baseName: FORK_APP_NAME, stageLabel, displayName: forkAppDisplayName(stageLabel) }
    : undefined;

export const forkLinuxDesktopEntry = (version: string, isDevelopment: boolean) =>
  !isDevelopment && forkIdentityApplies(version)
    ? { linuxDesktopEntryName: `${FORK_APP_ID}.desktop` }
    : {};

export const forkDesktopAppName = (environment: {
  readonly platform: NodeJS.Platform;
  readonly isDevelopment: boolean;
  readonly appVersion: string;
  readonly displayName: string;
  readonly branding: Pick<DesktopAppBranding, "baseName" | "stageLabel">;
}) =>
  environment.platform === "linux" &&
  !environment.isDevelopment &&
  forkIdentityApplies(environment.appVersion)
    ? environment.displayName
    : `${environment.branding.baseName} ${environment.branding.stageLabel}`;

export const forkAboutPanelOptions = (environment: Parameters<typeof forkDesktopAppName>[0]) =>
  environment.platform === "linux" &&
  !environment.isDevelopment &&
  forkIdentityApplies(environment.appVersion)
    ? { copyright: `© ${FORK_PUBLISHER} · ${FORK_ATTRIBUTION}` }
    : {};
