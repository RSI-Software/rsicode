import { EnvironmentId, ProjectId, SourceControlProviderKind } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { forkSupersedes } from "../../../../scripts/lib/fork-supersedes.ts";
import type { EnvironmentProject } from "./models.ts";
import { buildProjectGroups } from "./projectGrouping.ts";

const repositoryIdentity = {
  canonicalKey: "github.com/t3tools/t3code",
  locator: {
    source: "git-remote" as const,
    remoteName: "upstream",
    remoteUrl: "https://github.com/t3tools/t3code.git",
  },
  provider: SourceControlProviderKind.make("github"),
  owner: "t3tools",
  name: "t3code",
  displayName: "t3tools/t3code",
};

function makeProject(
  id: string,
  workspaceRoot: string,
  overrides: Partial<EnvironmentProject> = {},
): EnvironmentProject {
  return {
    environmentId: EnvironmentId.make("environment"),
    id: ProjectId.make(id),
    title: id,
    workspaceRoot,
    repositoryIdentity,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
    ...overrides,
  };
}

const groupsOf = (projects: ReadonlyArray<EnvironmentProject>) =>
  buildProjectGroups({
    projects,
    settings: { sidebarProjectGroupingMode: "repository", sidebarProjectGroupingOverrides: {} },
  });

describe("buildProjectGroups (fork)", () => {
  it("labels a grouped repository by its bare name, not owner/repo", () => {
    const groups = groupsOf([
      makeProject("t3code", "/work/t3code"),
      makeProject("t3code-review", "/work/t3code-review"),
    ]);
    expect(groups.map((group) => group.label)).toEqual(["t3code"]);
  });

  forkSupersedes({
    upstream:
      "packages/client-runtime/src/state/projectGrouping.test.ts > keeps a fork apart from its upstream checkout and labels it by its own remote",
    reason: "the fork labels a grouped repository by its bare name, without the owner",
    commit: "76fa2cf5307",
  });
  it("keeps a fork apart from its upstream checkout and labels it by its own repository name", () => {
    const fork = makeProject("fork", "/work/t3code-fork", {
      repositoryIdentity: {
        ...repositoryIdentity,
        origin: {
          canonicalKey: "github.com/julius/t3code-fork",
          displayName: "julius/t3code-fork",
        },
      },
    });
    const forkWorktree = makeProject("fork-2", "/work/t3code-fork-2", {
      repositoryIdentity: fork.repositoryIdentity,
    });
    const projects = [makeProject("t3code", "/work/t3code"), fork, forkWorktree];

    const groups = groupsOf(projects);
    expect(groups.map((group) => group.key)).toEqual([
      "github.com/t3tools/t3code",
      "github.com/julius/t3code-fork",
    ]);
    expect(groups[1]?.members.map((member) => member.project.id)).toEqual(["fork", "fork-2"]);
    expect(groups[1]?.label).toBe("t3code-fork");
  });
});
