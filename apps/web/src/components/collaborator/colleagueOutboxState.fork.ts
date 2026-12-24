// Fork-only (colleague-collab): the queue my own servers keep for colleagues who are offline, and
// the threads it will leave. Free of React, so the thread menus read it too.
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  selectEnvironmentQueryData,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "~/connection/runtime";
import {
  colleagueKeepersAtomFork,
  colleagueMachinesAtomFork,
  colleagueSaversAtomFork,
} from "~/state/colleagues.fork";

export const queueCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "colleagues:queue-message",
  tag: WS_METHODS.colleagueQueueMessageFork,
});
export const unqueueCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "colleagues:unqueue-message",
  tag: WS_METHODS.colleagueUnqueueMessageFork,
});

const outboxFamily = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "colleagues:outbox",
  tag: WS_METHODS.colleagueSubscribeOutboxFork,
});
export const outboxAtom = (server: EnvironmentId) =>
  outboxFamily({ environmentId: server, input: {} });

/** The first environment of mine that can queue for each colleague machine. */
export const queueServersAtom = Atom.make((get): ReadonlyMap<EnvironmentId, EnvironmentId> => {
  const savers = get(colleagueSaversAtomFork);
  return new Map(
    get(colleagueMachinesAtomFork).flatMap(({ environmentId, listings }) => {
      const listing = listings.find(({ server }) => savers.get(server) === "yes");
      return listing === undefined ? [] : [[environmentId, listing.server] as const];
    }),
  );
}).pipe(Atom.withLabel("colleagues:queue-servers"));

/** Each thread I leave once its host is back, by its key: the server that queues it, and its id there. */
export const queuedLeavesAtom = Atom.make(
  (get): ReadonlyMap<string, { readonly server: EnvironmentId; readonly id: string }> =>
    new Map(
      [...get(colleagueKeepersAtomFork)].flatMap(([server, keeps]) =>
        keeps !== "yes"
          ? []
          : (selectEnvironmentQueryData(get(outboxAtom(server))) ?? []).flatMap((queued) =>
              queued.leaveFork
                ? [
                    [
                      scopedThreadKey(scopeThreadRef(queued.environmentId, queued.threadId)),
                      { server, id: queued.id },
                    ] as const,
                  ]
                : [],
            ),
      ),
    ),
).pipe(Atom.withLabel("colleagues:queued-leaves"));
