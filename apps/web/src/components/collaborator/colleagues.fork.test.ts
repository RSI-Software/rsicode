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
});

// Before: each failure gave no Retry after pairing had spent the link, so the save needed a new one.
it.each([
  ["canceling the machine picker", { kind: "choose", options: [EnvironmentId.make("mine")] }],
  ["an offline save machine", { kind: "none" }],
] as const)("%s keeps the paired invite for a retry", async (_, state) => {
  appAtomRegistry.set(home, state);
  await useSaveColleagueFork()(EnvironmentId.make("sharer"), "invite", "Jordan");
  const toast = vi.mocked(toastManager.add).mock.calls[0]?.[0];
  expect(toast).toMatchObject({ type: "error", actionProps: { onClick: expect.any(Function) } });
});
