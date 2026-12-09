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
  COLLABORATOR_SHARE_SCOPES,
  EnvironmentId,
  isCollaboratorSessionFork,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import {
  type ColleagueKeeperFork,
  pickColleagueHomeFork,
} from "../components/collaborator/colleagueHome.logic.fork";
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
import { environmentPresentations, environmentSummaries } from "./presentation";
import { localEnvironmentIdAtom } from "./primaryEnvironment";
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

const CHOSEN_HOME_KEY = "t3code:colleague-home-fork";
const ChosenHome = Schema.NullOr(EnvironmentId);
const readChosenHome = () => readLocalStorageValue(CHOSEN_HOME_KEY, null, ChosenHome);
/** The machine picked to keep my colleagues on this device, if any; it follows other windows too. */
export const chosenColleagueHomeAtomFork = Atom.make((get) => {
  if (typeof window !== "undefined") {
    get.addFinalizer(
      subscribeLocalStorageKey(CHOSEN_HOME_KEY, () => get.setSelf(readChosenHome())),
    );
  }
  return readChosenHome();
}).pipe(Atom.keepAlive, Atom.withLabel("colleague-home:chosen"));

/** Keeps my colleagues on `environmentId` from now on, on this device. */
export const chooseColleagueHomeFork = (environmentId: EnvironmentId) =>
  writeLocalStorageValue(CHOSEN_HOME_KEY, environmentId, null, ChosenHome);

/** Whether this session can save colleagues on its machine: an invite needs the share grant. */
export const canSaveColleaguesFork = (
  session: AsyncResult.AsyncResult<AuthSessionState, unknown>,
) => COLLABORATOR_SHARE_SCOPES.every((scope) => sessionHasScope(session, scope));

const sameMap = <K, V>(a: ReadonlyMap<K, V>, b: ReadonlyMap<K, V>) =>
  a.size === b.size && [...a].every(([key, value]) => b.get(key) === value);
const sameSet = <T>(a: ReadonlySet<T>, b: ReadonlySet<T>) =>
  a.size === b.size && [...a].every((item) => b.has(item));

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

/** Whether each machine keeps colleagues and grants this client `scopes`; see `pickColleagueHomeFork`. */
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

const pickHome = (get: Atom.AtomContext, keepers: Keepers) =>
  pickColleagueHomeFork({
    ready: get(environmentCatalog.catalogValueAtom).isReady,
    chosen: get(chosenColleagueHomeAtomFork),
    local: get(localEnvironmentIdAtom),
    keepers,
  });

/** The machine that saves new colleagues; every keeper is attached. */
export const colleagueHomeAtomFork = Atom.make((get) =>
  pickHome(get, get(colleagueSaversAtomFork)),
).pipe(Atom.withLabel("colleague-home"));

/** The machine saving new colleagues, or null while loading or undecided. */
export const colleagueHomeIdAtomFork = Atom.make((get) => {
  const home = get(colleagueHomeAtomFork);
  return home.kind === "home" ? home.environmentId : null;
}).pipe(Atom.withLabel("colleague-home-id"));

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

/** Saved colleagues' machines; each lives under its person in Colleagues. Stable while they hold. */
const colleagueMachineIdsAtomFork = Atom.make((get): ReadonlySet<EnvironmentId> => {
  const ids = new Set(get(colleagueNamesAtomFork).keys());
  const previous = Option.getOrNull(get.self<ReadonlySet<EnvironmentId>>());
  return previous !== null && sameSet(ids, previous) ? previous : ids;
});

/**
 * The environments that belong to a colleague: each one saved here, and each this app reaches with
 * a share link's session, as its server says; a pairing with the same scopes stays mine. Saved
 * ones count while offline too. Stable while they hold.
 */
export const colleagueEnvironmentIdsAtomFork = Atom.make((get): ReadonlySet<EnvironmentId> => {
  const ids = new Set(get(colleagueMachineIdsAtomFork));
  for (const { environmentId } of get(environmentSummaries.identitiesAtom)) {
    if (isCollaboratorSessionFork(get(environmentSession.sessionStateValueAtom(environmentId)))) {
      ids.add(environmentId);
    }
  }
  const previous = Option.getOrNull(get.self<ReadonlySet<EnvironmentId>>());
  return previous !== null && sameSet(ids, previous) ? previous : ids;
});

/** Whether a machine is mine; a colleague's refuses my thread starts and PR requests. */
export const useOwnEnvironmentFork = () => {
  const colleagues = useAtomValue(colleagueEnvironmentIdsAtomFork);
  return (environment: { readonly environmentId: EnvironmentId }) =>
    !colleagues.has(environment.environmentId);
};

/** `environments` that are mine, plus `current` even if it is a colleague's, so it still shows. */
export const useOwnEnvironmentsFork = <T extends { readonly environmentId: EnvironmentId }>(
  environments: readonly T[],
  current: EnvironmentId | undefined,
) => {
  const own = useOwnEnvironmentFork();
  return environments.filter(
    (environment) => own(environment) || environment.environmentId === current,
  );
};

/**
 * Keeps only `own` machines, in place: upstream builds a `const`. A plain call, not a hook, so the
 * React Compiler counts it as building `machines` and rebuilds them when `own` changes.
 */
export const keepOwnMachinesFork = (
  machines: { readonly environmentId: EnvironmentId }[],
  own: ReturnType<typeof useOwnEnvironmentFork>,
) => {
  machines.splice(0, machines.length, ...machines.filter(own));
};

/** Whether Environments lists a machine: a saved colleague's lives under them; a share host stays. */
export const useListedEnvironmentFork = () => {
  const colleagueMachines = useAtomValue(colleagueMachineIdsAtomFork);
  return (environment: { readonly environmentId: EnvironmentId }) =>
    !colleagueMachines.has(environment.environmentId);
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

/**
 * Whether every machine of mine that lists colleagues has answered once, with a list or an error;
 * until then none is known.
 */
const colleagueListsReadyAtomFork = Atom.make((get) => {
  const lists = get(myColleagueListsAtomFork);
  return (
    get(environmentCatalog.catalogValueAtom).isReady &&
    [...get(colleagueReadersAtomFork)].every(
      ([server, reader]) =>
        reader === "no" ||
        lists.some((list) => list.server === server) ||
        (reader === "yes" && AsyncResult.isFailure(get(colleaguesAtom(server)))),
    )
  );
}).pipe(Atom.withLabel("colleague-lists:ready"));

/**
 * Drops colleague machines from automatic routing's candidates, in place: upstream builds a `const`.
 * Empties them until my colleague lists load; the draft keeps its machine meanwhile. A machine
 * this device last stored as a colleague's stays dropped until the machine of mine listing it
 * answers, so one down at startup unlocks none.
 */
export const useOwnCandidatesFork = (candidates: EnvironmentId[]) => {
  const own = useOwnEnvironmentFork();
  const colleaguesReady = useAtomValue(colleagueListsReadyAtomFork);
  const lists = useAtomValue(myColleagueListsAtomFork);
  if (!colleaguesReady) {
    candidates.splice(0);
    return;
  }
  const unanswered = new Set(
    startupColleagues
      .filter(({ server }) => server !== undefined && !lists.some((list) => list.server === server))
      .map((colleague) => colleague.environmentId),
  );
  for (let index = candidates.length - 1; index >= 0; index--) {
    const environmentId = candidates[index];
    if (environmentId !== undefined && (!own({ environmentId }) || unanswered.has(environmentId)))
      candidates.splice(index, 1);
  }
};
