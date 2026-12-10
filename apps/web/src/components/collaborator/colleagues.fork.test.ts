import {
  AuthAccessReadScope,
  ColleagueNotInvitedErrorFork,
  ColleagueRemovedErrorFork,
  EnvironmentId,
} from "@t3tools/contracts";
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
import { removedEverywhereFork, useSaveColleagueFork } from "./colleagues.fork";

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
const { saver, myLists } = await vi.hoisted(async () => {
  const Atom = await import("effect/reactivity/Atom");
  return {
    saver: Atom.make<EnvironmentId | null | undefined>(undefined),
    myLists: Atom.make<ReadonlyArray<unknown>>([]),
  };
});
vi.mock("~/state/colleagues.fork", async (original) => ({
  ...(await original<typeof import("~/state/colleagues.fork")>()),
  colleagueSaverAtomFork: saver,
  myColleagueListsAtomFork: myLists,
}));

beforeEach(() => {
  vi.mocked(toastManager.add).mockClear();
});

// Before: a failure gave no Retry after pairing had spent the link, so the save needed a new one.
it("no environment of mine that can save keeps the paired invite for a retry", async () => {
  appAtomRegistry.set(saver, null);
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

// Before: any not-invited refusal, such as a spent grant, removed the colleague on my holder, and
// a refusal of an old save removed one made while its copy ran.
it("only a removal refusal of every save held now removes the colleague", () => {
  const bob = (savedAt: string) => ({ subject: "colleague:bob", environmentId: BOB, savedAt });
  const hold = (savedAt: string) =>
    appAtomRegistry.set(myLists, [{ server: ALICE, colleagues: [bob(savedAt)] }]);
  const copy = (savedAt: string) =>
    ({ to: MINE, from: ALICE, colleague: bob(savedAt), subject: undefined }) as never;
  const refused = new Map<string, Set<string>>();
  const removed = new ColleagueRemovedErrorFork({ environmentId: BOB });
  hold("2026-01-01");
  expect(
    removedEverywhereFork(refused, copy("2026-01-01"), new ColleagueNotInvitedErrorFork()),
  ).toBeUndefined();
  // Bob saved again while the copy of the old save waited on its refusal.
  hold("2026-02-01");
  expect(removedEverywhereFork(refused, copy("2026-01-01"), removed)).toBeUndefined();
  expect(removedEverywhereFork(refused, copy("2026-02-01"), removed)).toEqual([
    { environmentId: BOB, savedAt: "2026-02-01" },
  ]);
});
