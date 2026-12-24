import type { ProviderInstanceEnvironment } from "@t3tools/contracts/providerInstance";
import { stripForeignHarnessIdentityEnv, stripInheritedTmuxEnv } from "@t3tools/shared/env";
import * as Effect from "effect/Effect";

import { mergeProviderInstanceEnvironment } from "./instanceEnvironment.ts";

/** Provider spawners pass this complete environment without extending process.env again. */
export function mergeForkProviderInstanceEnvironment(
  environment: ProviderInstanceEnvironment | undefined,
  ownDriverKind?: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
): Effect.Effect<NodeJS.ProcessEnv> {
  return mergeProviderInstanceEnvironment(
    environment,
    stripForeignHarnessIdentityEnv(stripInheritedTmuxEnv(baseEnv), ownDriverKind),
  );
}

/** Strips inherited tmux and foreign harness identity variables in place, for a base env still being built. */
export function stripForkHostEnvironment(
  environment: NodeJS.ProcessEnv,
  ownDriverKind?: string,
): void {
  const kept = stripForeignHarnessIdentityEnv(stripInheritedTmuxEnv(environment), ownDriverKind);
  for (const name of Object.keys(environment)) if (!(name in kept)) delete environment[name];
}

/** Keep removed host values absent even when a runner extends the host environment. */
export function maskOmittedHostEnvironmentFork(environment: NodeJS.ProcessEnv): void {
  for (const name of Object.keys(process.env)) {
    if (!Object.hasOwn(environment, name)) environment[name] = undefined;
  }
}
