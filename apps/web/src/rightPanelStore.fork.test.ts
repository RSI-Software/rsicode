import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { forkSupersedes } from "../../../scripts/lib/fork-supersedes.ts";
import { useClosedViewStore } from "./closedViewStore";
import {
  migratePersistedRightPanelState,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "./rightPanelStore";

const refA = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-A"));
beforeEach(() => {
  useClosedViewStore.setState({ entries: [] });
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
});
describe("rightPanelStore", () => {
  // The fork stored v15 for its widened Agents surface; upstream's v14 drops
  // agents. zustand migrates on any version mismatch, so a v15 store migrates down.
  it("drops a saved v15 Agents surface under upstream's version", () => {
    expect(
      migratePersistedRightPanelState({
        byThreadKey: {
          "env-1:thread-A": {
            isOpen: true,
            activeSurfaceId: "agents",
            surfaces: [
              { id: "diff", kind: "diff" },
              { id: "agents", kind: "agents", selectedAgentId: "a-1", rosterFocusAgentId: null },
            ],
          },
        },
      }).byThreadKey,
    ).toEqual({
      "env-1:thread-A": {
        isOpen: true,
        activeSurfaceId: "diff",
        surfaces: [{ id: "diff", kind: "diff" }],
      },
    });
  });
  // The fork keeps the standalone explorer beside open files while upstream
  // replaces it (commit `cb6fe69b6d`).
  forkSupersedes({
    upstream:
      "apps/web/src/rightPanelStore.test.ts > replaces the standalone explorer with peer file surfaces",
    reason:
      "the fork keeps the standalone explorer beside peer file surfaces while upstream replaces it",
    commit: "cb6fe69b6d",
  });
  it("keeps the standalone explorer beside peer file surfaces", () => {
    useRightPanelStore.getState().open(refA, "files");
    useRightPanelStore.getState().openFile(refA, "src/index.ts");
    useRightPanelStore.getState().openFile(refA, "src/index.ts");
    useRightPanelStore.getState().openFile(refA, "README.md");
    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: true,
      activeSurfaceId: "file:README.md",
      surfaces: [
        { id: "files", kind: "files" },
        {
          id: "file:src/index.ts",
          kind: "file",
          relativePath: "src/index.ts",
          revealLine: null,
          revealRequestId: expect.any(Number),
        },
        {
          id: "file:README.md",
          kind: "file",
          relativePath: "README.md",
          revealLine: null,
          revealRequestId: expect.any(Number),
        },
      ],
    });
  });
  forkSupersedes({
    upstream:
      "apps/web/src/rightPanelStore.test.ts > reuses a file preview while preserving files opened permanently",
    reason: "reusing a preview preserves the standalone explorer as well as permanent files",
    commit: "42740e766f",
  });
  it("reuses previews beside the standalone explorer and keeps it after files close", () => {
    const store = useRightPanelStore.getState();
    const state = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    const tabs = () => state().surfaces.map((surface) => surface.id);
    store.open(refA, "files");
    store.openFile(refA, "src/index.ts", undefined, "preview");
    store.openFile(refA, "README.md", undefined, "preview");
    expect(tabs()).toEqual(["files", "file:README.md"]);
    store.activateSurface(refA, "files");
    expect(state().activeSurfaceId).toBe("files");

    store.openFile(refA, "README.md");
    store.openFile(refA, "src/app.ts", undefined, "preview");
    store.openFile(refA, "README.md", undefined, "preview");
    store.openFile(refA, "package.json", undefined, "preview");
    expect(tabs()).toEqual(["files", "file:README.md", "file:package.json"]);
    expect(state().activeSurfaceId).toBe("file:package.json");
    store.keepFile(refA, "package.json");
    expect(
      state().surfaces.find((surface) => surface.id === "file:package.json"),
    ).not.toHaveProperty("tabMode");
    store.openFile(refA, "src/other.ts", undefined, "preview");
    expect(tabs()).toEqual(["files", "file:README.md", "file:package.json", "file:src/other.ts"]);
    expect(useClosedViewStore.getState().entries).toEqual([]);

    store.closeSurface(refA, "file:src/other.ts");
    store.closeSurface(refA, "file:package.json");
    store.closeSurface(refA, "file:README.md");
    expect(state()).toEqual({
      isOpen: true,
      activeSurfaceId: "files",
      surfaces: [{ id: "files", kind: "files" }],
    });
  });
});
