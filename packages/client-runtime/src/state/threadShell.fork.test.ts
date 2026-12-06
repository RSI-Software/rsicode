import {
  EnvironmentId,
  RunId,
  ThreadId,
  type OrchestrationV2ShellSnapshot,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import { PrimaryConnectionTarget } from "../connection/model.ts";
import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";
import { v2ShellSnapshot, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { createEnvironmentThreadShellAtoms } from "./threadShell.ts";

const environmentId = EnvironmentId.make("environment-v2");

function makeHarness(count: number) {
  const threads = Array.from({ length: count }, (_, index) => {
    const runId = RunId.make(`run-${index}`);
    return {
      ...v2ThreadShell,
      id: ThreadId.make(`thread-${index}`),
      status: "running" as const,
      activeRunId: runId,
      latestRunId: runId,
    };
  });
  const connectionPhaseAtom = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<EnvironmentConnectionPhase>("connected"),
  );
  const snapshotAtom = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<OrchestrationV2ShellSnapshot | null>({ ...v2ShellSnapshot, threads }),
  );
  const catalogValueAtom = Atom.make({
    isReady: true,
    entries: new Map([
      [
        environmentId,
        {
          target: new PrimaryConnectionTarget({
            environmentId,
            label: "Environment",
            httpBaseUrl: "https://example.test",
            wsBaseUrl: "wss://example.test",
          }),
          profile: Option.none(),
          enabled: true,
        },
      ],
    ]),
  });
  const shellState = Atom.make({ status: "live" as const, removedAt: new Map<ThreadId, number>() });
  const threadFamily = Atom.make(AsyncResult.initial());
  const shells = createEnvironmentThreadShellAtoms({
    catalogValueAtom,
    snapshotAtom,
    connectionPhaseAtom,
    shellStateAtom: () => shellState,
    threadFamilyAtom: () => threadFamily,
    hiddenThreadTagsAtom: () => Atom.make(null),
    threadGroupsEnabledAtom: () => Atom.make(false),
  });
  const registry = AtomRegistry.make();
  const notified = { count: 0 };
  const unsubscribe = registry.subscribe(
    shells.quietThreadShellsAtom,
    () => {
      notified.count += 1;
    },
    { immediate: true },
  );
  notified.count = 0;
  return {
    threads,
    shells,
    registry,
    notified,
    snapshotAtom: snapshotAtom(environmentId),
    connectionPhaseAtom: connectionPhaseAtom(environmentId),
    [Symbol.dispose]: () => {
      unsubscribe();
      registry.dispose();
    },
  };
}

describe("quiet thread shell list", () => {
  it("notifies once when reconnect or a snapshot changes all running threads", () => {
    using harness = makeHarness(3);
    harness.registry.set(harness.connectionPhaseAtom, "reconnecting");
    expect(harness.notified.count).toBe(1);
    expect(
      harness.registry
        .get(harness.shells.quietThreadShellsAtom)
        .map((thread) => thread.connectionPhase),
    ).toEqual(["reconnecting", "reconnecting", "reconnecting"]);

    harness.notified.count = 0;
    const replaced = harness.threads.map((thread) => ({ ...thread, title: "Replaced" }));
    harness.registry.set(harness.snapshotAtom, { ...v2ShellSnapshot, threads: replaced });
    expect(harness.notified.count).toBe(1);
    const list = harness.registry.get(harness.shells.quietThreadShellsAtom);
    expect(list.map((thread) => thread.source)).toEqual(replaced);
    expect(list[0]).toBe(
      harness.registry.get(
        harness.shells.quietThreadShellAtom({ environmentId, threadId: replaced[0]!.id }),
      ),
    );
  });
});
