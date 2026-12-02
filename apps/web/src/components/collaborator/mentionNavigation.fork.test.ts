import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { type CitedThreadSnapshot, loadCitedHistory } from "../chat/citationProcedure";
import { readMentionedThreadFork } from "./mentionNavigation.fork";

const missing = { message: null, hasMoreHistory: false } satisfies CitedThreadSnapshot;

function openMention() {
  const registry = AtomRegistry.make();
  const snapshot = Atom.make<CitedThreadSnapshot | null>(missing);
  const controller = new AbortController();
  const outcome = loadCitedHistory({
    signal: controller.signal,
    readThread: readMentionedThreadFork(registry, snapshot, controller.signal),
    loadThrough: async () => ({ _tag: "noop" }),
  });
  return { registry, snapshot, outcome };
}

describe("readMentionedThreadFork", () => {
  it("finds a fresh mention the reopened thread replays after its retained snapshot", async () => {
    const { registry, snapshot, outcome } = openMention();
    registry.set(snapshot, { message: "assistant", hasMoreHistory: false });
    await expect(outcome).resolves.toEqual({ _tag: "found" });
  });

  it("still fails a mentioned message that never arrives", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { outcome } = openMention();
    await vi.runAllTimersAsync();
    await expect(outcome).resolves.toMatchObject({ _tag: "failed" });
  });
});
