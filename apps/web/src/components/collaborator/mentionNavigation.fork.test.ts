import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { type CitedThreadSnapshot, loadCitedHistory } from "../chat/citationProcedure";
import { mentionHistoryReadersFork } from "./mentionNavigation.fork";

function openMention(retained: Omit<CitedThreadSnapshot, "deferredTurnFolds">, fresh = false) {
  const registry = AtomRegistry.make();
  const snapshot = Atom.make<CitedThreadSnapshot | null>({ ...retained, deferredTurnFolds: 0 });
  const controller = new AbortController();
  const loadThrough = vi.fn(async () => ({ _tag: "noop" as const }));
  const outcome = loadCitedHistory({
    signal: controller.signal,
    ...mentionHistoryReadersFork(registry, snapshot, controller.signal, loadThrough, () => fresh),
  });
  const replay = () =>
    registry.set(snapshot, { message: "assistant", hasMoreHistory: false, deferredTurnFolds: 0 });
  return { outcome, replay, loadThrough };
}

describe("mentionHistoryReadersFork", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
  });

  it.each([
    { name: "no older history", hasMoreHistory: false },
    { name: "older history the page cannot reach", hasMoreHistory: true },
  ])("finds a fresh mention replayed after the retained snapshot: $name", async (retained) => {
    const { outcome, replay } = openMention({ message: null, ...retained });
    await vi.advanceTimersByTimeAsync(1_000);
    replay();
    await expect(outcome).resolves.toEqual({ _tag: "found" });
  });

  it("waits for a mention newer than the thread before paging its older history", async () => {
    const { outcome, replay, loadThrough } = openMention(
      { message: null, hasMoreHistory: true },
      true,
    );
    await vi.advanceTimersByTimeAsync(1_000);
    replay();
    await expect(outcome).resolves.toEqual({ _tag: "found" });
    expect(loadThrough).not.toHaveBeenCalled();
  });

  it("fails a mentioned message that never arrives once the grace ends", async () => {
    const { outcome } = openMention({ message: null, hasMoreHistory: false });
    await vi.runAllTimersAsync();
    await expect(outcome).resolves.toMatchObject({ _tag: "failed" });
  });

  it("fails a thread that could not load without waiting for the grace", async () => {
    const { outcome } = openMention({ message: null, hasMoreHistory: false, loadFailed: true });
    let settled: unknown;
    void outcome.then((value) => (settled = value));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toMatchObject({ _tag: "failed" });
  });
});
