import type { DesktopServerModeBridgeFork } from "@t3tools/contracts/serverMode.fork";
import type { IpcRenderer } from "electron";

export const SERVER_MODE_GET_FORK = "fork:server-mode:get";
export const SERVER_MODE_SET_FORK = "fork:server-mode:set";

// Not on Windows: the app cannot spawn its `.cmd` launcher without a shell.
export const makeServerModeBridgeFork = (
  ipc: IpcRenderer,
  platform: NodeJS.Platform,
): DesktopServerModeBridgeFork | undefined =>
  platform === "win32"
    ? undefined
    : {
        get: () => ipc.invoke(SERVER_MODE_GET_FORK),
        set: (mode) => ipc.invoke(SERVER_MODE_SET_FORK, mode),
      };
