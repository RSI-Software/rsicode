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
  it("Unpin no longer sticks: a colleague's pin is not my group's pin", () => {
    const theirsPinned = group([checkout(mine), checkout(colleague, { pinnedAt: at })]);
    expect(theirsPinned.pinned).toBe(false);
    expect(theirsPinned.memberProjects).toHaveLength(2);
    expect(ownMembersFork(theirsPinned.memberProjects).map((m) => m.environmentId)).toEqual([mine]);
  });

  it("shows pin and archive as my checkouts have them", () => {
    const minePinned = group([checkout(mine, { pinnedAt: at }), checkout(colleague)]);
    expect(minePinned.pinned).toBe(true);

    const mineArchived = group([checkout(mine, { archivedAt: at }), checkout(colleague)]);
    expect(mineArchived.archived).toBe(true);
    expect(group([checkout(mine), checkout(colleague, { archivedAt: at })]).archived).toBe(false);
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
      group([checkout(mine, { archivedAt: at })]).memberProjects,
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
