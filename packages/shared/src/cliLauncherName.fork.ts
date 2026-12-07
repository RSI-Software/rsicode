import { FORK_APP_NAME, FORK_MACHINE_NAME, forkIdentityApplies } from "./forkIdentity.ts";

export function forkCliIdentity(version: string, platform: string) {
  return platform === "linux" && forkIdentityApplies(version)
    ? { command: FORK_MACHINE_NAME, appName: FORK_APP_NAME, serviceName: FORK_MACHINE_NAME }
    : { command: "t3", appName: "T3 Code", serviceName: "t3code" };
}
