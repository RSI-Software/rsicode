// Fork-only (colleague-collab): a collaborator's grant reads no host files, but the host's server
// opens the files linked to a thread they read (`CollaboratorArtifacts.fork.ts`). The file panel
// reads those alone, as it reads a host file: no explorer and no edits.
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { resolvePathLinkTarget } from "@t3tools/shared/fileLinks";
import { type ReactNode, use } from "react";

import { useQuietThreadShell } from "~/state/entities";
import { ArtifactReadForkContext } from "~/state/artifactRead.fork";
import { useFilesystemReadAccess } from "~/state/filesystem";

/** Lets the panel below read `relativePath` when the session cannot but the thread links it. */
export function ThreadArtifactReadFork(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly cwd: string;
  readonly relativePath: string | null;
  readonly children: ReactNode;
}) {
  const access = useFilesystemReadAccess(props.environmentId);
  const refused = !access.canReadFiles && !access.isPending && access.error === null;
  const target =
    refused && props.relativePath !== null
      ? resolvePathLinkTarget(props.relativePath, props.cwd)
      : null;
  const thread = useQuietThreadShell(target === null ? null : props.threadRef);
  const linked = thread?.artifacts?.some((link) => link.path === target) === true;
  return <ArtifactReadForkContext value={linked}>{props.children}</ArtifactReadForkContext>;
}

/** Whether the panel shows only a linked artifact. */
export const useThreadArtifactOnlyFork = () => use(ArtifactReadForkContext);

/** Without a file read, only an exact grant opens: an HTML page's grant serves its folder too. */
export const useThreadArtifactExactAssetFork = (environmentId: EnvironmentId) => {
  const { canReadFiles } = useFilesystemReadAccess(environmentId);
  return use(ArtifactReadForkContext) || !canReadFiles;
};
