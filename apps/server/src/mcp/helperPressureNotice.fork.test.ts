import { assert, it } from "@effect/vitest";
import {
  CALM_HOST_PRESSURE,
  EnvironmentId,
  type HostPressure,
  type PeerLink,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import { type HelperPressureSource, makeReader } from "./helperPressureNotice.fork.ts";

const threadId = ThreadId.make("thread:parent");
const FULL: HostPressure = { ...CALM_HOST_PRESSURE, cpu: "severe", memory: "elevated" };
const CALM = { memory: "none", cpu: "none", io: "none", disk: "none" } as const;
type Machine = Effect.Success<ReturnType<HelperPressureSource["readMachine"]>>;
const FREE = {
  pressure: CALM,
  cpuCount: 16,
  cpuUsedPercent: 30,
  memoryAvailableGb: 40,
  memoryTotalGb: 64,
  diskFreeGb: 500,
} satisfies Machine;
const BUSY = { ...FREE, cpuUsedPercent: 97 };

const setup = (
  pressure: HostPressure,
  machines: Record<
    string,
    { readonly read: Effect.Effect<Machine>; readonly access?: PeerLink["access"] }
  >,
) => {
  const asked: string[] = [];
  const read = makeReader({
    label: Effect.succeed("pc"),
    readPressure: Effect.succeed(pressure),
    links: Effect.succeed(
      Object.entries(machines).map(([label, { access }]) => ({
        environmentId: EnvironmentId.make(`env-${label}`),
        label,
        access: access ?? "full-access",
      })),
    ),
    readMachine: (_threadId, environmentId) => {
      const label = environmentId.replace("env-", "");
      asked.push(label);
      return machines[label]!.read;
    },
  });
  return { asked, read };
};

it.effect("says nothing and asks no machine while this one is calm", () =>
  Effect.gen(function* () {
    const { asked, read } = setup(CALM_HOST_PRESSURE, { free: { read: Effect.succeed(FREE) } });
    assert.isUndefined(yield* read(threadId, "main"));
    assert.deepEqual(asked, []);
  }),
);

it.effect("names only the machines with room, once per starter in ten minutes", () =>
  Effect.gen(function* () {
    const { read } = setup(FULL, {
      free: { read: Effect.succeed(FREE) },
      stalled: { read: Effect.succeed({ ...FREE, pressure: { ...CALM, io: "elevated" } }) },
      busy: { read: Effect.succeed(BUSY) },
      readonly: { read: Effect.succeed(FREE), access: "read-only" },
    });
    assert.deepEqual(yield* read(threadId, "main"), {
      text: "This machine (pc) is under pressure: memory elevated, CPU severe. Linked machines with room: free (environmentId env-free): 16 CPUs, 30% used, 40 GB memory free. To run a helper there: `delegate_task` with `target.environmentId`. Work that needs this machine's files, uncommitted changes or access can stay here.",
      hasRoomElsewhere: true,
    });
    assert.isUndefined(yield* read(threadId, "main"));
    assert.isDefined(yield* read(threadId, "subagent"));
    yield* TestClock.adjust("10 minutes");
    assert.isDefined(yield* read(threadId, "main"));
  }),
);

it.effect("says so when no linked machine has room", () =>
  Effect.gen(function* () {
    const { read } = setup(FULL, { busy: { read: Effect.succeed(BUSY) } });
    assert.deepEqual(yield* read(threadId, "main"), {
      text: "This machine (pc) is under pressure: memory elevated, CPU severe. No linked machine with room answered.",
      hasRoomElsewhere: false,
    });
  }),
);

it.effect("leaves out a machine that does not answer in time", () =>
  Effect.gen(function* () {
    const { asked, read } = setup(FULL, {
      off: { read: Effect.never },
      free: { read: Effect.succeed(FREE) },
    });
    const fiber = yield* read(threadId, "main").pipe(Effect.forkChild);
    yield* TestClock.adjust("1500 millis");
    const notice = yield* Fiber.join(fiber);
    assert.deepEqual(asked, ["off", "free"]);
    assert.include(notice?.text, "env-free");
    assert.notInclude(notice?.text, "env-off");
  }),
);

it.effect("gives the notice again when the start failed before it was read", () =>
  Effect.gen(function* () {
    let reads = 0;
    const { read } = setup(FULL, {
      free: { read: Effect.suspend(() => (reads++ === 0 ? Effect.never : Effect.succeed(FREE))) },
    });
    const fiber = yield* read(threadId, "main").pipe(Effect.forkChild({ startImmediately: true }));
    yield* Fiber.interrupt(fiber);
    assert.equal(reads, 1);
    assert.isDefined(yield* read(threadId, "main"));
  }),
);
