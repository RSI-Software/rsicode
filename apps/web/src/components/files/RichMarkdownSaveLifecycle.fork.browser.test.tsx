import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { StrictMode } from "react";
import { expect, it, vi } from "vite-plus/test";

import { fakeTimers, render } from "../../../test/render";

const state = vi.hoisted(() => {
  const state = {
    writeFile: vi.fn(),
    draft: null as string | null,
    onChange: null as ((contents: string) => void) | null,
    ChangeSource: (props: { onChange: (contents: string) => void }) => {
      state.onChange = props.onChange;
      return null;
    },
  };
  return state;
});
const { writeFile } = state;
vi.mock("~/state/projects", () => ({ projectEnvironment: { writeFile: {} } }));
vi.mock("~/state/filesystem", () => ({ useFilesystemReadAccess: () => ({ canReadFiles: false }) }));
vi.mock("~/state/session", () => ({
  readEnvironmentScope: () => true,
  sessionHasScope: () => true,
  usePreparedConnection: () => ({ _tag: "None" }),
  environmentSession: {
    sessionStateAtom: () => Atom.make(AsyncResult.success({ authenticated: true })),
  },
}));
vi.mock("@t3tools/client-runtime/state/runtime", async (original) => ({
  ...(await original()),
  runAtomCommand: (...args: unknown[]) => writeFile(args[2]),
}));
vi.mock("./projectFilesQueryState", () => ({
  clearProjectFileQueryData: vi.fn(),
  confirmProjectFileQueryData: () => true,
  getProjectFileQueryAtom: vi.fn(),
  optimisticFileAtom: () => ({}),
  getOptimisticProjectFileQueryData: () => null,
  getUnsavedProjectFile: () =>
    state.draft === null
      ? null
      : { saved: false, data: { contents: state.draft }, replaces: [], changedOnDisk: false },
  isAnyFileChangedOnDisk: () => false,
  updateUnsavedProjectFile: vi.fn(),
  setProjectFileQueryData: (_environmentId: string, _cwd: string, _path: string, draft: string) => {
    state.draft = draft;
  },
}));
vi.mock("./MarkdownRichEditor", () => ({ MarkdownRichEditor: state.ChangeSource }));

import { RichMarkdownPreviewBoundary } from "./RichMarkdownPreviewBoundary";

it("autosaves while Rich stays mounted after StrictMode effect replay", async () => {
  writeFile.mockResolvedValue(AsyncResult.success(undefined));
  const environmentId = EnvironmentId.make("rich-save-regression");
  await using _screen = await render(
    <StrictMode>
      <RichMarkdownPreviewBoundary
        enabled
        environmentId={environmentId}
        cwd="/workspace"
        relativePath="README.md"
        contents="# Initial\n"
        theme="dark"
        wordWrap
        onOpenFile={vi.fn()}
        onPendingChange={vi.fn()}
      >
        {null}
      </RichMarkdownPreviewBoundary>
    </StrictMode>,
    { router: false },
  );
  // The boundary lazy-loads the editor; wait for it to mount before driving it.
  await vi.waitFor(() => expect(state.onChange).not.toBeNull());
  using _timers = fakeTimers();
  state.onChange!("# Edited\n");
  await vi.advanceTimersByTimeAsync(499);
  expect(writeFile).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(writeFile).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: {
      cwd: "/workspace",
      relativePath: "README.md",
      contents: "# Edited\n",
      ifRevisions: [],
    },
  });
});
