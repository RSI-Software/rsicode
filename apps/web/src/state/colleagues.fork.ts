// Fork-only (colleague-collab): saved colleagues on a server, and the names they go by here.
import { createEnvironmentRpcSubscriptionAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId, WS_METHODS } from "@t3tools/contracts";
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

type Names = ReadonlyMap<EnvironmentId, string>;
const sameNames = (a: Names, b: Names) =>
  a.size === b.size && [...a].every(([environmentId, name]) => b.get(environmentId) === name);

/**
 * The name each colleague saved on this app's own server goes by, by their environment. It names
 * them wherever their environment shows. Kept stable while the names hold, as server configs churn.
 */
export const colleagueNamesAtomFork = Atom.make((get): Names => {
  const primary = get(primaryEnvironmentIdAtom);
  const colleagues =
    primary !== null && colleaguesServedFork(get(environmentServerConfigsAtom), primary)
      ? AsyncResult.getOrElse(get(colleaguesAtom(primary)), () => [])
      : [];
  const names: Names = new Map(colleagues.map(({ environmentId, name }) => [environmentId, name]));
  const previous = Option.getOrNull(get.self<Names>());
  return previous !== null && sameNames(names, previous) ? previous : names;
});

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
