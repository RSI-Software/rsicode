// Fork-only (colleague-collab): what Settings → colleagues can say about the list it reads.
import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import type { AuthClientSession } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import type { ColleagueKeeperFork } from "./colleagueHome.logic.fork";

/**
 * "unreachable" once the list's machine drops or fails: any rows are its last answer, so they claim
 * no live link. "loading" through a first connect and until the list answers, so neither an empty
 * list nor an unreachable machine shows early.
 */
export type ColleagueListStatusFork = "unreachable" | "loading" | "failed" | "ready";

export function colleagueListStatusFork(input: {
  readonly phase: EnvironmentConnectionPhase | undefined;
  readonly loaded: boolean;
  readonly failed: boolean;
}): ColleagueListStatusFork {
  if (input.phase === undefined || input.phase === "connecting") return "loading";
  if (input.phase !== "connected") return "unreachable";
  if (input.loaded) return "ready";
  return input.failed ? "failed" : "loading";
}

/** Settings hides colleagues only on a definite no: read denied, or a config without them. */
export const colleagueSectionHiddenFork = (input: {
  readonly readDenied: boolean;
  readonly configKnown: boolean;
  readonly served: boolean;
}) => input.readDenied || (input.configKnown && !input.served);

/** Why this app does not attach the colleagues a machine lists, or null when it does. */
export const colleaguesNotAttachedFork = (input: {
  readonly keeps: ColleagueKeeperFork | undefined;
  readonly writeDenied: boolean;
}) =>
  input.keeps === "yes"
    ? null
    : input.keeps === "pending"
      ? "checking"
      : input.writeDenied
        ? "write-denied"
        : "unreachable";

/**
 * Active while any app of theirs is attached to this machine; else when one last left, or null if
 * none ever attached. Their server stamps a colleague session's last connect when it closes.
 */
export const colleagueActivityFork = (
  sessions: ReadonlyArray<Pick<AuthClientSession, "subject" | "connected" | "lastConnectedAt">>,
  subjects: ReadonlySet<string>,
): "active" | { readonly lastActiveAt: string } | null => {
  const theirs = sessions.filter((session) => subjects.has(session.subject));
  if (theirs.some((session) => session.connected)) return "active";
  const last = theirs
    .flatMap((session) =>
      session.lastConnectedAt === null ? [] : [DateTime.formatIso(session.lastConnectedAt)],
    )
    .toSorted()
    .at(-1);
  return last === undefined ? null : { lastActiveAt: last };
};
