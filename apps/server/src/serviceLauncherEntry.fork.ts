// oxlint-disable effecttsgo/node-builtin-import -- Keep the launcher independent of Effect.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { forkRuntimeEntryName } from "@t3tools/shared/cliLauncherName.fork";

/** `rsicode` where a fork version has it; versions installed before RSI-1887 hold only `t3`. */
export const forkServiceEntryName = (versionDir: string, version: string, platform: string) => {
  const name = forkRuntimeEntryName(version, platform);
  return name === "rsicode" && !NodeFS.existsSync(NodePath.join(versionDir, name)) ? "t3" : name;
};

/** systemd's ExecStart runtime at `<version>/rsicode` (RSI-1887); upstream's matcher covers `t3`. */
export const FORK_SYSTEMD_UNIT_PROGRAM =
  /^(ExecStart=.*?[\\/]runtime[\\/]versions[\\/])([^\\/\s"]+)([\\/]rsicode)(?=["\s])/m;
