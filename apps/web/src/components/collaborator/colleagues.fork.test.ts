import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { toastManager } from "../ui/toast";
import { useSaveColleagueFork } from "./colleagues.fork";

vi.mock("gt-react", async () => {
  const testing = await import("gt-react/testing");
  return { ...testing, useGT: () => testing.t };
});
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../ui/toast", () => ({
  stackedThreadToast: (toast: unknown) => toast,
  toastManager: { add: vi.fn(() => "toast"), close: vi.fn() },
}));
vi.mock("./ColleagueMachineDialog.fork", () => ({
  ColleagueMachineDialogHostFork: () => null,
  requestColleagueMachineFork: async () => undefined,
}));
vi.mock("~/state/colleagues.fork", async (original) => {
  const Atom = await import("effect/reactivity/Atom");
  return {
    ...(await original<typeof import("~/state/colleagues.fork")>()),
    colleagueHomeAtomFork: Atom.make({ kind: "choose", options: ["mine", "work"] }),
  };
});

it("canceling the machine picker keeps the paired invite for a retry", async () => {
  // Before: canceling returned silently; the link was already spent, so the save needed a new one.
  await useSaveColleagueFork()(EnvironmentId.make("sharer"), "invite", "Jordan");
  const toast = vi.mocked(toastManager.add).mock.calls[0]?.[0];
  expect(toast).toMatchObject({ type: "error", actionProps: { onClick: expect.any(Function) } });
});
