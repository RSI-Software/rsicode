import { FORK_MACHINE_NAME } from "./forkIdentity.ts";

export const forkLauncherName = (windows: boolean) =>
  windows ? `${FORK_MACHINE_NAME}.cmd` : FORK_MACHINE_NAME;

export const forkLauncherNames = (windows: boolean) =>
  windows ? [forkLauncherName(windows), `${FORK_MACHINE_NAME}.exe`] : [FORK_MACHINE_NAME];
