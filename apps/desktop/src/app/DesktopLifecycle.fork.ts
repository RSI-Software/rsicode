// oxlint-disable effecttsgo/node-builtin-import -- the relaunch child must outlive this process and its scope.
import * as NodeChildProcess from "node:child_process";

import * as Effect from "effect/Effect";

import * as HostProcess from "@t3tools/shared/HostProcess";

import { CLOSE_INHERITED_FDS_THEN_EXEC } from "../electron/appImageRelaunch.ts";

// Electron's relauncher cannot reopen an AppImage: our executable's mount goes when we exit, and
// the relauncher runs with no_new_privs (Chromium's LaunchOptions default), so the AppImage's
// setuid fusermount cannot mount it again. Start the AppImage file once this process is gone.
export const forkRelaunchAppImage = Effect.fn("DesktopLifecycle.forkRelaunchAppImage")(function* (
  args: ReadonlyArray<string>,
) {
  const { APPDIR: appDir, APPIMAGE: appImage } = yield* HostProcess.Environment;
  if (!appDir || !appImage || !(yield* HostProcess.ExecutablePath).startsWith(`${appDir}/`)) {
    return false;
  }
  // The single-instance lock holds until we exit; an instance started before then quits.
  const script = `while kill -0 "$0" 2>/dev/null; do sleep 0.1; done; ${CLOSE_INHERITED_FDS_THEN_EXEC}`;
  yield* Effect.sync(() =>
    NodeChildProcess.spawn("bash", ["-p", "-c", script, String(process.pid), appImage, ...args], {
      detached: true,
      stdio: "ignore",
    }).unref(),
  );
  return true;
});
