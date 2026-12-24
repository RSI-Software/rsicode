import type { SpawnCommandOptions } from "@t3tools/shared/shell";
import type { AcpSessionRuntimeOptions } from "./AcpSessionRuntime.ts";

export function withSpawnIdentityFork(options: AcpSessionRuntimeOptions): AcpSessionRuntimeOptions {
  const { sessionIdentity, spawn } = options;
  return sessionIdentity && !options.connect
    ? { ...options, spawn: { ...spawn, sessionIdentity } }
    : options;
}

export function providerSpawnOptionsFork(
  env: NodeJS.ProcessEnv,
): Pick<SpawnCommandOptions, "env" | "extendEnv"> {
  return { env, extendEnv: false };
}
