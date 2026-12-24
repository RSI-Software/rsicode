import {
  ColleagueNotInvitedErrorFork,
  ColleagueRemovedErrorFork,
} from "@t3tools/contracts/collaborator.fork";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { environmentCatalog } from "~/connection/catalog";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { colleagueNamesAtomFork, environmentKindFork, useMineFork } from "~/state/colleagues.fork";
import { useEnvironments } from "~/state/environments";
import { environmentPresentations } from "~/state/presentation";
import { useWithColleaguesFork } from "~/state/withColleagues.fork";
import { toastManager } from "../ui/toast";
import { removedEverywhereFork, useSaveColleagueFork } from "./colleagues.fork";

const hookRegistry = vi.hoisted(() => ({ current: null as AtomRegistry.AtomRegistry | null }));
vi.hoisted(() => {
  // An upgraded device: Bob's machine is in its last stored colleague list, with no kind kept yet.
  const storage = Object.create({
    getItem(this: Record<string, string>, key: string) {
      return Object.hasOwn(this, key) ? this[key] : null;
    },
    setItem(this: Record<string, string>, key: string, value: string) {
      this[key] = value;
    },
  });
  storage["t3code:colleagues-fork:mine"] = JSON.stringify([{ environmentId: "bob", name: "Bob" }]);
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", {
    localStorage: storage,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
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
const BOB = EnvironmentId.make("bob");

// Before: whether a machine was a colleague's came from colleague lists, so an unloaded list made
// Bob's attached machine count as mine. Its kind is kept on the device and needs no list. Alice's
// machine, removed from this device but still peer-linked, was mine too. Settings also listed Bob's
// machine as one of my environments, because every list held everyone's unless it filtered them.
it("an attached or loaded colleague machine is never mine, before any colleague list loads", () => {
  const presentation = (label: string) => ({ entry: { target: { label } } });
  using _presentation = vi
    .spyOn(environmentPresentations, "presentationAtom")
    .mockReturnValue(Atom.make(null) as never);
  hookRegistry.current = AtomRegistry.make({
    initialValues: [
      [
        environmentCatalog.catalogValueAtom,
        {
          isReady: true,
          entries: new Map([
            [MINE, { target: { label: "Mine" } }],
            [BOB, { target: { label: "Bob" } }],
          ]),
        },
      ],
      [colleagueNamesAtomFork, new Map([[ALICE, "Alice"]])],
      [
        environmentPresentations.presentationsAtom,
        new Map([
          [MINE, presentation("Mine")],
          [BOB, presentation("Bob")],
        ]),
      ],
    ] as never,
  });
  const mine = useMineFork();
  const listed = useEnvironments();
  const withColleagues = useWithColleaguesFork(listed);
  hookRegistry.current.dispose();
  hookRegistry.current = null;
  expect([MINE, BOB, ALICE].filter((environmentId) => mine({ environmentId }))).toEqual([MINE]);
  expect(listed.environments.map(({ environmentId }) => environmentId)).toEqual([MINE]);
  expect(withColleagues.environments.map(({ environmentId }) => environmentId)).toEqual([
    MINE,
    BOB,
  ]);
});

// Before: a stored share host stayed not mine after a full-access re-pair, and hid a colleague's
// loaded name on a client that cannot write the name back. A signed-out session made it mine.
it("a stored share host is mine on a full-access session, and a loaded name wins over it", () => {
  const full = { authenticated: true, permissions: ["access:write"] } as never;
  const shared = { authenticated: true, collaboratorFork: true } as never;
  expect(environmentKindFork(null, undefined, full)).toBeUndefined();
  expect(environmentKindFork(null, undefined, { authenticated: false } as never)).toBeNull();
  expect(environmentKindFork(null, "Bob", shared)).toBe("Bob");
  expect(environmentKindFork(null, undefined, null)).toBeNull();
  expect(environmentKindFork(null, undefined, shared)).toBeNull();
  expect(environmentKindFork("Bob", "Robert", full)).toBe("Bob");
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
