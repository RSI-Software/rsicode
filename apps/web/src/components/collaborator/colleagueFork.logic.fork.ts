// Fork-only (colleague-collab): the projects "Fork to my machine" offers for a colleague's thread.
import {
  AuthOrchestrationOperateScope,
  type AuthSessionState,
  type SessionGrantInput,
  sessionGrantsScope,
} from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { isCollaboratorSessionFork } from "@t3tools/contracts/collaborator.fork";
import { repositoryGroupingKeyOf, type RepositoryIdentity } from "@t3tools/contracts/environment";

/**
 * Projects a colleague's thread can fork into: on any machine of mine that allows the fork's
 * `orchestration:operate`, whichever one saves colleagues. A share link's session marks theirs.
 */
export const forkDestinationsFork = <
  P extends {
    readonly environmentId: EnvironmentId;
    readonly archivedAt?: string | null | undefined;
  },
>(
  projects: ReadonlyArray<P>,
  sessions: ReadonlyMap<
    EnvironmentId,
    (SessionGrantInput & Pick<AuthSessionState, "collaboratorFork">) | null
  >,
) =>
  projects.filter((project) => {
    const session = sessions.get(project.environmentId) ?? null;
    return (
      project.archivedAt == null &&
      session !== null &&
      !isCollaboratorSessionFork(session) &&
      sessionGrantsScope(session, AuthOrchestrationOperateScope)
    );
  });

/** The project here whose repository matches the colleague's project's, if exactly one does. */
export const matchingProjectFork = (
  source: { readonly repositoryIdentity?: RepositoryIdentity | null | undefined } | undefined,
  projects: ReadonlyArray<{
    readonly id: ProjectId;
    readonly repositoryIdentity?: RepositoryIdentity | null | undefined;
  }>,
): ProjectId | null => {
  const identity = source?.repositoryIdentity;
  if (identity == null) return null;
  const key = repositoryGroupingKeyOf(identity);
  const matches = projects.filter(
    (project) =>
      project.repositoryIdentity != null &&
      repositoryGroupingKeyOf(project.repositoryIdentity) === key,
  );
  return matches.length === 1 ? matches[0]!.id : null;
};
