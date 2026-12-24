import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { useProjectGroupUpdate } from "./hooks/useProjectGroupUpdate";
import { ownGroupStateFork, ownMembersFork, ownProjectPinFork } from "./projectOwnCheckouts.fork";
import { buildSidebarProjectSnapshots } from "./sidebarProjectGrouping";
import type { Project } from "./types";

const writer = vi.hoisted(() => ({
  refuse: new Set<string>(),
  writes: [] as Array<{ environmentId: string; input: object }>,
}));

vi.mock("./state/use-orchestration-command", () => ({
  useOrchestrationCommand:
    () => async (command: { environmentId: string; input: { projectId: string } }) => {
      writer.writes.push(command);
      return writer.refuse.has(command.input.projectId)
        ? AsyncResult.failure(Cause.fail(new Error("refused")))
        : AsyncResult.success(undefined);
    },
}));
vi.mock("./state/entities", () => ({
  useProjectOrganizationEnvironmentIds: () => new Set([mine, laptop, colleague]),
}));
vi.mock("./state/environments", () => ({
  readEnvironment: () => ({ connection: { phase: "connected" }, serverConfig: {} }),
}));
vi.mock("./state/session", () => ({ readEnvironmentScope: () => true }));
vi.mock("./state/projects", () => ({ projectEnvironment: { update: {} } }));
vi.mock("./components/ui/toast", () => ({
  toastManager: { add: () => {} },
  stackedThreadToast: (toast: object) => toast,
}));

const mine = EnvironmentId.make("env-mine");
const laptop = EnvironmentId.make("env-laptop");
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

const write = async (projects: Project[], input: object, refuse: EnvironmentId[] = []) => {
  writer.writes = [];
  writer.refuse = new Set(refuse.map((environmentId) => `${environmentId}-project`));
  let update!: ReturnType<typeof useProjectGroupUpdate>;
  renderToStaticMarkup(
    createElement(() => {
      update = useProjectGroupUpdate();
      return null;
    }),
  );
  await update.updateProjectGroup(group(projects).memberProjects, input, "");
  return writer.writes.map(({ environmentId, input }) => [environmentId, input]);
};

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
    expect(mineArchived.memberProjects.map((m) => m.environmentId)).toContain(colleague);
    expect(ownMembersFork(mineArchived.memberProjects).map((m) => m.environmentId)).toEqual([mine]);
    expect(ownGroupStateFork(group([checkout(mine, { pinnedAt: at })]).memberProjects)).toEqual({});
  });

  it("reads a colleague-only group from their checkouts, but offers no Pin there", () => {
    const theirs = group([checkout(colleague, { pinnedAt: at })]);
    expect(theirs.pinned).toBe(true);
    const { canPinProjectGroup } = ownProjectPinFork(() => true);
    expect(canPinProjectGroup?.(theirs)).toBe(false);
    expect(canPinProjectGroup?.(group([checkout(mine), checkout(colleague)]))).toBe(true);
  });

  it("pins my checkouts only, but renames every checkout", async () => {
    const projects = [checkout(mine), checkout(colleague)];
    expect((await write(projects, { pinned: true })).map(([id]) => id)).toEqual([mine]);
    expect((await write(projects, { title: "new" })).map(([id]) => id)).toEqual([mine, colleague]);
  });

  it("puts back what a refused write changed on the checkouts before it", async () => {
    const projects = [checkout(mine, { archivedAt: at }), checkout(laptop)];
    expect(await write(projects, { pinned: true }, [laptop])).toEqual([
      [mine, { projectId: `${mine}-project`, pinned: true }],
      [laptop, { projectId: `${laptop}-project`, pinned: true }],
      [mine, { projectId: `${mine}-project`, pinned: false }],
    ]);
  });
});
