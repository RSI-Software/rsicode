import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as AgentScope from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import { ChildProcessSpawner } from "effect/process";

import * as Config from "../config.ts";
import * as HostResources from "./HostResources.ts";
import * as NativeTelemetryClient from "./NativeTelemetryClient.ts";

const calm = "some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n";
const stalled = "some avg10=50.00 avg60=50.00\nfull avg10=45.00 avg60=45.00\n";

const linuxHost = (hostIo: string, agentsIo: string) => {
  const files: Record<string, string> = {
    "/proc/pressure/memory": calm,
    "/proc/pressure/cpu": calm,
    "/proc/pressure/io": hostIo,
    "/sys/fs/cgroup/agents/io.pressure": agentsIo,
  };
  return HostResources.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        FileSystem.layerNoop({
          readFileString: (path) =>
            files[path] === undefined
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "NotFound",
                    module: "FileSystem",
                    method: "readFileString",
                    pathOrDescriptor: path,
                  }),
                )
              : Effect.succeed(files[path]),
        }),
        Layer.succeed(HostProcess.Platform, "linux"),
        NativeTelemetryClient.layerTest(),
        Config.layerTest(process.cwd(), { prefix: "host-resources-fork-" }).pipe(
          Layer.provide(NodeServices.layer),
        ),
        Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(() => Effect.die("HostResources spawned on linux")),
        ),
        Layer.succeed(AgentScope.AgentScope, {
          ...AgentScope.AgentScope.defaultValue(),
          controlGroups: Effect.succeed({ slice: "/agents", scopes: [] }),
        }),
      ),
    ),
  );
};

const ioLevel = Effect.gen(function* () {
  return (yield* (yield* HostResources.HostResources).readPressure).io;
});

// Host PSI counts any thread parked in an io_uring wait, such as an idle terminal's.
describe("HostResources disk stall (RSI-1520)", () => {
  it.effect.each([
    {
      name: "ignores a host-wide stall the agents slice does not share",
      host: stalled,
      agents: calm,
      level: "none",
    },
    {
      name: "warns when the agents slice itself stalls on disk",
      host: calm,
      agents: stalled,
      level: "severe",
    },
  ])("$name", ({ host, agents, level }) =>
    Effect.gen(function* () {
      expect(yield* ioLevel).toBe(level);
    }).pipe(Effect.provide(linuxHost(host, agents))),
  );
});
