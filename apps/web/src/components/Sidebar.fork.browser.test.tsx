import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  type ClientSettings,
  type CollaboratorMentionFork,
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { act, render } from "../../test/render";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { AppAtomRegistryProvider } from "../rpc/atomRegistry";
import { readLocalApi } from "../localApi";
import { useProjects, useQuietThreadShells, useServerConfigs } from "../state/entities";
import { readEnvironmentScope } from "../state/session";
import { makeThreadFixture } from "../test-fixtures";
import type { Project } from "../types";
import Sidebar from "./Sidebar";
import { openColleagueForkDialogFork } from "./collaborator/colleagueForkDialogState.fork";
import type { SharedWithFork } from "./collaborator/colleagueShare.fork";
import { SidebarProvider } from "./ui/sidebar";

vi.mock("../state/entities", { spy: true });
vi.mock("../localApi", { spy: true });
vi.mock("../state/session", { spy: true });
vi.mock("./collaborator/colleagueForkDialogState.fork", { spy: true });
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
      [
        "mine:thread-mine-shared",
        { colleagues: [{ name: "Alex" }, { name: "Kai" }], guests: ["Sam"] },
      ],
      ["mine:thread-mine-guest", { colleagues: [], guests: ["Sam"] }],
    ]) as ReadonlyMap<string, SharedWithFork>,
  ),
  hostNamesAtomFork: Atom.make(
    new Map([
      [EnvironmentId.make("guest"), "Sam"],
      [EnvironmentId.make("alex"), "Hana Host"],
    ]),
  ),
}));
const mention = (senderName: string, agent = false): CollaboratorMentionFork => ({
  threadId: ThreadId.make("thread-alex"),
  messageId: `message-${senderName}`,
  senderName,
  createdAt: "2026-01-01T00:00:00.000Z",
  ...(agent && {
    sender: {
      kind: "agent" as const,
      providerInstanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
    },
  }),
});
// Sam mentioned you but has left; the agent mentioned you too.
vi.mock(import("./collaborator/MentionAttention.fork"), async (original) => ({
  ...(await original()),
  useMentionsFork: () =>
    new Map([[EnvironmentId.make("alex"), [mention("Sam Patel"), mention("Codex", true)]]]),
}));
vi.mock(import("./collaborator/CollaboratorPresence.fork"), async (original) => ({
  ...(await original()),
  useThreadPresenceFork: (environmentId: EnvironmentId, threadId: ThreadId) =>
    environmentId === "alex" && threadId === "thread-alex"
      ? [
          { subject: "a", name: "Ana Away", state: "away" as const },
          { subject: "v", name: "Vic View", state: "viewing" as const },
          { subject: "host", state: "typing" as const },
          { subject: "b", name: "Bo Back", state: "away" as const },
        ]
      : environmentId === "box"
        ? [{ subject: "v", name: "Vic View", state: "viewing" as const }]
        : [],
}));
// A face shows the GitHub login it was given; the photo itself needs the network.
vi.mock(import("./collaborator/PersonAvatar.fork"), async (original) => {
  const actual = await original();
  const { PersonAvatarFork } = actual;
  return {
    ...actual,
    PersonAvatarFork: (props: Parameters<typeof PersonAvatarFork>[0]) => (
      <span data-github-login={props.githubLogin}>
        <PersonAvatarFork {...props} githubLogin={undefined} />
      </span>
    ),
  };
});
vi.mock(import("../state/colleagues.fork"), async (original) => ({
  ...(await original()),
  colleagueNamesAtomFork: Atom.make(new Map([[EnvironmentId.make("alex"), "Alex"]])),
  // Each machine of mine has its own subjects: `box` lists Vic as `v`; Alex's server's `v` is someone else.
  personGitHubLoginsAtomFork: Atom.make(new Map([["box\nv", "vic"]])),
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

function withSettings(stack: DisposableStack, settings: Partial<ClientSettings>) {
  const previous = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previous));
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, ...settings });
}

/** `working` marks one thread as working on its host. */
async function renderSidebar({ working }: { working?: string } = {}) {
  const projects = [
    ...["mine", "alex", "guest", "box"].map((id) => project(id)),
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
    {
      ...thread("mine", "My shared thread"),
      id: ThreadId.make("thread-mine-shared"),
      pinnedAt: "2026-01-01T00:00:00.000Z",
      pinOrderKey: "a0",
    },
    { ...thread("mine", "My guest-link thread"), id: ThreadId.make("thread-mine-guest") },
    thread("alex", "Alex's thread", "approve"),
    teamThread,
    {
      ...thread("alex", "Alex's hand share in a team project", "approve"),
      projectId: ProjectId.make("project-alex-team"),
      id: ThreadId.make("thread-alex-team-send"),
    },
    thread("guest", "Guest link thread", "send"),
    thread("box", "Box thread"),
    { ...thread("alex", "Alex's frozen copy", "frozen"), id: ThreadId.make("thread-alex-frozen") },
  ].map((shell) => (shell.title === working ? { ...shell, remoteWorking: true } : shell));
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

it("a card's cluster shows three faces then +N, and marks each mention on its sender", async () => {
  await using screen = await renderSidebar();
  const cluster = screen.card("Alex's thread").getByTestId("card-cluster");

  await expect.element(cluster).toBeVisible();
  expect(cluster.element().querySelectorAll("[data-state]")).toHaveLength(3);
  const viewer = (cluster: { element: () => Element }) =>
    cluster.element().querySelector('[data-state="viewing"]');
  expect(viewer(cluster)?.textContent).toBe("VV");
  // Logins name the subjects of `box`, a machine of mine: its `v` is vic, Alex's `v` is not.
  expect(viewer(cluster)?.querySelector("[data-github-login]")).toBeNull();
  const box = screen.card("Box thread").getByTestId("card-cluster");
  await expect.element(box).toBeVisible();
  expect(viewer(box)?.querySelector("[data-github-login]")?.getAttribute("data-github-login")).toBe(
    "vic",
  );
  await expect.element(cluster.getByText("+2", { exact: true })).toBeVisible();
  // One @ on Sam's face, one on the agent's slot, beside its icon.
  const badges = cluster.getByTestId("card-cluster-mention").elements();
  expect(badges.map((badge) => badge.closest("[data-state]")?.textContent ?? null)).toEqual([
    "SP",
    null,
  ]);
  // No provider here: the agent's recorded driver stands in for its icon.
  await expect.element(badges[1]!.previousElementSibling!.querySelector("svg")!).toBeVisible();
  // Focus reads who is there, everyone included; a card with no one else keeps the provider icon.
  await expect.element(screen.card("Alex's thread")).toHaveAccessibleDescription(/Bo Back is away/);
  const frozen = screen.card("Alex's frozen copy");
  await expect.element(frozen).toBeVisible();
  expect(frozen.getByTestId("card-cluster").query()).toBeNull();
});

it("shared cards carry no mark; the hover card says who has it", async () => {
  await using screen = await renderSidebar();
  const { card } = screen;

  // The removed card mark was a "Shared by/with" icon.
  for (const title of ["My shared thread", "Guest link thread"]) {
    await expect.element(card(title)).toBeVisible();
    await expect
      .element(card(title).getByRole("img", { name: /^Shared / }))
      .not.toBeInTheDocument();
  }
  await card("My team thread").hover();
  await expect.element(screen.getByText("All colleagues")).toBeVisible();
  await card("Guest link thread").hover();
  await expect.element(screen.getByText("Sam", { exact: true })).toBeVisible();
});

it("Shared lists a thread I shared out, without my drafts or my pin to pin or unpin; All lists team and shared threads, without my other threads and drafts", async () => {
  const show = vi.fn().mockResolvedValue(null);
  vi.mocked(readLocalApi).mockReturnValue({
    contextMenu: { show },
  } as unknown as ReturnType<typeof readLocalApi>);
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
  vi.mocked(useServerConfigs).mockReturnValue(
    new Map([
      [
        EnvironmentId.make("mine"),
        { environment: { capabilities: {} } } as unknown as EnvironmentServerConfig,
      ],
    ]),
  );
  stack.defer(() => vi.mocked(useServerConfigs).mockReset());
  await using screen = await renderSidebar();
  const draftRow = screen.getByTestId("sidebar-draft-row");
  const { card } = screen;
  const inboxSwitch = screen.getByRole("combobox", { name: "Switch inbox" });
  const view = async (name: string) => {
    await inboxSwitch.click();
    await screen.getByRole("option", { name, exact: true }).click();
  };

  const menuIds = async (title: string) => {
    show.mockClear();
    const row = card(title).element();
    await act(() => {
      row.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }),
      );
    });
    await vi.waitFor(() => expect(show).toHaveBeenCalled());
    return (show.mock.calls[0]![0] as readonly { readonly id: string }[]).map((item) => item.id);
  };

  await expect.element(card("My thread")).toBeVisible();
  await expect.element(draftRow).toBeInTheDocument();
  await expect.element(card("Alex's team thread")).not.toBeInTheDocument();
  expect(await menuIds("My shared thread")).toContain("unpin");
  await view("Shared");
  await expect.element(card("My shared thread")).toBeVisible();
  const sharedMenu = await menuIds("My shared thread");
  expect(sharedMenu).not.toContain("pin");
  expect(sharedMenu).not.toContain("unpin");
  await expect.element(card("My thread")).not.toBeInTheDocument();
  await expect.element(draftRow).not.toBeInTheDocument();
  await view("All");
  await expect.element(card("Alex's team thread")).toBeVisible();
  await expect.element(card("My thread")).not.toBeInTheDocument();
  await expect.element(draftRow).not.toBeInTheDocument();
});

it("with Environment hidden, the cluster keeps its line under the title", async () => {
  using stack = new DisposableStack();
  withSettings(stack, { sidebarRowLayout: { hidden: ["environment"] } });
  await using screen = await renderSidebar();
  const card = screen.card("Alex's thread");
  const cluster = card.getByTestId("card-cluster");

  await expect.element(cluster).toBeVisible();
  const titleBottom = card.getByText("Alex's thread").element().getBoundingClientRect().bottom;
  expect(cluster.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(titleBottom);
});

it("a folder row says who is there, as a card does", async () => {
  using stack = new DisposableStack();
  withSettings(stack, { boringSidebarEnabled: true });
  await using screen = await renderSidebar();
  const row = screen.getByTestId("sidebar-row-folder").filter({ hasText: "Alex's thread" }).first();

  await expect.element(row).toHaveAccessibleDescription(/Sam Patel mentioned you/);
});

it("Fork to my machine opens its dialog without operate permission on the host", async () => {
  vi.mocked(readEnvironmentScope).mockReturnValue(false);
  vi.mocked(openColleagueForkDialogFork).mockImplementation(() => {});
  vi.mocked(readLocalApi).mockReturnValue({
    contextMenu: { show: vi.fn().mockResolvedValue("fork-to-my-machine") },
    dialogs: { confirm: vi.fn() },
  } as unknown as ReturnType<typeof readLocalApi>);
  await using screen = await renderSidebar();
  const row = screen.card("Alex's thread").element();
  await act(() => {
    row.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }),
    );
  });

  await vi.waitFor(() =>
    expect(openColleagueForkDialogFork).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: "thread-alex" }),
    ),
  );
});
