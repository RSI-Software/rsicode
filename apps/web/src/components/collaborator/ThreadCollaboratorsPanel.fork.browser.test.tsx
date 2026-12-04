import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { unshareThreadCommand } from "./colleagueShare.fork";
import { ThreadCollaboratorsPanelFork } from "./ThreadCollaboratorsPanel.fork";

const state = vi.hoisted(() => ({ calls: [] as Array<{ command: unknown; call: unknown }> }));

vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: (() => true) as never,
}));
vi.mock(import("./collaboratorShareDialogState.fork"), async (original) => ({
  ...(await original()),
  collaboratorsServedFork: () => true,
}));
vi.mock(import("~/state/colleagues.fork"), async (original) => ({
  ...(await original()),
  colleaguesServedFork: () => false,
}));
vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({ data: undefined })) as never,
  useEnvironmentQuerySelector: (() => ({
    sharedWith: [{ subject: "sam", name: "Sam", access: "send" }],
  })) as never,
}));
vi.mock(import("./PersonAvatar.fork"), async (original) => ({
  ...(await original()),
  PersonAvatarFork: (() => null) as never,
  usePersonGitHubLoginFork: () => () => undefined,
}));
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) => async (call: unknown) => {
    state.calls.push({ command, call });
    return { _tag: "Success", value: undefined };
  }) as never,
}));

it("the Collaborators panel names each person's access and stops sharing in one click", async () => {
  // Before: a bare switch per person, and Stop sharing only in the Share dialog.
  const threadId = ThreadId.make("thread-1");
  await using _screen = await render(
    <ThreadCollaboratorsPanelFork
      show
      collaborator={false}
      environmentId={EnvironmentId.make("env-1")}
      threadId={threadId}
    />,
  );
  await expect
    .element(page.getByRole("combobox", { name: "Sam's access" }))
    .toHaveTextContent("Can send");
  await page.getByRole("button", { name: "Stop sharing with Sam" }).click();
  expect(state.calls).toEqual([
    {
      command: unshareThreadCommand,
      call: expect.objectContaining({ input: { threadId, subject: "sam" } }),
    },
  ]);
});
