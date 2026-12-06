import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerSelfUpdateInput } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import type * as Atom from "effect/reactivity/Atom";
import type * as Socket from "effect/socket/Socket";

import { describeOutdatedHost, updateOutdatedHost } from "../connection/outdatedHostUpdate.ts";
import type * as ConnectionResolver from "../connection/resolver.ts";
import type * as EnvironmentRegistry from "../connection/registry.ts";
import type * as RelayEnvironmentDiscovery from "../relay/discovery.ts";
import { createAtomCommandScheduler, createRuntimeCommand } from "./runtime.ts";
import { trackOutdatedServerUpdate } from "./outdatedServerUpdate.fork.ts"; // fork-hook: upstream-fixes/server-update-completed-state-import
export { trackOutdatedServerUpdate } from "./outdatedServerUpdate.fork.ts"; // fork-hook: upstream-fixes/server-update-completed-state-export

export interface OutdatedServerUpdateTarget {
  readonly environmentId: EnvironmentId;
  readonly input: ServerSelfUpdateInput;
  /** From the host descriptor when known; an outdated host never delivers a server config. */
  readonly fromVersion?: string;
}

export function createOutdatedServerDescriptionCommand<E>(
  runtime: Atom.AtomRuntime<
    EnvironmentRegistry.EnvironmentRegistry | ConnectionResolver.ConnectionResolver,
    E
  >,
) {
  return createRuntimeCommand(runtime, {
    label: "environment-data:server:describe-outdated-server",
    execute: (environmentId: EnvironmentId) =>
      describeOutdatedHost(environmentId).pipe(Effect.timeout("20 seconds")),
  });
}

export function createOutdatedServerUpdateCommand<E>(
  runtime: Atom.AtomRuntime<
    | EnvironmentRegistry.EnvironmentRegistry
    | ConnectionResolver.ConnectionResolver
    | RelayEnvironmentDiscovery.RelayEnvironmentDiscovery
    | Socket.WebSocketConstructor
    | HttpClient.HttpClient,
    E
  >,
) {
  return createRuntimeCommand(runtime, {
    label: "environment-data:server:update-outdated-server",
    scheduler: createAtomCommandScheduler(),
    concurrency: {
      mode: "singleFlight",
      key: ({ environmentId }: OutdatedServerUpdateTarget) => environmentId,
    },
    execute: Effect.fn("ServerUpdate.updateOutdatedServer")(function (
      target: OutdatedServerUpdateTarget,
      atomRegistry,
    ) {
      return trackOutdatedServerUpdate(atomRegistry, target, (onStage) =>
        updateOutdatedHost(target.environmentId, target.input, onStage),
      ); // fork-hook: upstream-fixes/server-update-completed-state
    }),
  });
}
