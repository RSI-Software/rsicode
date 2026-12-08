import type { DesktopServerModeBridgeFork } from "@t3tools/contracts";
import type { IpcRenderer } from "electron";

export const SERVER_MODE_GET_FORK = "fork:server-mode:get";
export const SERVER_MODE_SET_FORK = "fork:server-mode:set";

export const makeServerModeBridgeFork = (ipc: IpcRenderer): DesktopServerModeBridgeFork => ({
  get: () => ipc.invoke(SERVER_MODE_GET_FORK),
  set: (mode) => ipc.invoke(SERVER_MODE_SET_FORK, mode),
});
