import { forkCliIdentity } from "@t3tools/shared/cliLauncherName.fork";

import packageJson from "../package.json" with { type: "json" };

/** `ps` shows a fork Linux build as `rsicode`, like its executable (RSI-1887). */
export const forkProcessName = forkCliIdentity(packageJson.version, "linux").command;
