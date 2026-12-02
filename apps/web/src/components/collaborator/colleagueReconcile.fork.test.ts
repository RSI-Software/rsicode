import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { createColleagueReconcilerFork, type KnownColleagueFork } from "./colleagueReconcile.fork";

const alex = { environmentId: EnvironmentId.make("alex"), name: "Alex" };
const known = new Set([alex.environmentId]);
const NONE: ReadonlySet<EnvironmentId> = new Set();

const device = (list: ReadonlyArray<KnownColleagueFork>) => {
  let stored = list;
  return {
    read: () => stored,
    write: (next: ReadonlyArray<KnownColleagueFork>) => (stored = next),
  };
};

// A window starts by reading the device's last list.
const openWindow = (storage: ReturnType<typeof device>) =>
  createColleagueReconcilerFork(storage.read(), storage.write);

describe("createColleagueReconcilerFork", () => {
  it("keeps a failed removal for the next list and announces only success", async () => {
    const storage = device([alex]);
    const reconcile = openWindow(storage);
    const forgotten: string[] = [];
    const run = (removed: boolean) =>
      reconcile({
        current: [],
        answered: NONE,
        known,
        remove: async () => removed,
        forgotten: (colleague) => forgotten.push(colleague.name),
      });

    await run(false);
    expect(forgotten).toEqual([]);
    expect(storage.read()).toEqual([alex]);

    await run(true);
    expect(forgotten).toEqual(["Alex"]);
    expect(storage.read()).toEqual([]);
  });

  it("says the person stays while the server still lists another machine of theirs", async () => {
    const laptop = { environmentId: EnvironmentId.make("sam-laptop"), name: "Sam", subject: "sam" };
    const desktop = { ...laptop, environmentId: EnvironmentId.make("sam-desktop") };
    const reconcile = openWindow(device([laptop, desktop]));
    const forgotten: Array<[string, boolean]> = [];
    const run = (current: ReadonlyArray<KnownColleagueFork>) =>
      reconcile({
        current,
        answered: NONE,
        known: new Set([laptop.environmentId, desktop.environmentId]),
        remove: async () => true,
        forgotten: (colleague, stays) => forgotten.push([colleague.environmentId, stays]),
      });

    await run([desktop]);
    await run([]);
    expect(forgotten).toEqual([
      ["sam-laptop", true],
      ["sam-desktop", false],
    ]);
  });

  it.each([
    ["after both saw the colleague", true],
    ["when one window's first list arrives after the other cleaned up", false],
  ])("lets every open window forget a removed colleague %s", async (_, bothSawThem) => {
    const storage = device([alex]);
    const windows = [openWindow(storage), openWindow(storage)];
    const step = (index: number, current: ReadonlyArray<KnownColleagueFork>, log: string[]) =>
      windows[index]!({
        current,
        answered: NONE,
        known,
        remove: async () => (log.push(`window ${index}`), true),
        forgotten: () => {},
      });

    if (bothSawThem) await Promise.all([step(0, [alex], []), step(1, [alex], [])]);
    const removed: string[] = [];
    await step(0, [], removed);
    await step(1, [], removed);
    expect(removed).toEqual(["window 0", "window 1"]);
  });

  it("forgets a machine only once every machine of mine that listed it drops it", async () => {
    const a = EnvironmentId.make("my-a");
    const c = EnvironmentId.make("my-c");
    const onA = { ...alex, subject: "alex", server: a };
    const onC = { ...alex, subject: "alex", server: c };
    const reconcile = openWindow(device([onA, onC]));
    const removed: string[] = [];
    const run = (current: ReadonlyArray<KnownColleagueFork>, answered: EnvironmentId[]) =>
      reconcile({
        current,
        answered: new Set(answered),
        known,
        remove: async (environmentId) => (removed.push(environmentId), true),
        forgotten: () => {},
      });

    // My machine c went offline: its list is gone, but it never removed Alex.
    await run([onA], [a]);
    await run([], [a]);
    expect(removed).toEqual([]);
    // c answers again without them: every machine of mine removed Alex.
    await run([], [a, c]);
    expect(removed).toEqual(["alex"]);
  });
});
