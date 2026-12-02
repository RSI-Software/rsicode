// Fork-only (colleague-collab): a project group can hold a colleague's checkout. Its server refuses
// my project changes, so Pin, Archive and Team show, gate and write only the checkouts that are mine.
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";

import type { ProjectGroupUpdate } from "./hooks/useProjectGroupUpdate";

type Organized = {
  readonly pinnedAt?: string | null | undefined;
  readonly archivedAt?: string | null | undefined;
  readonly teamFork?: boolean | undefined;
};

const isColleague = (member: object) => "colleagueFork" in member && member.colleagueFork === true;

/** My checkouts of a group; all of them when none is mine, so a colleague's group still reads. */
export const ownMembersFork = <TMember extends object>(members: ReadonlyArray<TMember>) => {
  const own = members.filter((member) => !isColleague(member));
  return own.length > 0 ? own : [...members];
};

/** Marks a grouped checkout that sits on a colleague's environment. */
export const colleagueMemberFork = (
  colleagues: ReadonlySet<EnvironmentId> | undefined,
  environmentId: EnvironmentId,
) => colleagues?.has(environmentId) === true;

const organization = (members: ReadonlyArray<Organized>) => ({
  pinned: members.some((member) => member.pinnedAt != null),
  archived: members.every((member) => member.archivedAt != null),
  teamFork: members.some((member) => member.teamFork === true),
});

// Overrides spread after upstream's own keys are typed optional, so TS accepts the override.
type Override<T> = { readonly [K in keyof T]?: T[K] };

/** Pinned and archived as my checkouts have them; a colleague's choice is theirs. */
export const ownGroupStateFork = (
  members: ReadonlyArray<Organized>,
): Override<{ pinned: boolean; archived: boolean }> => {
  const { pinned, archived } = organization(ownMembersFork(members));
  return { pinned, archived };
};

/** Pin's gate, judged on my checkouts only; a colleague-only group offers none, as theirs refuses. */
export const ownProjectPinFork = <
  TGroup extends { readonly memberProjects: ReadonlyArray<object> },
>(
  canPinProjectGroup: (group: TGroup) => boolean,
): Override<{ canPinProjectGroup: (group: TGroup) => boolean }> => ({
  canPinProjectGroup: (group: TGroup) =>
    group.memberProjects.some((member) => !isColleague(member)) &&
    canPinProjectGroup({ ...group, memberProjects: ownMembersFork(group.memberProjects) }),
});

/** Settings' whole-project rows (Pin, Team, Archive) gate and write my checkouts only. */
export const ownSettingsMembersFork = <TMember extends object>(
  members: ReadonlyArray<TMember>,
): Override<{ allMembers: ReadonlyArray<TMember> }> => ({ allMembers: ownMembersFork(members) });

/** Puts back what `input` changed on checkouts written before a later one refused it. */
export const restoreProjectGroupFork = async <
  TMember extends { readonly environmentId: EnvironmentId; readonly id: ProjectId },
>(
  written: ReadonlyArray<TMember>,
  input: ProjectGroupUpdate | ((member: TMember) => ProjectGroupUpdate),
  updateProject: (command: {
    readonly environmentId: EnvironmentId;
    readonly input: ProjectGroupUpdate & { readonly projectId: ProjectId };
  }) => Promise<unknown>,
) => {
  for (const member of written) {
    const changed = typeof input === "function" ? input(member) : input;
    const prior = organization([member as Organized]);
    const undo: ProjectGroupUpdate = {
      ...(changed.pinned === undefined ? {} : { pinned: prior.pinned }),
      ...(changed.archived === undefined ? {} : { archived: prior.archived }),
      ...(changed.teamFork === undefined ? {} : { teamFork: prior.teamFork }),
    };
    if (Object.keys(undo).length > 0)
      await updateProject({
        environmentId: member.environmentId,
        input: { projectId: member.id, ...undo },
      });
  }
};
