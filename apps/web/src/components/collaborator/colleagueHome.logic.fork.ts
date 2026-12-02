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
 * colleagues; several leave the choice to the user. A machine keeps them when it is reachable, its
 * server serves colleagues and this client may attach them: their client pairing needs
 * `access:write`, which a colleague's grant never holds. Saving checks its own, wider access.
 */
export function pickColleagueHomeFork(input: {
  readonly chosen: EnvironmentId | null;
  readonly local: EnvironmentId | null;
  readonly keepers: ReadonlyMap<EnvironmentId, ColleagueKeeperFork>;
}): ColleagueHomeFork {
  for (const preferred of [input.chosen, input.local]) {
    const keeps = preferred === null ? undefined : input.keepers.get(preferred);
    if (keeps === "yes") return { kind: "home", environmentId: preferred! };
    if (keeps === "pending") return { kind: "loading" };
  }
  const states = [...input.keepers];
  if (states.some(([, keeps]) => keeps === "pending")) return { kind: "loading" };
  const options = states.filter(([, keeps]) => keeps === "yes").map(([id]) => id);
  if (options.length === 1) return { kind: "home", environmentId: options[0]! };
  return options.length === 0 ? { kind: "none" } : { kind: "choose", options };
}

/** The machine keeping my colleagues, or null while loading or undecided. */
export const colleagueHomeIdFork = (home: ColleagueHomeFork) =>
  home.kind === "home" ? home.environmentId : null;
