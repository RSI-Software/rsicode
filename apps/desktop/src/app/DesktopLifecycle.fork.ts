import * as Effect from "effect/Effect";

import * as HostProcess from "@t3tools/shared/HostProcess";

// Electron's relauncher outlives the app, but not the AppImage mount behind the executable: the
// runtime unmounts once our process exits, so relaunch through the AppImage file itself.
export const appImageRelaunchTarget = Effect.gen(function* () {
  const env = yield* HostProcess.Environment;
  const executablePath = yield* HostProcess.ExecutablePath;
  const { APPDIR: appDir, APPIMAGE: appImage } = env;
  return appDir && appImage && executablePath.startsWith(`${appDir}/`)
    ? { execPath: appImage }
    : {};
});
