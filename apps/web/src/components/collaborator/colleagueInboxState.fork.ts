// Fork-only (colleague-collab): which inbox the sidebar shows. My inbox holds my threads and those
// shared with me; Shared only hand-shared threads, either way; All every thread I read; a colleague's,
// every thread of theirs I read. While I browse a colleague's, my session there drops operate, so every surface
// gating on it turns read-only until I switch back.
import { useAtomValue } from "@effect/atom-react";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  type AuthEnvironmentScope,
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import type { ColleaguePersonFork } from "./colleaguePeople.logic.fork";

/** Mine, hand-shared, everything, or a machine of the colleague whose inbox the sidebar shows. */
export type InboxViewFork = "mine" | "shared" | "all" | EnvironmentId;

export const colleagueInboxAtom = Atom.make<InboxViewFork>("mine").pipe(
  Atom.keepAlive,
  Atom.withLabel("colleague-inbox-fork"),
);

const NO_MACHINES: ReadonlySet<EnvironmentId> = new Set();

// `state/colleagues.fork` provides it as it loads: importing it here would cycle through `state/session`.
let colleaguePeople: Atom.Atom<ReadonlyArray<ColleaguePersonFork>> = Atom.make([]);
export const provideColleaguePeopleFork = (atom: typeof colleaguePeople) => {
  colleaguePeople = atom;
};

/** Every machine of the colleague whose inbox the sidebar shows; none in my own views. */
export const browsedMachinesAtomFork = Atom.make((get): ReadonlySet<EnvironmentId> => {
  const view = get(colleagueInboxAtom);
  const person = get(colleaguePeople).find((candidate) =>
    candidate.machines.some((machine) => machine.environmentId === view),
  );
  // A machine no list names yet, such as one whose lists are offline, still stays read-only.
  const next =
    person !== undefined
      ? new Set(person.machines.map((machine) => machine.environmentId))
      : view === "mine" || view === "shared" || view === "all"
        ? NO_MACHINES
        : new Set([view]);
  const previous = Option.getOrNull(get.self<ReadonlySet<EnvironmentId>>());
  return previous !== null &&
    previous.size === next.size &&
    [...next].every((id) => previous.has(id))
    ? previous
    : next;
}).pipe(Atom.withLabel("colleague-inbox-machines-fork"));

export interface InboxThreadFork {
  readonly collaboratorFork?: string | undefined;
  readonly collaboratorViaTeamFork?: boolean | undefined;
}

/** Shared by hand: with me by a colleague, or by me with one (`sharedOut`), never only via a team project or once frozen. */
const handSharedFork = <T extends InboxThreadFork>(thread: T, sharedOut: (thread: T) => boolean) =>
  sharedOut(thread) ||
  (thread.collaboratorFork !== undefined &&
    thread.collaboratorFork !== "frozen" &&
    thread.collaboratorViaTeamFork !== true);

const notTeamOnlyFork = (thread: InboxThreadFork) => thread.collaboratorViaTeamFork !== true;

/** Which threads `view` lists: My inbox leaves out team-only reads; Shared keeps hand shares only; undefined lists all. */
export const inboxListsThreadFork = <T extends InboxThreadFork>(
  view: InboxViewFork,
  sharedOut: (thread: T) => boolean,
): ((thread: T) => boolean) | undefined => {
  if (view === "shared") return (thread) => handSharedFork(thread, sharedOut);
  return view === "mine" ? notTeamOnlyFork : undefined;
};

interface InboxProjectFork {
  readonly environmentId: EnvironmentId;
  readonly id: ProjectId;
  readonly teamFork?: boolean | undefined;
}

/** The sidebar's project scope narrowed to a browsed colleague's machines; my views filter threads, not projects. */
export const inboxProjectKeysFork = (
  browsed: ReadonlySet<EnvironmentId>,
  scopedProjectKeys: ReadonlySet<string> | null,
  projects: readonly InboxProjectFork[],
): ReadonlySet<string> | null => {
  if (browsed.size === 0) return scopedProjectKeys;
  return new Set(
    projects.flatMap((project) => {
      const key = scopedProjectKey(scopeProjectRef(project.environmentId, project.id));
      return browsed.has(project.environmentId) && (scopedProjectKeys?.has(key) ?? true)
        ? [key]
        : [];
    }),
  );
};

/** Shared and All are offered while I have a saved colleague, a thread shared out (guest links too), or a team project. */
export const sharedInboxAvailableFork = (
  colleagueCount: number,
  sharedOutCount: number,
  projects: readonly Pick<InboxProjectFork, "teamFork">[],
) =>
  colleagueCount > 0 || sharedOutCount > 0 || projects.some((project) => project.teamFork === true);

const NO_EMPTY_FOLDERS = { keepEmptyFolders: () => false };

/**
 * Overrides boring mode's `keepEmptyFolders` outside My inbox and All: Shared keeps none; a
 * colleague's keeps one only when its project scope holds one of the folder's projects.
 */
export const inboxEmptyFoldersFork = (
  view: InboxViewFork,
  scopedProjectKeys: ReadonlySet<string> | null,
  keepsChosen: boolean,
) =>
  view === "mine" || view === "all"
    ? {}
    : view === "shared"
      ? NO_EMPTY_FOLDERS
      : {
          keepEmptyFolders: (group: {
            readonly pinned: boolean;
            readonly archived: boolean;
            readonly memberProjectRefs: readonly { environmentId: string; projectId: string }[];
          }) =>
            (keepsChosen || (group.pinned && !group.archived)) &&
            group.memberProjectRefs.some(
              (ref) => scopedProjectKeys?.has(`${ref.environmentId}:${ref.projectId}`) ?? true,
            ),
        };

const vetoes = (
  browsed: ReadonlySet<EnvironmentId>,
  environmentId: EnvironmentId | null,
  scope: AuthEnvironmentScope,
) =>
  environmentId !== null && browsed.has(environmentId) && scope === AuthOrchestrationOperateScope;

/** True when browsing the inbox of `environmentId`'s owner withholds `scope` from my session there. */
export const useColleagueInboxVetoFork = (
  environmentId: EnvironmentId | null,
  scope: AuthEnvironmentScope,
) => useAtomValue(browsedMachinesAtomFork, (browsed) => vetoes(browsed, environmentId, scope));

let liftedFork: EnvironmentId | null = null;

/** Lets the very next operate check on `environmentId` past the veto, as one upload step needs. */
export const liftColleagueInboxVetoOnceFork = (environmentId: EnvironmentId) => {
  liftedFork = environmentId;
};

export const readColleagueInboxVetoFork = (
  environmentId: EnvironmentId,
  scope: AuthEnvironmentScope,
) => {
  if (liftedFork === environmentId && scope === AuthOrchestrationOperateScope) {
    liftedFork = null;
    return false;
  }
  return vetoes(appAtomRegistry.get(browsedMachinesAtomFork), environmentId, scope);
};

/**
 * A forgotten machine's inbox moves to `survivor`, another machine of theirs, or closes with none,
 * so a later save of the same server starts in mine.
 */
export const closeColleagueInboxFork = (
  environmentId: EnvironmentId,
  survivor?: EnvironmentId | undefined,
) => {
  if (appAtomRegistry.get(colleagueInboxAtom) === environmentId) {
    appAtomRegistry.set(colleagueInboxAtom, survivor ?? "mine");
  }
};
