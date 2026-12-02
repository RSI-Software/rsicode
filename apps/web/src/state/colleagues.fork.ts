// Fork-only (colleague-collab): saved colleagues on a server, and the names they go by here.
import { createEnvironmentRpcSubscriptionAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { sessionDeniesScope } from "@t3tools/client-runtime/state/session";
import {
  AuthAccessWriteScope,
  type ColleagueFork,
  EnvironmentId,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import {
  type ColleagueKeeperFork,
  colleagueHomeIdFork,
  pickColleagueHomeFork,
} from "../components/collaborator/colleagueHome.logic.fork";
import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { getLocalStorageItem, setLocalStorageItem } from "../hooks/useLocalStorage";
import { appAtomRegistry } from "../rpc/atomRegistry";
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
const readChosenHome = () => {
  try {
    return getLocalStorageItem(CHOSEN_HOME_KEY, EnvironmentId) ?? null;
  } catch {
    return null;
  }
};
const chosenHomeAtom = Atom.make<EnvironmentId | null>(readChosenHome()).pipe(
  Atom.keepAlive,
  Atom.withLabel("colleague-home:chosen"),
);

/** Keeps my colleagues on `environmentId` from now on, on this device. */
export const chooseColleagueHomeFork = (environmentId: EnvironmentId) => {
  appAtomRegistry.set(chosenHomeAtom, environmentId);
  try {
    setLocalStorageItem(CHOSEN_HOME_KEY, environmentId, EnvironmentId);
  } catch {
    // Storage off: the choice holds until reload.
  }
};

type Keepers = ReadonlyMap<EnvironmentId, ColleagueKeeperFork>;
const sameEntries = <K, V>(a: ReadonlyMap<K, V>, b: ReadonlyMap<K, V>) =>
  a.size === b.size && [...a].every(([key, value]) => b.get(key) === value);

/** Whether each machine keeps colleagues this app attaches; see `pickColleagueHomeFork`. */
export const colleagueKeepersAtomFork = Atom.make((get): Keepers => {
  const configs = get(environmentServerConfigsAtom);
  const keepers = new Map<EnvironmentId, ColleagueKeeperFork>();
  for (const environmentId of get(environmentCatalog.catalogValueAtom).entries.keys()) {
    const session = get(environmentSession.sessionStateAtom(environmentId));
    const config = configs.get(environmentId);
    // Only a first connect is worth waiting for; a machine that never answers keeps nothing now.
    const phase = get(environmentPresentations.presentationAtom(environmentId))?.connection.phase;
    const reaching = phase === undefined || phase === "connecting" || phase === "connected";
    keepers.set(
      environmentId,
      !reaching ||
        (config !== undefined && !colleaguesServedFork(configs, environmentId)) ||
        sessionDeniesScope(session, AuthAccessWriteScope)
        ? "no"
        : config !== undefined && sessionHasScope(session, AuthAccessWriteScope)
          ? "yes"
          : "pending",
    );
  }
  const previous = Option.getOrNull(get.self<Keepers>());
  return previous !== null && sameEntries(keepers, previous) ? previous : keepers;
}).pipe(Atom.withLabel("colleague-keepers"));

/** The machine that saves new colleagues and holds the inbox; every keeper is attached. */
export const colleagueHomeAtomFork = Atom.make((get) =>
  pickColleagueHomeFork({
    chosen: get(chosenHomeAtom),
    local: get(localEnvironmentIdAtom),
    keepers: get(colleagueKeepersAtomFork),
  }),
).pipe(Atom.withLabel("colleague-home"));

/** The machine keeping my colleagues, or null while loading or undecided. */
export const colleagueHomeIdAtomFork = Atom.make((get) =>
  colleagueHomeIdFork(get(colleagueHomeAtomFork)),
).pipe(Atom.withLabel("colleague-home-id"));

/** The colleagues saved on my colleague machine, as a map kept stable while its entries hold. */
const homeColleaguesMap = <K, V>(entry: (colleague: ColleagueFork) => readonly [K, V] | null) =>
  Atom.make((get): ReadonlyMap<K, V> => {
    const home = get(colleagueHomeIdAtomFork);
    const colleagues =
      home === null ? [] : AsyncResult.getOrElse(get(colleaguesAtom(home)), () => []);
    const next = new Map<K, V>();
    for (const colleague of colleagues) {
      const found = entry(colleague);
      if (found !== null) next.set(...found);
    }
    const previous = Option.getOrNull(get.self<ReadonlyMap<K, V>>());
    return previous !== null && sameEntries(next, previous) ? previous : next;
  });

/**
 * The name each colleague saved on my colleague machine goes by, by their environment. It names
 * them wherever their environment shows. Kept stable while the names hold, as server configs churn.
 */
export const colleagueNamesAtomFork = homeColleaguesMap<EnvironmentId, string>(
  ({ environmentId, name }) => [environmentId, name],
);

/** The GitHub login each colleague on my colleague machine linked, by their subject. */
export const colleagueGitHubLoginsAtomFork = homeColleaguesMap<string, string>(
  ({ subject, githubLogin }) => (githubLogin === undefined ? null : [subject, githubLogin]),
);

/** The GitHub login each colleague on my colleague machine linked, by their environment. */
export const colleagueGitHubLoginByEnvironmentAtomFork = homeColleaguesMap<
  EnvironmentId,
  string
>(({ environmentId, githubLogin }) =>
  githubLogin === undefined ? null : [environmentId, githubLogin],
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
