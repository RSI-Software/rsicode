import { EnvironmentId } from "@t3tools/contracts";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { appAtomRegistry } from "~/rpc/atomRegistry";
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
const { home } = await vi.hoisted(async () => {
  const Atom = await import("effect/reactivity/Atom");
  type Home = import("./colleagueHome.logic.fork").ColleagueHomeFork;
  return { home: Atom.make<Home>({ kind: "loading" }) };
});
vi.mock("~/state/colleagues.fork", async (original) => ({
  ...(await original<typeof import("~/state/colleagues.fork")>()),
  colleagueHomeAtomFork: home,
}));

beforeEach(() => {
  vi.mocked(toastManager.add).mockClear();
  appAtomRegistry.set(home, { kind: "choose", options: [EnvironmentId.make("mine")] });
});

it("canceling the machine picker keeps the paired invite for a retry", async () => {
  // Before: canceling returned silently; the link was already spent, so the save needed a new one.
  await useSaveColleagueFork()(EnvironmentId.make("sharer"), "invite", "Jordan");
  const toast = vi.mocked(toastManager.add).mock.calls[0]?.[0];
  expect(toast).toMatchObject({ type: "error", actionProps: { onClick: expect.any(Function) } });
});

it("an offline save machine keeps the paired invite for a retry", async () => {
  // Before: no machine of mine connected gave a toast with no Retry; the link was already spent.
  appAtomRegistry.set(home, { kind: "none" });
  await useSaveColleagueFork()(EnvironmentId.make("sharer"), "invite", "Jordan");
  const toast = vi.mocked(toastManager.add).mock.calls[0]?.[0];
  expect(toast).toMatchObject({ type: "error", actionProps: { onClick: expect.any(Function) } });
});
