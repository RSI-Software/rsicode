// Fork-only (colleague-collab): saved colleagues on a server, and the names they go by here.
import { useAtomValue } from "@effect/atom-react";
import { isHostCredentialRefusal } from "@t3tools/client-runtime/connection";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { sessionDeniesScope } from "@t3tools/client-runtime/state/session";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  type AuthEnvironmentScope,
  type AuthSessionState,
  sessionGrantsScope,
} from "@t3tools/contracts/auth";
import {
  COLLABORATOR_SHARE_SCOPES,
  isCollaboratorSessionFork,
} from "@t3tools/contracts/collaborator.fork";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { provideColleaguePeopleFork } from "../components/collaborator/colleagueInboxState.fork";
import {
  type ColleagueListFork,
  colleagueLoginKeyFork,
  colleagueMachineLabelFork,
  colleaguePeopleFork,
  keptColleagueListsFork,
} from "../components/collaborator/colleaguePeople.logic.fork";
import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import {
  getLocalStorageItem,
  readLocalStorageValue,
  subscribeLocalStorageKey,
  writeLocalStorageValue,
} from "../hooks/useLocalStorage";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations, environmentSummaries } from "./presentation";
import { environmentServerConfigsAtom } from "./server";
import { environmentSession, sessionHasScope } from "./session";

const colleaguesFamily = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "colleagues:subscribe",
  tag: WS_METHODS.colleagueSubscribeFork,
});

/** @public The colleagues saved on `environmentId`'s server, live. */
export const colleaguesAtom = (environmentId: EnvironmentId) =>
  colleaguesFamily({ environmentId, input: {} });

/** @public Whether `environmentId`'s server keeps saved colleagues. */
export const colleaguesServedFork = (
  configs: ReadonlyMap<
    EnvironmentId,
    { readonly environment?: { readonly capabilities: { readonly colleaguesFork?: boolean } } }
  >,
  environmentId: EnvironmentId | null,
) =>
  environmentId !== null &&
  configs.get(environmentId)?.environment?.capabilities.colleaguesFork === true;

/**
 * The error this app last failed to attach each colleague with, by their environment; a later
 * attach clears it. A failed attach leaves no catalog entry, so this is the only sign this app
 * cannot reach them. Kept raw so the reason shows in the current language.
 */
export const colleagueAttachFailuresAtomFork = Atom.make<ReadonlyMap<EnvironmentId, unknown>>(
  new Map(),
).pipe(Atom.keepAlive);

const sameMap = <K, V>(a: ReadonlyMap<K, V>, b: ReadonlyMap<K, V>) =>
  a.size === b.size && [...a].every(([key, value]) => b.get(key) === value);
const sameSet = <T>(a: ReadonlySet<T>, b: ReadonlySet<T>) =>
  a.size === b.size && [...a].every((item) => b.has(item));

/** "pending" while a machine first connects, until its server config and this client's session answer. */
export type ColleagueKeeperFork = "yes" | "no" | "pending";
type Keepers = ReadonlyMap<EnvironmentId, ColleagueKeeperFork>;

/** Environments whose host refused this device's credential, which pairing again fixes. */
export const refusedEnvironmentsAtomFork = Atom.make((get): ReadonlySet<EnvironmentId> => {
  const refused = new Set<EnvironmentId>();
  for (const environmentId of get(environmentCatalog.catalogValueAtom).entries.keys()) {
    const state = get(environmentCatalog.stateAtom(environmentId));
    if (!AsyncResult.isSuccess(state) || state.value.phase !== "blocked") continue;
    const failure = state.value.lastFailure;
    if (failure !== null && isHostCredentialRefusal(failure)) refused.add(environmentId);
  }
  const previous = Option.getOrNull(get.self<ReadonlySet<EnvironmentId>>());
  return previous !== null && sameSet(refused, previous) ? previous : refused;
}).pipe(Atom.withLabel("colleague-refused-environments"));

/** Whether each of my environments keeps colleagues and grants this client `scopes`. */
const colleagueMachinesFork = (label: string, scopes: ReadonlyArray<AuthEnvironmentScope>) =>
  Atom.make((get): Keepers => {
    const keepers = new Map<EnvironmentId, ColleagueKeeperFork>();
    for (const environmentId of get(environmentCatalog.catalogValueAtom).entries.keys()) {
      const session = get(environmentSession.sessionStateAtom(environmentId));
      const presentation = get(environmentPresentations.presentationAtom(environmentId));
      const config = presentation?.serverConfig ?? undefined;
      // Only a first connect is worth waiting for; a machine that never answers keeps nothing now.
      const phase = presentation?.connection.phase;
      const reaching = phase === undefined || phase === "connecting" || phase === "connected";
      keepers.set(
        environmentId,
        !reaching ||
          (config !== undefined && config.environment.capabilities.colleaguesFork !== true) ||
          scopes.some((scope) => sessionDeniesScope(session, scope))
          ? "no"
          : config !== undefined && scopes.every((scope) => sessionHasScope(session, scope))
            ? "yes"
            : "pending",
      );
    }
    const previous = Option.getOrNull(get.self<Keepers>());
    return previous !== null && sameMap(keepers, previous) ? previous : keepers;
  }).pipe(Atom.withLabel(label));

// Listing colleagues needs `access:read`, attaching them `access:write`, saving one the share grant.
const colleagueReadersAtomFork = colleagueMachinesFork("colleague-readers", [AuthAccessReadScope]);
export const colleagueKeepersAtomFork = colleagueMachinesFork("colleague-keepers", [
  AuthAccessReadScope,
  AuthAccessWriteScope,
]);
export const colleagueSaversAtomFork = colleagueMachinesFork("colleague-savers", [
  AuthAccessReadScope,
  ...COLLABORATOR_SHARE_SCOPES,
]);

/**
 * One of my environments that can save a colleague: undefined while one may still answer, null
 * when none can. The copy loop spreads what it saves to the rest.
 */
export const colleagueSaverAtomFork = Atom.make((get): EnvironmentId | null | undefined => {
  if (!get(environmentCatalog.catalogValueAtom).isReady) return undefined;
  const savers = [...get(colleagueSaversAtomFork)];
  const ready = savers.find(([, saves]) => saves === "yes")?.[0];
  if (ready !== undefined) return ready;
  return savers.some(([, saves]) => saves === "pending") ? undefined : null;
}).pipe(Atom.withLabel("colleague-saver"));

/**
 * The colleague list of each machine of mine that lists colleagues. One that stops answering keeps
 * its last list, so an outage neither hides nor unlocks a colleague's machines.
 */
export const myColleagueListsAtomFork = Atom.make((get): ReadonlyArray<ColleagueListFork> => {
  const previous = Option.getOrNull(get.self<ReadonlyArray<ColleagueListFork>>());
  const lists = keptColleagueListsFork(
    previous ?? [],
    [...get(colleagueReadersAtomFork)].map(([server, keeps]) => {
      const result = keeps === "yes" ? get(colleaguesAtom(server)) : undefined;
      return {
        server,
        colleagues:
          result !== undefined && AsyncResult.isSuccess(result) ? result.value : undefined,
      };
    }),
  );
  return previous !== null &&
    previous.length === lists.length &&
    previous.every(
      (list, index) =>
        list.server === lists[index]!.server &&
        list.colleagues === lists[index]!.colleagues &&
        list.retained === lists[index]!.retained,
    )
    ? previous
    : lists;
}).pipe(Atom.withLabel("colleague-lists"));

/** Every colleague once, their machines joined from all my machines, live. */
export const colleaguePeopleAtomFork = Atom.make((get) =>
  colleaguePeopleFork(get(myColleagueListsAtomFork)),
).pipe(Atom.withLabel("colleague-people"));
provideColleaguePeopleFork(colleaguePeopleAtomFork);

/** Every colleague machine, one list per people list, so a failed attach waits for a change. */
export const colleagueMachinesAtomFork = Atom.make((get) =>
  get(colleaguePeopleAtomFork).flatMap((person) => person.machines),
).pipe(Atom.withLabel("colleague-machines"));

const REMOVED_MACHINES_KEY = "t3code:colleague-machines-removed-fork";
const RemovedMachines = Schema.Array(EnvironmentId);
const readRemovedMachines = (): ReadonlySet<EnvironmentId> =>
  new Set(readLocalStorageValue(REMOVED_MACHINES_KEY, [], RemovedMachines));
/** Colleague machines removed from this device; the colleague sync keeps them off it. */
export const removedColleagueMachinesAtomFork = Atom.make((get) => {
  if (typeof window !== "undefined") {
    get.addFinalizer(
      subscribeLocalStorageKey(REMOVED_MACHINES_KEY, () => get.setSelf(readRemovedMachines())),
    );
  }
  return readRemovedMachines();
}).pipe(Atom.keepAlive, Atom.withLabel("colleague-machines:removed"));

/** Keeps a colleague machine off this device until it is added back. */
export const setColleagueMachineRemovedFork = (environmentId: EnvironmentId, removed: boolean) =>
  writeLocalStorageValue(
    REMOVED_MACHINES_KEY,
    (current) =>
      removed
        ? [...new Set([...current, environmentId])]
        : current.filter((id) => id !== environmentId),
    [],
    RemovedMachines,
  );

/** The colleague machines this device pairs: all but those removed from it. A stable list per change, as pairing retries wait for one. */
export const attachableColleagueMachinesAtomFork = Atom.make((get) => {
  const removed = get(removedColleagueMachinesAtomFork);
  return get(colleagueMachinesAtomFork).filter((machine) => !removed.has(machine.environmentId));
}).pipe(Atom.withLabel("colleague-machines:attachable"));

const removalScheduler = createAtomCommandScheduler();
/** One catalog removal per colleague machine at a time, shared by its row and the colleague sync. */
export const removeColleagueMachineFork: typeof environmentCatalog.remove = {
  label: "colleague-machines:remove",
  run: (registry, environmentId) =>
    removalScheduler.schedule(
      registry,
      { mode: "singleFlight", key: (id: EnvironmentId) => id },
      environmentId,
      environmentCatalog.remove.run(registry, environmentId),
    ),
};

/**
 * The name each colleague goes by, by each of their machines. It names them wherever their
 * environment shows. Kept stable while the names hold, as server configs churn.
 */
export const colleagueNamesAtomFork = Atom.make((get): ReadonlyMap<EnvironmentId, string> => {
  const next = new Map(
    get(colleaguePeopleAtomFork).flatMap((person) =>
      person.machines.map((machine) => [machine.environmentId, person.name] as const),
    ),
  );
  const previous = Option.getOrNull(get.self<ReadonlyMap<EnvironmentId, string>>());
  return previous !== null && sameMap(next, previous) ? previous : next;
});

/**
 * The GitHub login of each person a machine shows, by `colleagueLoginKeyFork(machine, subject)`:
 * a colleague under each subject my machines list them by, as "host" on any machine its live
 * server names, and me under the subject their machines hold me by. Stable while the logins hold.
 */
export const personGitHubLoginsAtomFork = Atom.make((get): ReadonlyMap<string, string> => {
  const configs = get(environmentServerConfigsAtom);
  const next = new Map<string, string>();
  for (const { githubLogin, machines } of get(colleaguePeopleAtomFork)) {
    for (const machine of machines) {
      for (const { server, subject, theirSubject } of machine.listings) {
        if (githubLogin !== undefined)
          next.set(colleagueLoginKeyFork(server, subject), githubLogin);
        const mine = configs.get(server)?.settings.githubLoginFork;
        if (theirSubject !== undefined && mine) {
          next.set(colleagueLoginKeyFork(machine.environmentId, theirSubject), mine);
        }
      }
      if (githubLogin !== undefined) {
        next.set(colleagueLoginKeyFork(machine.environmentId, "host"), githubLogin);
      }
    }
  }
  // A live server's own login wins, "" (unlinked) too; an older server's unset key keeps the saved one.
  for (const [environmentId, config] of configs) {
    const host = config.settings.githubLoginFork;
    const key = colleagueLoginKeyFork(environmentId, "host");
    if (host) next.set(key, host);
    else if (host !== undefined) next.delete(key);
  }
  const previous = Option.getOrNull(get.self<ReadonlyMap<string, string>>());
  return previous !== null && sameMap(next, previous) ? previous : next;
}).pipe(Atom.withLabel("person-github-logins"));

/** Each colleague machine's label (`colleagueMachineLabelFork`); their name until the catalog knows it. */
export const colleagueMachineLabelsAtomFork = Atom.make(
  (get): ReadonlyMap<EnvironmentId, string> => {
    const machines = new Map(
      get(environmentSummaries.identitiesAtom).map(({ environmentId, label }) => [
        environmentId,
        label,
      ]),
    );
    const next = new Map(
      [...get(colleagueNamesAtomFork)].map(
        ([environmentId, name]) =>
          [environmentId, colleagueMachineLabelFork(name, machines.get(environmentId))] as const,
      ),
    );
    const previous = Option.getOrNull(get.self<ReadonlyMap<EnvironmentId, string>>());
    return previous !== null && sameMap(next, previous) ? previous : next;
  },
).pipe(Atom.withLabel("colleague-machine-labels"));

/** The catalog's environment identities, each colleague's labelled with their name and machine. */
export const namedIdentitiesAtomFork = Atom.make((get) => {
  const identities = get(environmentSummaries.identitiesAtom);
  const names = get(colleagueMachineLabelsAtomFork);
  return names.size === 0
    ? identities
    : identities.map((identity) => ({
        ...identity,
        label: names.get(identity.environmentId) ?? identity.label,
      }));
});

const COLLEAGUE_ENVIRONMENTS_KEY = "t3code:colleague-environments-fork";
// Each colleague environment in this device's catalog: its person's name, or null for a share host.
const ColleagueEnvironments = Schema.Record(EnvironmentId, Schema.NullOr(Schema.String));
type ColleagueEnvironments = typeof ColleagueEnvironments.Type;
const readColleagueEnvironments = (): ColleagueEnvironments =>
  readLocalStorageValue(COLLEAGUE_ENVIRONMENTS_KEY, {}, ColleagueEnvironments);
const storedColleagueEnvironmentsAtom = Atom.make((get) => {
  if (typeof window !== "undefined") {
    get.addFinalizer(
      subscribeLocalStorageKey(COLLEAGUE_ENVIRONMENTS_KEY, () =>
        get.setSelf(readColleagueEnvironments()),
      ),
    );
  }
  return readColleagueEnvironments();
}).pipe(Atom.keepAlive, Atom.withLabel("colleague-environments:stored"));

/**
 * Records environments' kind as they connect: a colleague's under their name (null for a share
 * host); one left out is mine. Kept on this device, so it never waits on a colleague list.
 */
export const setColleagueEnvironmentsFork = (
  update: (current: ColleagueEnvironments) => ColleagueEnvironments,
) => {
  const current = readColleagueEnvironments();
  const next = update(current);
  const keys = Object.keys(next) as EnvironmentId[];
  if (keys.length === Object.keys(current).length && keys.every((id) => current[id] === next[id]))
    return;
  writeLocalStorageValue(COLLEAGUE_ENVIRONMENTS_KEY, next, {}, ColleagueEnvironments);
};

// Only a signed-in, full-access, non-collaborator session proves a former share host is mine.
const fullAccessSessionFork = (session: AuthSessionState | null) =>
  session !== null &&
  !isCollaboratorSessionFork(session) &&
  sessionGrantsScope(session, AuthAccessWriteScope);

/**
 * An environment's kind: a stored person's name, else a loaded list's, else a stored share host
 * unless a full-access session makes it mine, else its session's. Undefined is mine.
 */
export const environmentKindFork = (
  stored: string | null | undefined,
  name: string | undefined,
  session: AuthSessionState | null,
): string | null | undefined => {
  if (typeof stored === "string") return stored;
  if (name !== undefined) return name;
  if (stored === null) return fullAccessSessionFork(session) ? undefined : null;
  return isCollaboratorSessionFork(session) ? null : undefined;
};

/**
 * The kind of each environment that is not mine: the colleague's name it was attached under, or
 * null for a share host. Every "my environments" list reads this one map. Stable while kinds hold.
 */
export const colleagueEnvironmentsAtomFork = Atom.make(
  (get): ReadonlyMap<EnvironmentId, string | null> => {
    const stored = get(storedColleagueEnvironmentsAtom);
    // A loaded list also names one, so a machine attaching is theirs before its kind is saved.
    const names = get(colleagueNamesAtomFork);
    const next = new Map<EnvironmentId, string | null>();
    for (const environmentId of get(environmentSummaries.environmentIdsAtom)) {
      const kind = environmentKindFork(
        stored[environmentId],
        names.get(environmentId),
        get(environmentSession.sessionStateValueAtom(environmentId)),
      );
      if (kind !== undefined) next.set(environmentId, kind);
    }
    // A colleague machine gone from this device's catalog can still surface through a peer link.
    for (const [environmentId, name] of names) {
      if (!next.has(environmentId)) next.set(environmentId, name);
    }
    const previous = Option.getOrNull(get.self<ReadonlyMap<EnvironmentId, string | null>>());
    return previous !== null && sameMap(next, previous) ? previous : next;
  },
).pipe(Atom.withLabel("colleague-environments"));

export const useColleagueEnvironmentsFork = () => useAtomValue(colleagueEnvironmentsAtomFork);

// A former share host re-paired with full access: its stored null goes, so it stays mine offline.
export const repairedShareHostsAtomFork = Atom.make((get) => {
  const stored = get(storedColleagueEnvironmentsAtom);
  return (Object.keys(stored) as EnvironmentId[]).filter((id) => {
    return (
      stored[id] === null &&
      fullAccessSessionFork(get(environmentSession.sessionStateValueAtom(id)))
    );
  });
}).pipe(Atom.withLabel("colleague-environments:repaired-share-hosts"));

const mineOnly = <T>(all: Atom.Atom<ReadonlyMap<EnvironmentId, T>>) =>
  Atom.make((get): ReadonlyMap<EnvironmentId, T> => {
    const environments = get(all);
    const colleagues = get(colleagueEnvironmentsAtomFork);
    return colleagues.size === 0
      ? environments
      : new Map([...environments].filter(([environmentId]) => !colleagues.has(environmentId)));
  });

/**
 * `environmentPresentations` whose lists hold only my environments. A colleague is a person I pair
 * with; their machines are theirs. A read by id still finds any machine.
 */
export const myEnvironmentPresentationsFork = {
  ...environmentPresentations,
  presentationsAtom: mineOnly(environmentPresentations.presentationsAtom).pipe(
    Atom.withLabel("my-environments"),
  ),
  presentationsWithProvidersAtom: mineOnly(
    environmentPresentations.presentationsWithProvidersAtom,
  ).pipe(Atom.withLabel("my-environments-with-providers")),
  serverConfigsAtom: mineOnly(environmentPresentations.serverConfigsAtom).pipe(
    Atom.withLabel("my-server-configs"),
  ),
  providersByEnvironmentAtom: mineOnly(environmentPresentations.providersByEnvironmentAtom).pipe(
    Atom.withLabel("my-environment-providers"),
  ),
};

/** The full server configs of my environments, host telemetry included. */
export const myServerConfigsAtomFork = mineOnly(environmentServerConfigsAtom).pipe(
  Atom.withLabel("my-full-server-configs"),
);

/** Whether an environment is mine; `current` stays in, so a colleague's open thread still shows. */
export const useMineFork = (current?: EnvironmentId) => {
  const colleagues = useColleagueEnvironmentsFork();
  return (environment: { readonly environmentId: EnvironmentId }) =>
    !colleagues.has(environment.environmentId) || environment.environmentId === current;
};

/** `useMineFork` for code outside a render. */
export const isMineFork = (environment: { readonly environmentId: EnvironmentId }) =>
  !appAtomRegistry.get(colleagueEnvironmentsAtomFork).has(environment.environmentId);

/** Whether Environments lists a machine: mine, or a share host, which has no person to sit under. */
export const useListedEnvironmentFork = () => {
  const colleagues = useColleagueEnvironmentsFork();
  return (environment: { readonly environmentId: EnvironmentId }) =>
    (colleagues.get(environment.environmentId) ?? null) === null;
};

// The device's last colleague list, so an app closed during a removal still forgets them.
export const LastColleagues = Schema.Array(
  Schema.Struct({
    environmentId: EnvironmentId,
    name: Schema.String,
    subject: Schema.optional(Schema.String),
    server: Schema.optional(EnvironmentId),
  }),
);
export const LAST_COLLEAGUES_PREFIX = "t3code:colleagues-fork:";
export const LAST_COLLEAGUES_KEY = `${LAST_COLLEAGUES_PREFIX}mine`;
const readLastColleagues = (key: string) => {
  try {
    return getLocalStorageItem(key, LastColleagues) ?? [];
  } catch {
    return [];
  }
};
// Read as this window starts, before its catalog loads: its first colleague list can arrive after
// another window has already cleaned up and rewritten the stored one. Lists stored per machine of
// mine, before lists joined, name that machine in their key.
export const startupColleagues = (() => {
  try {
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(LAST_COLLEAGUES_PREFIX))
      .flatMap((key) => {
        const server =
          key === LAST_COLLEAGUES_KEY
            ? undefined
            : EnvironmentId.make(key.slice(LAST_COLLEAGUES_PREFIX.length));
        return readLastColleagues(key).map((colleague) => ({ server, ...colleague }));
      });
  } catch {
    return [];
  }
})();

// A device from before kinds were kept: its stored colleague list marks their machines at once, so
// none counts as mine while lists load. Runs once; kinds kept since then win.
try {
  if (localStorage.getItem(COLLEAGUE_ENVIRONMENTS_KEY) === null) {
    setColleagueEnvironmentsFork(() =>
      Object.fromEntries(
        startupColleagues.map(({ environmentId, name }) => [environmentId, name] as const),
      ),
    );
  }
} catch {}
