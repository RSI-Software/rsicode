import { EnvironmentId, ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  ownMembersFork,
  ownProjectPinFork,
  restoreProjectGroupFork,
} from "./projectOwnCheckouts.fork";
import { buildSidebarProjectSnapshots } from "./sidebarProjectGrouping";
import type { Project } from "./types";

const mine = EnvironmentId.make("env-mine");
const colleague = EnvironmentId.make("env-colleague");
const at = "2026-01-01T00:00:00.000Z";

const checkout = (environmentId: EnvironmentId, overrides: Partial<Project> = {}): Project => ({
  id: ProjectId.make(`${environmentId}-project`),
  environmentId,
  title: "repo",
  workspaceRoot: `/${environmentId}/repo`,
  repositoryIdentity: {
    canonicalKey: "github.com/example/repo",
    locator: { source: "git-remote", remoteName: "origin", remoteUrl: "https://x/repo.git" },
  },
  defaultModelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
  createdAt: at,
  updatedAt: at,
  scripts: [],
  ...overrides,
});

const group = (projects: Project[]) =>
  buildSidebarProjectSnapshots({
    projects,
    settings: { sidebarProjectGroupingMode: "repository", sidebarProjectGroupingOverrides: {} },
    primaryEnvironmentId: mine,
    resolveEnvironmentLabel: () => null,
    colleagueEnvironmentIdsFork: new Set([colleague]),
  })[0]!;

describe("own checkouts in a project group", () => {
  it("shows pin and archive as my checkouts have them, never a colleague's", () => {
    const minePinned = group([
      checkout(mine, { pinnedAt: at }),
      checkout(colleague, { archivedAt: at }),
    ]);
    expect([minePinned.pinned, minePinned.archived]).toEqual([true, false]);

    const mineArchived = group([
      checkout(mine, { archivedAt: at }),
      checkout(colleague, { pinnedAt: at }),
    ]);
    expect([mineArchived.pinned, mineArchived.archived]).toEqual([false, true]);
    expect(mineArchived.memberProjects.map((m) => m.environmentId)).toEqual([mine, colleague]);
    expect(ownMembersFork(mineArchived.memberProjects).map((m) => m.environmentId)).toEqual([mine]);
  });

  it("reads a colleague-only group from their checkouts, but offers no Pin there", () => {
    const theirs = group([checkout(colleague, { pinnedAt: at })]);
    expect(theirs.pinned).toBe(true);
    const { canPinProjectGroup } = ownProjectPinFork(() => true);
    expect(canPinProjectGroup?.(theirs)).toBe(false);
    expect(canPinProjectGroup?.(group([checkout(mine), checkout(colleague)]))).toBe(true);
  });

  it("puts back only what a refused update changed", async () => {
    const writes: unknown[] = [];
    await restoreProjectGroupFork(
      [checkout(mine, { archivedAt: at })],
      { pinned: true },
      async (command) => void writes.push(command),
    );
    expect(writes).toEqual([
      {
        environmentId: mine,
        input: { projectId: ProjectId.make(`${mine}-project`), pinned: false },
      },
    ]);
  });
});
