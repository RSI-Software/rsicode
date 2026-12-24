import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { projectEnvironment } from "~/state/projects";
import { withProjectFileTimeoutFork } from "./t3ProjectFileDefaults.fork";

/** Fork: whether a project has `.config/wt.toml`, read like its t3.json. */
const worktrunkConfigAtom = (environmentId: EnvironmentId, workspaceRoot: string) =>
  projectEnvironment.readFile({
    environmentId,
    input: { cwd: workspaceRoot, relativePath: ".config/wt.toml", allowMissing: true },
  });

export async function readWorktrunkConfig(
  environmentId: EnvironmentId,
  workspaceRoot: string,
  signal?: AbortSignal,
): Promise<boolean> {
  const result = await withProjectFileTimeoutFork(executeAtomQuery)(
    appAtomRegistry,
    worktrunkConfigAtom(environmentId, workspaceRoot),
    { reportDefect: false, reportFailure: false, signal },
  );
  return result._tag === "Success" && result.value.exists !== false;
}

/** `undefined` until a read has loaded. */
export function peekWorktrunkConfig(
  environmentId: EnvironmentId,
  workspaceRoot: string,
): boolean | undefined {
  const result = appAtomRegistry.get(worktrunkConfigAtom(environmentId, workspaceRoot));
  return AsyncResult.isSuccess(result) ? result.value.exists !== false : undefined;
}
