// Fork-only (colleague-collab): one entry per colleague, their machines under them, joined from
// every machine of mine that keeps colleagues.
import type { ColleagueFork, EnvironmentId } from "@t3tools/contracts";

/** One colleague machine, as `server` (a machine of mine) saved it. */
export interface ColleagueMachineFork extends ColleagueFork {
  readonly server: EnvironmentId;
}

export interface ColleaguePersonFork {
  /** Their earliest saved machine; what the inbox switch stores. */
  readonly key: EnvironmentId;
  readonly name: string;
  readonly githubLogin: string | undefined;
  /** Each of their machines once, earliest saved first. */
  readonly machines: ReadonlyArray<ColleagueMachineFork>;
}

export interface ColleagueListFork {
  readonly server: EnvironmentId;
  readonly colleagues: ReadonlyArray<ColleagueFork>;
}

/**
 * Machines are one person when one of my servers lists them under one subject, which it does only
 * once that person proved them. A machine two of my servers list joins both. `personId` is the
 * colleague's own claim, so it never groups.
 */
export function colleaguePeopleFork(
  lists: ReadonlyArray<ColleagueListFork>,
): ReadonlyArray<ColleaguePersonFork> {
  const parent = new Map<string, string>();
  const root = (key: string): string => {
    const up = parent.get(key) ?? key;
    if (up === key) return key;
    const top = root(up);
    parent.set(key, top);
    return top;
  };
  const machines = new Map<EnvironmentId, ColleagueMachineFork[]>();
  for (const { server, colleagues } of lists) {
    for (const colleague of colleagues) {
      const subject = root(`${server}\n${colleague.subject}`);
      const machine = root(colleague.environmentId);
      if (subject !== machine) parent.set(subject, machine);
      machines.set(colleague.environmentId, [
        ...(machines.get(colleague.environmentId) ?? []),
        { ...colleague, server },
      ]);
    }
  }
  const groups = new Map<string, ColleagueMachineFork[]>();
  for (const [environmentId, rows] of machines) {
    const group = root(environmentId);
    groups.set(group, [...(groups.get(group) ?? []), rows[0]!]);
  }
  return [...groups.values()]
    .map((group) => {
      const machinesOf = group.toSorted((a, b) => a.savedAt.localeCompare(b.savedAt));
      const latest = machinesOf.at(-1)!;
      return {
        key: machinesOf[0]!.environmentId,
        name: latest.name,
        githubLogin: machinesOf.findLast((machine) => machine.githubLogin !== undefined)
          ?.githubLogin,
        machines: machinesOf,
      };
    })
    .toSorted((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
}
