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
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "~/rpc/atomRegistry";

/** Mine, hand-shared, everything, or the environment of the colleague whose inbox the sidebar shows. */
export type InboxViewFork = "mine" | "shared" | "all" | EnvironmentId;

export const colleagueInboxAtom = Atom.make<InboxViewFork>("mine").pipe(
  Atom.keepAlive,
  Atom.withLabel("colleague-inbox-fork"),
);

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

/** The sidebar's project scope narrowed to a colleague's projects; other views filter threads, not projects. */
export const inboxProjectKeysFork = (
  view: InboxViewFork,
  scopedProjectKeys: ReadonlySet<string> | null,
  projects: readonly InboxProjectFork[],
): ReadonlySet<string> | null => {
  if (view === "mine" || view === "shared" || view === "all") return scopedProjectKeys;
  return new Set(
    projects.flatMap((project) => {
      const key = scopedProjectKey(scopeProjectRef(project.environmentId, project.id));
      return project.environmentId === view && (scopedProjectKeys?.has(key) ?? true) ? [key] : [];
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
  view: InboxViewFork,
  environmentId: EnvironmentId | null,
  scope: AuthEnvironmentScope,
) => view === environmentId && scope === AuthOrchestrationOperateScope;

/** True when browsing `environmentId`'s inbox withholds `scope` from my session there. */
export const useColleagueInboxVetoFork = (
  environmentId: EnvironmentId | null,
  scope: AuthEnvironmentScope,
) => useAtomValue(colleagueInboxAtom, (view) => vetoes(view, environmentId, scope));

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
  return vetoes(appAtomRegistry.get(colleagueInboxAtom), environmentId, scope);
};

/** A forgotten colleague's inbox closes, so a later save of the same server starts in mine. */
export const closeColleagueInboxFork = (environmentId: EnvironmentId) => {
  if (appAtomRegistry.get(colleagueInboxAtom) === environmentId) {
    appAtomRegistry.set(colleagueInboxAtom, "mine");
  }
};
