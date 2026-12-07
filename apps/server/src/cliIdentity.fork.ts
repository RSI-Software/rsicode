import * as HostProcess from "@t3tools/shared/HostProcess";
import { forkCliIdentity } from "@t3tools/shared/cliLauncherName.fork";
import * as Context from "effect/Context";

import packageJson from "../package.json" with { type: "json" };

export function serverCliIdentityForVersion(version: string) {
  return forkCliIdentity(version, Context.get(Context.empty(), HostProcess.Platform));
}

export const serverCliIdentity = serverCliIdentityForVersion(packageJson.version);
export const { command: cliName, appName } = serverCliIdentity;
