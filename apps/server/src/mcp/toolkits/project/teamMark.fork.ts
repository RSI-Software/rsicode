// Fork-only (colleague-collab): an agent marks or unmarks a team project only for a user who holds
// sharing rights, as the RPC path requires them (`withTeamProjectScopesFork`).
import * as Effect from "effect/Effect";

import { requireActsForHostFork } from "../../actsForHost.fork.ts";

/** Only an update that carries the mark is checked. */
export const requireTeamMarkRightsFork = Effect.fn("McpTeamProjectFork.require")(function* (input: {
  readonly teamFork?: boolean | undefined;
}) {
  if (input.teamFork === undefined) return;
  yield* requireActsForHostFork(
    "Marking or unmarking a team project takes sharing rights, which the user this call acts for lacks. The host can change it in the project's settings.",
  );
});
