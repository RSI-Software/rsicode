// Fork-only (colleague-collab): saved colleagues on a server, and the names they go by here.
import { isHostCredentialRefusal } from "@t3tools/client-runtime/connection";
import { createEnvironmentRpcSubscriptionAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { sessionDeniesScope } from "@t3tools/client-runtime/state/session";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  type AuthSessionState,
  COLLABORATOR_SHARE_SCOPES,
  EnvironmentId,
  isCollaboratorGrantFork,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import {
  type ColleagueKeeperFork,
  pickColleagueHomeFork,
} from "../components/collaborator/colleagueHome.logic.fork";
import { provideColleaguePeopleFork } from "../components/collaborator/colleagueInboxState.fork";
import {
  type ColleagueListFork,
  type ColleaguePersonFork,
  colleagueLoginKeyFork,
  colleaguePeopleFork,
  keptColleagueListsFork,
} from "../components/collaborator/colleaguePeople.logic.fork";
import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import {
  getLocalStorageItem,
  setLocalStorageItem,
  subscribeLocalStorageKey,
} from "../hooks/useLocalStorage";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations, environmentSummaries } from "./presentation";
import { localEnvironmentIdAtom } from "./primaryEnvironment";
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
const readChosenHome = () => {
  try {
    return getLocalStorageItem(CHOSEN_HOME_KEY, EnvironmentId) ?? null;
  } catch {
    return null;
  }
};
// Follows writes from this window's handler and other windows' `storage` events alike.
const chosenHomeAtom = Atom.make((get) => {
  if (typeof window !== "undefined") {
    get.addFinalizer(
      subscribeLocalStorageKey(CHOSEN_HOME_KEY, () => get.setSelf(readChosenHome())),
    );
  }
  return readChosenHome();
}).pipe(Atom.keepAlive, Atom.withLabel("colleague-home:chosen"));

/** Keeps my colleagues on `environmentId` from now on, on this device. */
export const chooseColleagueHomeFork = (environmentId: EnvironmentId) => {
  try {
    setLocalStorageItem(CHOSEN_HOME_KEY, environmentId, EnvironmentId);
  } catch {
    // Storage off: nothing is kept, so the next save asks again.
  }
  appAtomRegistry.refresh(chosenHomeAtom);
};

// Listing colleagues needs `access:read`; attaching them needs `access:write`.
const KEEPER_SCOPES = [AuthAccessReadScope, AuthAccessWriteScope];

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

/** Whether each machine keeps colleagues this app attaches; see `pickColleagueHomeFork`. */
export const colleagueKeepersAtomFork = Atom.make((get): Keepers => {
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
        KEEPER_SCOPES.some((scope) => sessionDeniesScope(session, scope))
        ? "no"
        : config !== undefined && KEEPER_SCOPES.every((scope) => sessionHasScope(session, scope))
          ? "yes"
          : "pending",
    );
  }
  const previous = Option.getOrNull(get.self<Keepers>());
  return previous !== null && sameMap(keepers, previous) ? previous : keepers;
}).pipe(Atom.withLabel("colleague-keepers"));

/** Keepers where this client may also save colleagues: "yes" only with the share grant. */
export const colleagueSaversAtomFork = Atom.make((get) => {
  const savers = new Map<EnvironmentId, ColleagueKeeperFork>();
  for (const [environmentId, keeps] of get(colleagueKeepersAtomFork)) {
    const session = get(environmentSession.sessionStateAtom(environmentId));
    savers.set(environmentId, keeps === "yes" && !canSaveColleaguesFork(session) ? "no" : keeps);
  }
  const previous = Option.getOrNull(get.self<Keepers>());
  return previous !== null && sameMap(savers, previous) ? previous : savers;
}).pipe(Atom.withLabel("colleague-savers"));

/** The machine that saves new colleagues and holds the inbox; every keeper is attached. */
export const colleagueHomeAtomFork = Atom.make((get) =>
  pickColleagueHomeFork({
    chosen: get(chosenHomeAtom),
    local: get(localEnvironmentIdAtom),
    keepers: get(colleagueSaversAtomFork),
  }),
).pipe(Atom.withLabel("colleague-home"));

/** The machine keeping my colleagues, or null while loading or undecided. */
export const colleagueHomeIdAtomFork = Atom.make((get) => {
  const home = get(colleagueHomeAtomFork);
  return home.kind === "home" ? home.environmentId : null;
}).pipe(Atom.withLabel("colleague-home-id"));

/**
 * The colleague list of each machine of mine that keeps colleagues. One that stops answering keeps
 * its last list, so an outage neither hides nor unlocks a colleague's machines.
 */
export const myColleagueListsAtomFork = Atom.make((get): ReadonlyArray<ColleagueListFork> => {
  const previous = Option.getOrNull(get.self<ReadonlyArray<ColleagueListFork>>());
  const lists = keptColleagueListsFork(
    previous ?? [],
    [...get(colleagueKeepersAtomFork)].map(([server, keeps]) => {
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

/** Each colleague machine mapped to an entry, as a map kept stable while its entries hold. */
const peopleMap = <K, V>(
  entries: (person: ColleaguePersonFork) => ReadonlyArray<readonly [K, V]>,
) =>
  Atom.make((get): ReadonlyMap<K, V> => {
    const next = new Map(get(colleaguePeopleAtomFork).flatMap(entries));
    const previous = Option.getOrNull(get.self<ReadonlyMap<K, V>>());
    return previous !== null && sameMap(next, previous) ? previous : next;
  });

/**
 * The name each colleague goes by, by each of their machines. It names them wherever their
 * environment shows. Kept stable while the names hold, as server configs churn.
 */
export const colleagueNamesAtomFork = peopleMap<EnvironmentId, string>((person) =>
  person.machines.map((machine) => [machine.environmentId, person.name]),
);

/** The GitHub login each colleague linked, by `colleagueLoginKeyFork`: each server has its own subjects. */
export const colleagueGitHubLoginsAtomFork = peopleMap<string, string>(
  ({ githubLogin, machines }) =>
    githubLogin === undefined
      ? []
      : machines.flatMap((machine) =>
          machine.listings.map(
            ({ server, subject }) => [colleagueLoginKeyFork(server, subject), githubLogin] as const,
          ),
        ),
);

/** The GitHub login each colleague linked, by each of their machines. */
export const colleagueGitHubLoginByEnvironmentAtomFork = peopleMap<EnvironmentId, string>(
  ({ githubLogin, machines }) =>
    githubLogin === undefined
      ? []
      : machines.map((machine) => [machine.environmentId, githubLogin]),
);

/** The catalog's environment identities, each colleague's labelled with their name. */
export const namedIdentitiesAtomFork = Atom.make((get) => {
  const identities = get(environmentSummaries.identitiesAtom);
  const names = get(colleagueNamesAtomFork);
  return names.size === 0
    ? identities
    : identities.map((identity) => ({
        ...identity,
        label: names.get(identity.environmentId) ?? identity.label,
      }));
});

/**
 * The environments that belong to a colleague: each one saved here, and each this app reaches with
 * a collaborator grant (a share link). Saved ones count while offline too. Stable while they hold.
 */
export const colleagueEnvironmentIdsAtomFork = Atom.make((get): ReadonlySet<EnvironmentId> => {
  const ids = new Set(get(colleagueNamesAtomFork).keys());
  for (const { environmentId } of get(environmentSummaries.identitiesAtom)) {
    const session = get(environmentSession.sessionStateValueAtom(environmentId));
    if (session !== null && isCollaboratorGrantFork(session.permissions)) ids.add(environmentId);
  }
  const previous = Option.getOrNull(get.self<ReadonlySet<EnvironmentId>>());
  return previous !== null && sameSet(ids, previous) ? previous : ids;
});
