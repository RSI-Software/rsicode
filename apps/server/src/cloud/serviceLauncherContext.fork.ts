import { SERVICE_LAUNCHER_CONTEXT_ENV } from "./serviceProtocol.ts";

const held = new WeakMap<NodeJS.ProcessEnv, string>();

/**
 * Moves the launcher context out of `process.env` at process start. A trial
 * child keeps a pending context for life, and every agent, provider, and test
 * it spawns would otherwise inherit an update whose `dbPath` is the live
 * database (RSI-Software/rsicode#1707).
 */
export function takeServiceLauncherContextFork(env: NodeJS.ProcessEnv = process.env): void {
  const raw = env[SERVICE_LAUNCHER_CONTEXT_ENV];
  if (raw === undefined) return;
  held.set(env, raw);
  delete env[SERVICE_LAUNCHER_CONTEXT_ENV];
}

/**
 * The only way to read the launcher context: `environment`'s own, or the one
 * `takeServiceLauncherContextFork` moved out of it.
 */
export function serviceLauncherContextFork(environment: NodeJS.ProcessEnv): string | undefined {
  return environment[SERVICE_LAUNCHER_CONTEXT_ENV] ?? held.get(environment);
}
