import { describe, expect, it } from "vite-plus/test";

import { resolveDesktopAppBranding } from "./DesktopEnvironment.ts";
import {
  forkAboutPanelOptions,
  forkDesktopAppName,
  forkLinuxDesktopEntry,
} from "./DesktopIdentity.fork.ts";
import { desktopOsLinkScheme } from "./DesktopLinkScheme.fork.ts";

describe("RSI Code on Linux", () => {
  it.each([
    ["0.1.15-rsi.1", "RSI Code"],
    ["0.1.15-rsi-nightly.20261208.1", "RSI Code Nightly"],
  ])("uses the fork identity for %s", (appVersion, displayName) => {
    const input = { appVersion, isDevelopment: false, platform: "linux" } as const;
    const branding = resolveDesktopAppBranding(input);
    const environment = { ...input, displayName, branding };
    expect(branding).toMatchObject({
      baseName: "RSI Code",
      displayName,
    });
    expect(forkDesktopAppName(environment)).toBe(displayName);
    expect(forkAboutPanelOptions(environment).copyright).toContain("An unofficial fork");
    expect(forkLinuxDesktopEntry(appVersion, false).linuxDesktopEntryName).toBe(
      "nz.rsi.rsicode.desktop",
    );
    expect(desktopOsLinkScheme(false, appVersion)).toBe("rsicode");
    expect(desktopOsLinkScheme(true, appVersion)).toBe("t3code-dev");
  });
});
