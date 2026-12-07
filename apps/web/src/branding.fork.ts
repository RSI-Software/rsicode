import type { DesktopAppBranding, DesktopAppStageLabel } from "@t3tools/contracts";
import { forkAppDisplayName } from "@t3tools/shared/forkAppName.fork";
import { FORK_APP_NAME } from "@t3tools/shared/forkIdentity";

import { resolveWebAppStageLabel } from "./branding.logic";

/** Web builds brand as RSI Code; desktop injects its own branding, so it wins there. */
export function forkWebAppBranding(): DesktopAppBranding | null {
  if (window.desktopBridge) return null;
  // Web labels are Dev, Beta, Nightly or Latest; Latest renders as the bare name like Beta.
  const stageLabel = resolveWebAppStageLabel({
    hostedAppChannel: import.meta.env.VITE_HOSTED_APP_CHANNEL,
    development: import.meta.env.DEV,
  }) as DesktopAppStageLabel;
  return { baseName: FORK_APP_NAME, stageLabel, displayName: forkAppDisplayName(stageLabel) };
}
