import { threadKey } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";

export function quietThreadShellListFork(
  shells: ReadonlyArray<EnvironmentThreadShell>,
  hidden: ReadonlySet<string>,
  movedCopies: ReadonlySet<string>,
  cache: Map<string, EnvironmentThreadShell>,
  quietShell: (key: string, shell: EnvironmentThreadShell) => EnvironmentThreadShell,
): ReadonlyArray<EnvironmentThreadShell> {
  const listed = new Set<string>();
  const next: EnvironmentThreadShell[] = [];
  for (const shell of shells) {
    const key = threadKey({ environmentId: shell.environmentId, threadId: shell.id });
    listed.add(key);
    if (!hidden.has(key) && !movedCopies.has(key)) next.push(quietShell(key, shell));
  }
  for (const key of cache.keys()) if (!listed.has(key)) cache.delete(key);
  return next;
}
