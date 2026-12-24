// Fork-only (upstream-fixes): the batch delete asks once about orphaned worktrees, and a prompt
// that fails to open cancels the delete.
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { useThreadActions } from "../hooks/useThreadActions";
import { readLocalApi } from "../localApi";
import { useProjects, useQuietThreadShells } from "../state/entities";
import { readEnvironmentScope } from "../state/session";
import { makeThreadFixture } from "../test-fixtures";
import { useThreadSelectionStore } from "../threadSelectionStore";
import type { Project } from "../types";
import Sidebar from "./Sidebar";
import { SidebarProvider } from "./ui/sidebar";

vi.mock("../state/entities", { spy: true });
vi.mock("../hooks/useHandleNewThread", { spy: true });
vi.mock("../hooks/useThreadActions", { spy: true });
vi.mock("../localApi", { spy: true });
vi.mock("../state/session", { spy: true });
vi.mock("./sidebar/SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));

const environmentId = EnvironmentId.make("local");
const projectId = ProjectId.make("active");
const project: Project = {
  id: projectId,
  environmentId,
  title: "active",
  workspaceRoot: "/projects/active",
  repositoryIdentity: null,
  defaultModelSelection: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  scripts: [],
};

const thread = (index: number) =>
  makeThreadFixture({
    environmentId,
    id: ThreadId.make(`thread-${index}`),
    projectId,
    title: `Thread ${index}`,
  });

describe("sidebar batch delete", () => {
  it("deletes nothing when the worktree prompt fails to open", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, confirmThreadDelete: false });
    const threads = [thread(0), thread(1)];
    vi.mocked(useProjects).mockReturnValue([project]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId, projectId },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });
    const actual = await vi.importActual<typeof import("../hooks/useThreadActions")>(
      "../hooks/useThreadActions",
    );
    const deleteThread = vi.fn();
    vi.mocked(useThreadActions).mockImplementation(() => ({
      ...actual.useThreadActions(),
      deleteThread,
      collectOrphanedWorktreePathsForThreads: () => new Set(["/worktrees/feature"]),
    }));
    vi.mocked(readEnvironmentScope).mockReturnValue(true);
    const confirm = vi.fn().mockRejectedValue(new Error("dialog unavailable"));
    vi.mocked(readLocalApi).mockReturnValue({
      contextMenu: { show: vi.fn().mockResolvedValue("delete") },
      dialogs: { confirm },
    } as unknown as ReturnType<typeof readLocalApi>);
    const keys = threads.map((shell) => scopedThreadKey(scopeThreadRef(environmentId, shell.id)));
    useThreadSelectionStore.setState({ selectedThreadKeys: new Set(keys) });
    stack.defer(() => useThreadSelectionStore.setState({ selectedThreadKeys: new Set() }));

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const row = screen.getByText("Thread 0").first().element();
    await act(() => {
      row.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }),
      );
    });

    const show = vi.mocked(readLocalApi).mock.results[0]?.value?.contextMenu.show;
    await vi.waitFor(() => expect(show).toHaveBeenCalled());
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(deleteThread).not.toHaveBeenCalled();
  });
});
