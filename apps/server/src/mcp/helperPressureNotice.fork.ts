// Tells an agent, as it starts a helper, that this machine is under pressure and which linked
// machine has room. It informs only: nothing here moves work.
import {
  HOST_PRESSURE_KINDS,
  CALM_HOST_PRESSURE,
  type EnvironmentId,
  type HostPressure,
  type HostPressureKind,
  type OrchestratorMcpFailure,
  type PeerLink,
  type PeerLinkError,
  type ThreadId,
} from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Tool from "effect/ai/Tool";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import { EnvironmentToolkit } from "./toolkits/environment/tools.ts";

export interface HelperPressureNotice {
  readonly text: string;
  readonly hasRoomElsewhere: boolean;
}

/** `starter` tells apart the agents of one thread: its main agent and its native subagents. */
type ReadNotice = (
  threadId: ThreadId,
  starter: string,
) => Effect.Effect<HelperPressureNotice | undefined>;

/**
 * Provider adapters sit below the peer links in the layer graph, so the reader is attached here
 * once both exist. Without it, no notice is given.
 */
export const HelperPressureNotices = Context.Reference<{ read: ReadNotice | undefined }>(
  "t3/mcp/HelperPressureNotices",
  { defaultValue: () => ({ read: undefined }) },
);

/** Never fails a start: a notice that breaks is only logged. */
export const helperPressureNotice: ReadNotice = (threadId, starter) =>
  Effect.flatMap(
    HelperPressureNotices,
    (notices) => notices.read?.(threadId, starter) ?? Effect.undefined,
  ).pipe(
    Effect.catchDefect((cause) =>
      Effect.as(Effect.logWarning("Failed to read helper pressure.", { cause }), undefined),
    ),
  );

const REPEAT_AFTER_MS = 10 * 60 * 1_000;
const HOST_READ_TIMEOUT = "1 second";
/** A machine that takes longer is left out, so one that is off cannot hold up the start. */
const MACHINE_READ_TIMEOUT = "1500 millis";
const BUSY_CPU_PERCENT = 90;

const KIND_LABELS: Record<HostPressureKind, string> = {
  memory: "memory",
  disk: "disk space",
  cpu: "CPU",
  io: "disk I/O",
};

type Machine = Tool.Success<typeof EnvironmentToolkit.tools.t3_environment_read>["machine"];

export interface HelperPressureSource {
  readonly label: Effect.Effect<string>;
  readonly readPressure: Effect.Effect<HostPressure>;
  readonly links: Effect.Effect<
    ReadonlyArray<Pick<PeerLink, "environmentId" | "label" | "access">>,
    PeerLinkError
  >;
  readonly readMachine: (
    threadId: ThreadId,
    environmentId: EnvironmentId,
  ) => Effect.Effect<Machine, OrchestratorMcpFailure>;
}

export const makeReader = (source: HelperPressureSource): ReadNotice => {
  const toldAt = new Map<string, number>();

  const machinesWithRoom = Effect.fn("HelperPressureNotice.machinesWithRoom")(function* (
    threadId: ThreadId,
  ) {
    const machines = yield* Effect.forEach(
      // A helper cannot run over a read-only link.
      (yield* source.links).filter(({ access }) => access !== "read-only"),
      ({ environmentId, label }) =>
        source.readMachine(threadId, environmentId).pipe(
          Effect.map((machine) =>
            machine === undefined ||
            HOST_PRESSURE_KINDS.some((kind) => machine.pressure[kind] !== "none") ||
            (machine.cpuUsedPercent ?? 0) >= BUSY_CPU_PERCENT
              ? []
              : [{ environmentId, label, machine }],
          ),
          Effect.timeout(MACHINE_READ_TIMEOUT),
          Effect.orElseSucceed(() => []),
        ),
      { concurrency: "unbounded" },
    );
    return machines.flat();
  });

  return Effect.fn("HelperPressureNotice.read")(function* (threadId, starter) {
    const pressure = yield* source.readPressure.pipe(
      Effect.timeoutOption(HOST_READ_TIMEOUT),
      Effect.map(Option.getOrElse(() => CALM_HOST_PRESSURE)),
    );
    const pressed = HOST_PRESSURE_KINDS.filter((kind) => pressure[kind] !== "none");
    if (pressed.length === 0) return undefined;

    const now = yield* Clock.currentTimeMillis;
    for (const [key, at] of toldAt) if (now - at >= REPEAT_AFTER_MS) toldAt.delete(key);
    const key = `${threadId}\n${starter}`;
    if (toldAt.has(key)) return undefined;
    toldAt.set(key, now);

    const machines = yield* machinesWithRoom(threadId).pipe(
      Effect.orElseSucceed(() => []),
      // The start failed first, so the agent never saw this one.
      Effect.onInterrupt(() => Effect.sync(() => toldAt.delete(key))),
    );
    const state = `This machine (${yield* source.label}) is under pressure: ${pressed
      .map((kind) => `${KIND_LABELS[kind]} ${pressure[kind]}`)
      .join(", ")}.`;
    if (machines.length === 0) {
      return { text: `${state} No linked machine with room answered.`, hasRoomElsewhere: false };
    }
    const room = machines
      .map(({ environmentId, label, machine }) => {
        const used = machine.cpuUsedPercent === null ? "" : ` ${machine.cpuUsedPercent}% used,`;
        return `${label} (environmentId ${environmentId}): ${machine.cpuCount} CPUs,${used} ${machine.memoryAvailableGb} GB memory free`;
      })
      .join("; ");
    return {
      text: `${state} Linked machines with room: ${room}. To run a helper there: \`delegate_task\` with \`target.environmentId\`. Work that needs this machine's files, uncommitted changes or access can stay here.`,
      hasRoomElsewhere: true,
    };
  });
};

const make = Effect.gen(function* () {
  const host = yield* HostResources.HostResources;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const links = yield* PeerLinks.PeerLinks;
  const forwarding = yield* PeerForwarding.PeerForwarding;
  const sessions = yield* McpProviderSessions.McpProviderSessions;
  const registry = yield* McpSessionRegistry.McpSessionRegistry;
  return makeReader({
    label: Effect.map(environment.getDescriptor, ({ label }) => label),
    readPressure: host.readPressure,
    // From storage: `links.list` would wait for the slowest machine.
    links: links.names.pipe(
      Effect.flatMap(Effect.forEach(({ environmentId }) => links.get(environmentId))),
      Effect.map((stored) => stored.flatMap(Option.toArray)),
    ),
    readMachine: Effect.fn("HelperPressureNotice.readMachine")(function* (threadId, environmentId) {
      const session = yield* sessions.read(threadId);
      const token = session?.authorizationHeader.replace(/^Bearer\s+/, "");
      const scope = token === undefined ? undefined : yield* registry.resolve(token);
      if (scope === undefined) return undefined;
      const { machine } = yield* forwarding.call(
        scope,
        EnvironmentToolkit.tools.t3_environment_read,
        environmentId,
        { environmentId },
      );
      return machine;
    }),
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const notices = yield* HelperPressureNotices;
    const read = yield* make;
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        notices.read = read;
      }),
      () =>
        Effect.sync(() => {
          if (notices.read === read) notices.read = undefined;
        }),
    );
  }),
);
