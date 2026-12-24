// Fork-only (colleague-collab): an agent acts on its user's colleague rights only when the user
// drove it (`TeamMarkRightsFork.actsForHost`). A client or link never holds them.
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as TeamMarkRights from "../collaborator/TeamMarkRights.fork.ts";
import { callerLinkOrigin } from "./linkOrigin.ts";
import { loadCaller, unavailable } from "./threadAccess.ts";

/** Fails with `refusal` unless the calling thread's run, and each that started it, is the user's. */
export const requireActsForHostFork = Effect.fn("McpActsForHostFork.require")(function* (
  refusal: string,
) {
  const caller = yield* loadCaller();
  const thread = caller.caller;
  const linked = caller.scope.client !== undefined || callerLinkOrigin(caller) !== undefined;
  // A call with no thread has no run the user can be shown to have started.
  if (
    linked ||
    thread === undefined ||
    !(yield* TeamMarkRights.TeamMarkRightsFork.use((rights) => rights.actsForHost(thread)).pipe(
      // Built from the request's thread service, so the upstream toolkit gains no dependency.
      Effect.provide(TeamMarkRights.layer),
      Effect.mapError(unavailable),
    ))
  )
    return yield* new OrchestratorMcpFailure({ code: "capability_denied", message: refusal });
});
