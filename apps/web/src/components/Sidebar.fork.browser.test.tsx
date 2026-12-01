import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { AppAtomRegistryProvider } from "../rpc/atomRegistry";
import { useProjects, useQuietThreadShells } from "../state/entities";
import { makeThreadFixture } from "../test-fixtures";
import type { Project } from "../types";
import Sidebar from "./Sidebar";
import type { SharedWithFork } from "./collaborator/colleagueShare.fork";
import { SidebarProvider } from "./ui/sidebar";

vi.mock("../state/entities", { spy: true });
vi.mock("../hooks/useHandleNewThread", { spy: true });
vi.mock("../hooks/useThreadRouteTarget", { spy: true });
vi.mock("./sidebar/SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));
vi.mock(import("../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: () => EnvironmentId.make("mine"),
}));
vi.mock(import("./collaborator/colleagueShare.fork"), async (original) => ({
  ...(await original()),
  sharedWithAtomFork: Atom.make(
    new Map([
      ["mine:thread-mine-shared", { colleagues: ["Alex", "Kai"], guests: ["Sam"] }],
      ["mine:thread-mine-guest", { colleagues: [], guests: ["Sam"] }],
    ]) as ReadonlyMap<string, SharedWithFork>,
  ),
  hostNamesAtomFork: Atom.make(new Map([[EnvironmentId.make("guest"), "Sam"]])),
}));
vi.mock(import("../state/colleagues.fork"), async (original) => ({
  ...(await original()),
  colleagueNamesAtomFork: Atom.make(new Map([[EnvironmentId.make("alex"), "Alex"]])),
  colleaguesServedFork: () => true,
  colleaguesAtom: () =>
    Atom.make(
      AsyncResult.success([
        {
          subject: "colleague:alex",
          name: "Alex",
          environmentId: EnvironmentId.make("alex"),
          url: "http://alex.invalid",
          savedAt: "2026-01-01T00:00:00.000Z",
          threadIds: [],
        },
      ]),
    ),
}));

function project(environmentId: string, teamFork?: true): Project {
  return {
    ...(teamFork && { teamFork }),
    id: ProjectId.make(`project-${environmentId}${teamFork ? "-team" : ""}`),
    environmentId: EnvironmentId.make(environmentId),
    title: `project-${environmentId}`,
    workspaceRoot: `/projects/${environmentId}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
}

async function renderSidebar() {
  const projects = [
    ...["mine", "alex", "guest"].map((id) => project(id)),
    project("alex", true),
    project("mine", true),
  ];
  const thread = (
    environmentId: string,
    title: string,
    collaboratorFork?: "send" | "approve" | "frozen",
  ) =>
    makeThreadFixture({
      environmentId: EnvironmentId.make(environmentId),
      projectId: ProjectId.make(`project-${environmentId}`),
      id: ThreadId.make(`thread-${environmentId}`),
      title,
      ...(collaboratorFork && { collaboratorFork }),
    });
  // A team thread and a hand share both take requests; the host marks the team-only one.
  const teamThread = {
    ...thread("alex", "Alex's team thread", "approve"),
    projectId: ProjectId.make("project-alex-team"),
    id: ThreadId.make("thread-alex-team"),
    collaboratorViaTeamFork: true,
  };
  const threads = [
    thread("mine", "My thread"),
    {
      ...thread("mine", "My team thread"),
      projectId: ProjectId.make("project-mine-team"),
      id: ThreadId.make("thread-mine-team"),
    },
    { ...thread("mine", "My shared thread"), id: ThreadId.make("thread-mine-shared") },
    { ...thread("mine", "My guest-link thread"), id: ThreadId.make("thread-mine-guest") },
    thread("alex", "Alex's thread", "approve"),
    teamThread,
    {
      ...thread("alex", "Alex's hand share in a team project", "approve"),
      projectId: ProjectId.make("project-alex-team"),
      id: ThreadId.make("thread-alex-team-send"),
    },
    thread("guest", "Guest link thread", "send"),
    { ...thread("alex", "Alex's frozen copy", "frozen"), id: ThreadId.make("thread-alex-frozen") },
  ];
  const routeThreadRef = { environmentId: threads[0]!.environmentId, threadId: threads[0]!.id };
  vi.mocked(useProjects).mockReturnValue(projects);
  vi.mocked(useQuietThreadShells).mockReturnValue(threads);
  vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
  vi.mocked(useHandleNewThread).mockReturnValue({
    activeDraftThread: null,
    activeThread: null,
    defaultProjectRef: { environmentId: projects[0]!.environmentId, projectId: projects[0]!.id },
    defaultProjectFallbackReady: true,
    handleNewThread: vi.fn().mockResolvedValue(null),
    routeDraftId: null,
    routeThreadRef,
  });
  const screen = await render(
    <AppAtomRegistryProvider>
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>
    </AppAtomRegistryProvider>,
    { router: "/mine/thread-mine" },
  );
  const card = (title: string) =>
    screen.getByTestId("sidebar-row-card").filter({ hasText: title }).first();
  return Object.assign(screen, { card });
}

it("marks shared threads both ways, and leaves frozen copies and my unshared or team-only cards alone", async () => {
  await using screen = await renderSidebar();
  const { card } = screen;

  await expect.element(card("Alex's thread")).toHaveAccessibleDescription("Shared by Alex");
  await expect.element(card("Guest link thread")).toHaveAccessibleDescription("Shared by Sam");
  await expect
    .element(card("Alex's hand share in a team project"))
    .toHaveAccessibleDescription("Shared by Alex");
  await expect
    .element(card("My shared thread"))
    .toHaveAccessibleDescription("Shared with Alex, Kai, Sam (guest)");
  await expect
    .element(card("My guest-link thread"))
    .toHaveAccessibleDescription("Shared with Sam (guest)");
  await expect.element(card("My thread")).not.toHaveAttribute("aria-describedby");
  await expect.element(card("Alex's frozen copy")).not.toHaveAttribute("aria-describedby");
  await expect.element(card("My team thread")).not.toHaveAttribute("aria-describedby");
  await card("My team thread").hover();
  await expect.element(screen.getByText("All colleagues")).toBeVisible();
  await card("Guest link thread").hover();
  await expect.element(screen.getByText("Sam", { exact: true })).toBeVisible();
});

it("Shared lists a thread I shared out, without my drafts; All lists everything", async () => {
  const drafts = useComposerDraftStore.getState();
  using stack = new DisposableStack();
  stack.defer(() => useComposerDraftStore.setState(drafts, true));
  const draftId = DraftId.make("private-draft");
  drafts.setProjectDraftThreadId(
    scopeProjectRef(EnvironmentId.make("mine"), ProjectId.make("project-mine")),
    draftId,
    { threadId: ThreadId.make("private-draft-thread"), createdAt: "2026-01-02T00:00:00.000Z" },
  );
  drafts.setPrompt(draftId, "Private draft");
  await using screen = await renderSidebar();
  const draftRow = screen.getByTestId("sidebar-draft-row");
  const { card } = screen;
  const inboxSwitch = screen.getByRole("combobox", { name: "Switch inbox" });
  const view = async (name: string) => {
    await inboxSwitch.click();
    await screen.getByRole("option", { name, exact: true }).click();
  };

  await expect.element(card("My thread")).toBeVisible();
  await expect.element(draftRow).toBeInTheDocument();
  await expect.element(card("Alex's team thread")).not.toBeInTheDocument();
  await view("Shared");
  await expect.element(card("My shared thread")).toBeVisible();
  await expect.element(card("My thread")).not.toBeInTheDocument();
  await expect.element(draftRow).not.toBeInTheDocument();
  await view("All");
  await expect.element(card("Alex's team thread")).toHaveAccessibleDescription("Team project");
  await expect.element(card("My thread")).toBeVisible();
});
