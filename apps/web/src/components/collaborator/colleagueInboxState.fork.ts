// Fork-only (colleague-collab): which inbox the sidebar shows. My inbox holds my threads and those
// shared with me; Team every team project thread, mine included; a colleague's, every thread of
// theirs I read. While I browse a colleague's, my session there drops operate, so every surface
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

/** Mine, every team thread, or the environment of the colleague whose inbox the sidebar shows. */
export type InboxViewFork = "mine" | "team" | EnvironmentId;

export const colleagueInboxAtom = Atom.make<InboxViewFork>("mine").pipe(
  Atom.keepAlive,
  Atom.withLabel("colleague-inbox-fork"),
);

/** `threads` as My inbox lists them, leaving out threads I read only through a team project. */
export const inboxThreadsFork = <T extends { readonly collaboratorViaTeamFork?: boolean }>(
  view: InboxViewFork,
  threads: readonly T[],
): readonly T[] => {
  if (view !== "mine" || !threads.some((thread) => thread.collaboratorViaTeamFork)) return threads;
  return threads.filter((thread) => thread.collaboratorViaTeamFork !== true);
};

interface InboxProjectFork {
  readonly environmentId: EnvironmentId;
  readonly id: ProjectId;
  readonly teamFork?: boolean | undefined;
}

/** The sidebar's project scope narrowed to `view`: team projects, or the colleague's projects. */
export const inboxProjectKeysFork = (
  view: InboxViewFork,
  scopedProjectKeys: ReadonlySet<string> | null,
  projects: readonly InboxProjectFork[],
): ReadonlySet<string> | null => {
  if (view === "mine") return scopedProjectKeys;
  return new Set(
    projects.flatMap((project) => {
      const key = scopedProjectKey(scopeProjectRef(project.environmentId, project.id));
      const inView = view === "team" ? project.teamFork === true : project.environmentId === view;
      return inView && (scopedProjectKeys?.has(key) ?? true) ? [key] : [];
    }),
  );
};

/** Team is offered while I have a saved colleague or a team project, so removing the last colleague keeps it. */
export const teamInboxAvailableFork = (
  colleagueCount: number,
  projects: readonly Pick<InboxProjectFork, "teamFork">[],
) => colleagueCount > 0 || projects.some((project) => project.teamFork === true);

/**
 * Overrides boring mode's `keepEmptyFolders` outside My inbox: an empty folder stays only when the
 * view's project scope holds one of its projects, so Team and a colleague's skip my pinned folders.
 */
export const inboxEmptyFoldersFork = (
  view: InboxViewFork,
  scopedProjectKeys: ReadonlySet<string> | null,
  keepsChosen: boolean,
) =>
  view === "mine"
    ? {}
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
