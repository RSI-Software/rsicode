// Fork-only (colleague-collab): saved colleagues on a server, and the names they go by here.
import { createEnvironmentRpcSubscriptionAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { type ColleagueFork, type EnvironmentId, WS_METHODS } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentSummaries } from "./presentation";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";
import { environmentServerConfigsAtom } from "./server";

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

const sameEntries = <K, V>(a: ReadonlyMap<K, V>, b: ReadonlyMap<K, V>) =>
  a.size === b.size && [...a].every(([key, value]) => b.get(key) === value);

/** The colleagues saved on this app's own server, as a map kept stable while its entries hold. */
const primaryColleaguesMap = <K, V>(entry: (colleague: ColleagueFork) => readonly [K, V] | null) =>
  Atom.make((get): ReadonlyMap<K, V> => {
    const primary = get(primaryEnvironmentIdAtom);
    const colleagues =
      primary !== null && colleaguesServedFork(get(environmentServerConfigsAtom), primary)
        ? AsyncResult.getOrElse(get(colleaguesAtom(primary)), () => [])
        : [];
    const next = new Map<K, V>();
    for (const colleague of colleagues) {
      const found = entry(colleague);
      if (found !== null) next.set(...found);
    }
    const previous = Option.getOrNull(get.self<ReadonlyMap<K, V>>());
    return previous !== null && sameEntries(next, previous) ? previous : next;
  });

/**
 * The name each colleague saved on this app's own server goes by, by their environment. It names
 * them wherever their environment shows. Kept stable while the names hold, as server configs churn.
 */
export const colleagueNamesAtomFork = primaryColleaguesMap<EnvironmentId, string>(
  ({ environmentId, name }) => [environmentId, name],
);

/** @public The GitHub login each colleague on this app's own server linked, by their subject. */
export const colleagueGitHubLoginsAtomFork = primaryColleaguesMap<string, string>(
  ({ subject, githubLogin }) => (githubLogin === undefined ? null : [subject, githubLogin]),
);

/** The GitHub login each colleague on this app's own server linked, by their environment. */
export const colleagueGitHubLoginByEnvironmentAtomFork = primaryColleaguesMap<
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
