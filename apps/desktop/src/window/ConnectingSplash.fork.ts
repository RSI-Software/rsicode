import type * as Electron from "electron";

const UPSTREAM_SPLASH_LABEL = "Connecting to WSL…";
const SERVICE_SPLASH_LABEL = "Connecting to the background service…";

/**
 * Upstream shows the connecting splash only for WSL on Windows; off Windows the fork shows it
 * only while the background service starts, so its data URL names the service instead.
 */
export const relabelConnectingSplashFork = (
  splash: Pick<Electron.BrowserWindow, "loadURL">,
  platform: NodeJS.Platform,
): void => {
  if (platform === "win32") return;
  const loadURL = splash.loadURL.bind(splash);
  splash.loadURL = (url, options) =>
    loadURL(
      url.replace(
        encodeURIComponent(UPSTREAM_SPLASH_LABEL),
        encodeURIComponent(SERVICE_SPLASH_LABEL),
      ),
      options,
    );
};
