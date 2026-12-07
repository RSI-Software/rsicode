import { AuthAccessReadScope, EnvironmentId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { environmentCatalog } from "~/connection/catalog";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { colleaguesAtom, useOwnCandidatesFork } from "~/state/colleagues.fork";
import { environmentPresentations } from "~/state/presentation";
import { environmentSession } from "~/state/session";
import { toastManager } from "../ui/toast";
import { useSaveColleagueFork } from "./colleagues.fork";

const hookRegistry = vi.hoisted(() => ({ current: null as AtomRegistry.AtomRegistry | null }));
vi.hoisted(() => {
  // Bob's machine, as this device stored it last session; read once as the window starts.
  const storage = Object.create({
    getItem(this: Record<string, string>, key: string) {
      return Object.hasOwn(this, key) ? this[key] : null;
    },
  });
  storage["t3code:colleagues-fork:mine"] = JSON.stringify([
    { environmentId: "bob", name: "Bob", server: "mine" },
  ]);
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", {
    localStorage: storage,
    addEventListener() {},
    removeEventListener() {},
  });
});
vi.mock("@effect/atom-react", async (original) => ({
  ...(await original<typeof import("@effect/atom-react")>()),
  useAtomValue: (atom: Atom.Atom<unknown>) => (hookRegistry.current ?? appAtomRegistry).get(atom),
}));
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

const MINE = EnvironmentId.make("mine");
const ALICE = EnvironmentId.make("alice");
const session = Atom.make(
  AsyncResult.success({ authenticated: true, permissions: [AuthAccessReadScope] }),
);
const BOB = EnvironmentId.make("bob");
const ownCandidates = (
  colleagues: AsyncResult.AsyncResult<unknown, never>,
  phase = "connected",
  candidates = [MINE, ALICE],
) => {
  const presentation = Atom.make({
    connection: { phase },
    serverConfig: { environment: { capabilities: { colleaguesFork: true } } },
  });
  using _session = vi
    .spyOn(environmentSession, "sessionStateAtom")
    .mockReturnValue(session as never);
  using _presentation = vi
    .spyOn(environmentPresentations, "presentationAtom")
    .mockReturnValue(presentation as never);
  hookRegistry.current = AtomRegistry.make({
    initialValues: [
      [
        environmentCatalog.catalogValueAtom,
        { isReady: true, entries: new Map([[MINE, { target: { label: "Mine" } }]]) },
      ],
      [colleaguesAtom(MINE), colleagues],
    ] as never,
  });
  useOwnCandidatesFork(candidates);
  hookRegistry.current.dispose();
  hookRegistry.current = null;
  return candidates;
};

// Before: an unloaded colleague list read as "no colleagues", so a draft could route to Alice's machine.
// A list that errors has answered, so it never holds routing shut.
it("automatic routing takes no machine until my colleague lists load", () => {
  expect(ownCandidates(AsyncResult.initial())).toEqual([]);
  expect(
    ownCandidates(AsyncResult.success([{ subject: "alice", name: "Alice", environmentId: ALICE }])),
  ).toEqual([MINE]);
  expect(ownCandidates(AsyncResult.failure(Cause.die("down")))).toEqual([MINE, ALICE]);
});

// Before: a machine of mine failing its first connect read as "no colleagues", unlocking Bob's.
it("a colleague machine stored last session stays out of routing while my list machine is down", () => {
  expect(ownCandidates(AsyncResult.initial(), "reconnecting", [MINE, BOB])).toEqual([MINE]);
  expect(ownCandidates(AsyncResult.success([]), "connected", [MINE, BOB])).toEqual([MINE, BOB]);
});
