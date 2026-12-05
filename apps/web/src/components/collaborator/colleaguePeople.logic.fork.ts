// Fork-only (colleague-collab): one entry per colleague, their machines under them, joined from
// every machine of mine that keeps colleagues.
import {
  collaboratorAgentNameFork,
  type ColleagueFork,
  type EnvironmentId,
} from "@t3tools/contracts";

/** One machine of mine listing a colleague machine under a subject of its own. */
export interface ColleagueListingFork {
  readonly server: EnvironmentId;
  readonly subject: string;
  /** The subject their machine holds me by when this machine of mine pairs it. */
  readonly theirSubject?: string | undefined;
}

/** One colleague machine, as `server` (a machine of mine) saved it. */
export interface ColleagueMachineFork extends ColleagueFork {
  readonly server: EnvironmentId;
  /** Every machine of mine listing it: each can pair it, and each knows them by its own subject. */
  readonly listings: ReadonlyArray<ColleagueListingFork>;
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
  /** The keeper has not answered since: its last answer, kept so an outage changes no one. */
  readonly retained?: boolean;
}

/**
 * Machines are one person when one of my servers lists them under one subject, which it does only
 * once that person proved them. A machine two of my servers list joins both. `personId` is the
 * colleague's own claim, so it never groups. Returns each machine's group.
 */
export function joinColleagueMachinesFork(
  listings: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly server?: EnvironmentId | undefined;
    readonly subject?: string | undefined;
  }>,
): (environmentId: EnvironmentId) => string {
  const parent = new Map<string, string>();
  const root = (key: string): string => {
    const up = parent.get(key) ?? key;
    if (up === key) return key;
    const top = root(up);
    parent.set(key, top);
    return top;
  };
  for (const { environmentId, server, subject } of listings) {
    if (subject === undefined) continue;
    const person = root(`${server}\n${subject}`);
    const machine = root(environmentId);
    if (person !== machine) parent.set(person, machine);
  }
  return root;
}

export function colleaguePeopleFork(
  lists: ReadonlyArray<ColleagueListFork>,
): ReadonlyArray<ColleaguePersonFork> {
  const machines = new Map<EnvironmentId, ColleagueMachineFork>();
  for (const { server, colleagues } of lists) {
    for (const colleague of colleagues) {
      const listing = { server, subject: colleague.subject, theirSubject: colleague.theirSubject };
      const known = machines.get(colleague.environmentId);
      machines.set(
        colleague.environmentId,
        known === undefined
          ? { ...colleague, server, listings: [listing] }
          : { ...known, listings: [...known.listings, listing] },
      );
    }
  }
  const root = joinColleagueMachinesFork(
    lists.flatMap(({ server, colleagues }) =>
      colleagues.map(({ environmentId, subject }) => ({ environmentId, server, subject })),
    ),
  );
  const groups = new Map<string, ColleagueMachineFork[]>();
  for (const [environmentId, machine] of machines) {
    const group = root(environmentId);
    groups.set(group, [...(groups.get(group) ?? []), machine]);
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

/** Each keeper's newest answer; one that has not answered keeps its last list until it does. */
export function keptColleagueListsFork(
  previous: ReadonlyArray<ColleagueListFork>,
  keepers: ReadonlyArray<{
    readonly server: EnvironmentId;
    readonly colleagues: ReadonlyArray<ColleagueFork> | undefined;
  }>,
): ReadonlyArray<ColleagueListFork> {
  return keepers.flatMap(({ server, colleagues }): ColleagueListFork[] => {
    if (colleagues !== undefined) return [{ server, colleagues }];
    const last = previous.find((list) => list.server === server);
    return last === undefined ? [] : [{ server, colleagues: last.colleagues, retained: true }];
  });
}

/** Where a colleague's GitHub login is found: their subject on the machine of mine showing them. */
export const colleagueLoginKeyFork = (server: EnvironmentId, subject: string) =>
  `${server}\n${subject}`;

/** The one way to find a person's GitHub login: who `server` shows under `subject`; "host" is its owner. */
export const githubLoginOfFork = (
  logins: ReadonlyMap<string, string>,
  server: EnvironmentId | null,
  subject: string | null | undefined,
) =>
  server === null || subject == null
    ? undefined
    : logins.get(colleagueLoginKeyFork(server, subject));

/**
 * Every saved colleague a machine shows, by `colleagueLoginKeyFork(machine, subject)`: each colleague
 * under the subject my machines list them by, and me under the subject their machines hold me by.
 */
export const savedColleagueKeysFork = (people: ReadonlyArray<ColleaguePersonFork>) =>
  new Set(
    people.flatMap(({ machines }) =>
      machines.flatMap((machine) =>
        machine.listings.flatMap(({ server, subject, theirSubject }) => [
          colleagueLoginKeyFork(server, subject),
          ...(theirSubject === undefined
            ? []
            : [colleagueLoginKeyFork(machine.environmentId, theirSubject)]),
        ]),
      ),
    ),
  );

/** A line's author as the thread shows it: no `subject` for a guest-link user or an unsigned line. */
export interface ThreadLineAuthorFork {
  readonly name: string;
  readonly subject?: string | undefined;
  readonly host?: boolean | undefined;
}

/**
 * The names on a thread's lines that belong to a saved colleague, or their agent, among the people
 * it is shared with. Exactly one may bear a name, and every line under it must be theirs; the host's
 * own lines do not count.
 */
export const savedColleagueNamesFork = (
  sharedWith: ReadonlyArray<{ readonly subject: string; readonly name: string }>,
  saved: (subject: string) => boolean,
  lines: Iterable<ThreadLineAuthorFork>,
) => {
  const authors = new Map<string, Set<string | undefined>>();
  for (const { name, subject, host } of lines) {
    if (host !== true) authors.set(name, (authors.get(name) ?? new Set()).add(subject));
  }
  // Each name and agent name to the one person bearing it; null where two do.
  const owners = new Map<string, string | null>();
  for (const { name, subject } of sharedWith) {
    for (const alias of [name, collaboratorAgentNameFork(name)]) {
      owners.set(alias, owners.has(alias) ? null : subject);
    }
  }
  return [...owners].flatMap(([name, subject]) =>
    subject !== null &&
    saved(subject) &&
    [...(authors.get(name) ?? [])].every((author) => author === subject)
      ? [name]
      : [],
  );
};

/**
 * A colleague machine's label: their name, then the machine's own, so two machines of one person
 * read differently. Shown only: the catalog keeps the machine's own label.
 */
export const colleagueMachineLabelFork = (name: string, machine: string | undefined) =>
  machine && machine !== name ? `${name} · ${machine}` : name;
