// Fork-only (colleague-collab): one entry per colleague, their machines under them, joined from
// every environment of mine that keeps colleagues; the one place machines group by person.
import {
  collaboratorAgentNameFork,
  type CollaboratorShareFork,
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
 * once that person proved them. A machine two of my servers list joins both. Returns each
 * machine's group.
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

/** A person's name and picture: the latest saved machine's name, the latest linked login. */
export function colleagueIdentityFork(machines: ReadonlyArray<ColleagueFork>) {
  const saved = machines.toSorted((a, b) => a.savedAt.localeCompare(b.savedAt));
  return {
    name: saved.at(-1)!.name,
    githubLogin: saved.findLast((machine) => machine.githubLogin !== undefined)?.githubLogin,
  };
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
      return {
        key: machinesOf[0]!.environmentId,
        ...colleagueIdentityFork(machinesOf),
        machines: machinesOf,
      };
    })
    .toSorted((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
}

/** A colleague machine `from` holds and `to`, another of my environments, lacks. */
export interface ColleagueCopyFork {
  readonly to: EnvironmentId;
  /** Vouches for `to` to the machine; `colleague` is its row there. */
  readonly from: EnvironmentId;
  readonly colleague: ColleagueFork;
  /** The subject `to` holds this person under already; absent, `to` saves them fresh. */
  readonly subject: string | undefined;
}

/**
 * Every colleague machine one of `savers` lists and another, whose list answered, lacks: each of my
 * environments keeps the whole list. The first saver listing it vouches. Another environment's
 * subject never names anyone on `to`: two people may share it. A copy `running` holds its person's
 * turn; one `waiting` its retry gives way to the person's next machine.
 */
export function colleagueCopiesFork(
  lists: ReadonlyArray<ColleagueListFork>,
  savers: ReadonlySet<EnvironmentId>,
  copying: (to: EnvironmentId, machine: EnvironmentId) => "running" | "waiting" | undefined = () =>
    undefined,
): ReadonlyArray<ColleagueCopyFork> {
  const held = new Map<EnvironmentId, { from: EnvironmentId; colleague: ColleagueFork }>();
  for (const { server, colleagues } of lists) {
    if (!savers.has(server)) continue;
    for (const colleague of colleagues) {
      if (!held.has(colleague.environmentId))
        held.set(colleague.environmentId, { from: server, colleague });
    }
  }
  const root = joinColleagueMachinesFork(
    lists.flatMap(({ server, colleagues }) =>
      colleagues.map(({ environmentId, subject }) => ({ environmentId, server, subject })),
    ),
  );
  return lists.flatMap(({ server: to, colleagues, retained }) => {
    if (retained === true || !savers.has(to)) return [];
    const subjects = new Map(colleagues.map((saved) => [root(saved.environmentId), saved.subject]));
    // A person `to` lacks gets one machine first; the rest follow under the subject it saves.
    const fresh = new Set(
      [...held.keys()].filter((machine) => copying(to, machine) === "running").map(root),
    );
    return [...held.values()].flatMap(({ from, colleague }) => {
      const person = root(colleague.environmentId);
      const subject = subjects.get(person);
      if (
        colleagues.some((saved) => saved.environmentId === colleague.environmentId) ||
        colleague.environmentId === to ||
        (subject === undefined && fresh.has(person)) ||
        copying(to, colleague.environmentId) !== undefined
      ) {
        return [];
      }
      if (subject === undefined) fresh.add(person);
      return [{ to, from, colleague, subject }];
    });
  });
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

/** A line's author as the thread shows it: no `subject` for a guest-link user or an unsigned line. */
export interface ThreadLineAuthorFork {
  readonly name: string;
  readonly subject?: string | undefined;
  readonly host?: boolean | undefined;
}

/**
 * The names on a thread's lines that belong to a saved colleague, or their agent, among the people
 * it is shared with, as the host marks them. Exactly one may bear a name, and every line under it
 * must be theirs; the host's own lines do not count.
 */
export const savedColleagueNamesFork = (
  sharedWith: ReadonlyArray<Pick<CollaboratorShareFork, "subject" | "name" | "colleague">>,
  lines: Iterable<ThreadLineAuthorFork>,
) => {
  const authors = new Map<string, Set<string | undefined>>();
  for (const { name, subject, host } of lines) {
    if (host !== true) authors.set(name, (authors.get(name) ?? new Set()).add(subject));
  }
  // Each name and agent name to the one person bearing it, if a colleague; null where two do.
  const owners = new Map<string, string | null>();
  for (const { name, subject, colleague } of sharedWith) {
    for (const alias of [name, collaboratorAgentNameFork(name)]) {
      owners.set(alias, owners.has(alias) || colleague !== true ? null : subject);
    }
  }
  return [...owners].flatMap(([name, subject]) =>
    subject !== null && [...(authors.get(name) ?? [])].every((author) => author === subject)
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
