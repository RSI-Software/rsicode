// Fork-only: the services the fork's WS handlers need, mocked for upstream tests that build
// `layerWsRpc` without exercising a fork RPC.
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { CollaboratorSharesFork } from "./collaborator/CollaboratorShares.fork.ts";
import { ColleaguesFork } from "./collaborator/Colleagues.fork.ts";
import { PersonSyncFork } from "./collaborator/PersonSync.fork.ts";
import { ColleagueThreadForkFork } from "./collaborator/ColleagueThreadFork.fork.ts";
import * as ThreadGroups from "./orchestration-v2/ThreadGroupsService.fork.ts";

export const layerUnusedWsRpcServicesFork = Layer.mergeAll(
  Layer.mock(ThreadGroups.ThreadGroupsServiceFork)({}),
  Layer.mock(ColleaguesFork)({}),
  Layer.mock(PersonSyncFork)({}),
  Layer.mock(ColleagueThreadForkFork)({}),
  Layer.mock(CollaboratorSharesFork)({
    wrapHandlers: (_subject, handlers) => handlers,
    guardRpc: () => (self) => self,
    isShared: () => false,
    nameOf: () => undefined,
    hostNameDefault: Effect.undefined,
    messageHandlers: () => {
      throw new Error("No test sends a collaborator message RPC through this harness.");
    },
    typingHandlers: () => {
      throw new Error("No test sends a collaborator typing RPC through this harness.");
    },
  }),
);
