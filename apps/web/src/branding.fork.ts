import type { DesktopAppBranding, DesktopAppStageLabel } from "@t3tools/contracts/ipc";
import {
  FORK_APP_NAME,
  forkAppDisplayName,
  forkIdentityApplies,
} from "@t3tools/shared/forkIdentity";

import { resolveWebAppStageLabel } from "./branding.logic";

/** Web builds brand as RSI Code; desktop injects its own branding, so it wins there. */
export function forkWebAppBranding(): DesktopAppBranding | null {
  if (import.meta.env.DEV || !forkIdentityApplies(import.meta.env.APP_VERSION)) return null;
  // Nightly release artifacts can be built without a hosted channel.
  const stageLabel = (
    import.meta.env.APP_VERSION.includes("-rsi-nightly.")
      ? "Nightly"
      : resolveWebAppStageLabel({
          hostedAppChannel: import.meta.env.VITE_HOSTED_APP_CHANNEL,
          development: import.meta.env.DEV,
        })
  ) as DesktopAppStageLabel;
  return { baseName: FORK_APP_NAME, stageLabel, displayName: forkAppDisplayName(stageLabel) };
}
