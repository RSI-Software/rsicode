// Fork-only (colleague-collab): which of my machines keeps my saved colleagues. Never "the
// primary": with Local environment off there is none, yet a server on this desktop still can.
import type { EnvironmentId } from "@t3tools/contracts";

/** "pending" while a machine first connects, until its server config and this client's session answer. */
export type ColleagueKeeperFork = "yes" | "no" | "pending";

export type ColleagueHomeFork =
  | { readonly kind: "home"; readonly environmentId: EnvironmentId }
  | { readonly kind: "loading" }
  | { readonly kind: "choose"; readonly options: ReadonlyArray<EnvironmentId> }
  | { readonly kind: "none" };

/**
 * The machine chosen before, else this desktop's own server, else the only machine that can keep
 * colleagues; several leave the choice to the user. `keepers` holds the machines that can do the
 * job: reachable, serving colleagues, and granting this client its scopes. An unloaded catalog has
 * no machines yet, so it is still loading, never none.
 */
export function pickColleagueHomeFork(input: {
  readonly ready: boolean;
  readonly chosen: EnvironmentId | null;
  readonly local: EnvironmentId | null;
  readonly keepers: ReadonlyMap<EnvironmentId, ColleagueKeeperFork>;
}): ColleagueHomeFork {
  if (!input.ready) return { kind: "loading" };
  for (const preferred of [input.chosen, input.local]) {
    const keeps = preferred === null ? undefined : input.keepers.get(preferred);
    if (keeps === "yes") return { kind: "home", environmentId: preferred! };
    if (keeps === "pending") return { kind: "loading" };
  }
  const states = [...input.keepers];
  const options = states.filter(([, keeps]) => keeps === "yes").map(([id]) => id);
  // Two ready machines already mean a choice; a slow one could only add an option.
  if (options.length < 2 && states.some(([, keeps]) => keeps === "pending")) {
    return { kind: "loading" };
  }
  if (options.length === 1) return { kind: "home", environmentId: options[0]! };
  return options.length === 0 ? { kind: "none" } : { kind: "choose", options };
}

/**
 * The machine whose saved colleagues show: the save machine, else, as without the share grant,
 * the one picked among machines that only list them.
 */
export const colleagueListHomeFork = (save: ColleagueHomeFork, list: ColleagueHomeFork) =>
  save.kind === "home"
    ? save.environmentId
    : save.kind !== "loading" && list.kind === "home"
      ? list.environmentId
      : null;

/**
 * Whether Settings offers to save new colleagues on `environmentId` from now on: a fallback for an
 * away choice is offered too, so it can stay once that choice returns.
 */
export const offersColleagueHomeFork = (input: {
  readonly home: ColleagueHomeFork;
  readonly chosen: EnvironmentId | null;
  readonly environmentId: EnvironmentId;
}) =>
  input.home.kind === "choose"
    ? input.home.options.includes(input.environmentId)
    : input.home.kind === "home" &&
      (input.home.environmentId !== input.environmentId ||
        (input.chosen !== null && input.chosen !== input.environmentId));
