// Grouped projects show the bare repository name: `vone`, not `RSI-Software/vone`.
// Upstream labels a group with the server's `owner/repo` display name; the fork
// strips the owner before upstream's label rules run, so renames still win.
import type { RepositoryIdentity } from "@t3tools/contracts";

import type { deriveProjectGroupLabel } from "./projectGrouping.ts";

type ProjectGroupLabelInput = Parameters<typeof deriveProjectGroupLabel>[0];

const bareName = (path: string): string => path.split("/").findLast(Boolean) ?? path;

function withBareDisplayName<Identity extends RepositoryIdentity | null | undefined>(
  identity: Identity,
): Identity {
  if (!identity) return identity;
  const { origin, displayName, name } = identity;
  return {
    ...identity,
    ...(name !== undefined && displayName?.endsWith(`/${name}`) ? { displayName: name } : {}),
    ...(origin === undefined
      ? {}
      : {
          origin: { ...origin, displayName: bareName(origin.displayName ?? origin.canonicalKey) },
        }),
  };
}

export function withBareRepositoryNamesFork(input: ProjectGroupLabelInput): ProjectGroupLabelInput {
  return {
    ...input,
    representative: {
      ...input.representative,
      repositoryIdentity: withBareDisplayName(input.representative.repositoryIdentity),
    },
    members: input.members.map((member) => ({
      ...member,
      repositoryIdentity: withBareDisplayName(member.repositoryIdentity),
    })),
  };
}
