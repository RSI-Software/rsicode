// Fork-owned handlers for the colleague MCP tools (colleague-collab). Each read goes to the
// colleague's server as the grant it gave this one, which answers only what that grant may read.
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as CollaboratorShares from "../../../collaborator/CollaboratorShares.fork.ts";
import * as Colleagues from "../../../collaborator/Colleagues.fork.ts";
import * as ProviderInstanceRegistry from "../../../provider/ProviderInstanceRegistry.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ColleagueToolkitFork } from "./tools.fork.ts";

// The agent named no colleague the user saved; anything else failed on the way.
const askedWrong = new Set([
  "ColleagueNoneSavedErrorFork",
  "ColleagueUnknownNameErrorFork",
  "AgentMentionRefusedErrorFork",
]);

const mcpFailure = (error: { readonly _tag: string; readonly message: string }) =>
  new OrchestratorMcpFailure({
    code: askedWrong.has(error._tag) ? "invalid_request" : "orchestration_error",
    message: error.message,
  });

export const ColleagueToolkitHandlersLiveFork = McpToolAccess.toLayer(ColleagueToolkitFork, {
  t3_colleague_threads: McpToolAccess.reads((input) =>
    Colleagues.ColleaguesFork.use((colleagues) => colleagues.threadsOf(input)).pipe(
      Effect.mapError(mcpFailure),
    ),
  ),
  t3_colleague_thread_read: McpToolAccess.reads((input) =>
    Colleagues.ColleaguesFork.use((colleagues) => colleagues.threadOf(input)).pipe(
      Effect.mapError(mcpFailure),
    ),
  ),
  t3_mention_person: McpToolAccess.actsAsCaller(({ person }) =>
    Effect.gen(function* () {
      const { thread } = yield* McpInvocationContext.McpInvocationContext;
      if (thread === undefined) return yield* Effect.die("actsAsCaller admits only threads");
      const instance = yield* ProviderInstanceRegistry.ProviderInstanceRegistry.use((registry) =>
        registry.getInstance(thread.providerInstanceId),
      );
      if (instance === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: "This thread's provider is no longer configured.",
        });
      }
      const senderName =
        instance.displayName ??
        (yield* instance.snapshot.getSnapshot).displayName ??
        instance.driverKind;
      return yield* CollaboratorShares.CollaboratorSharesFork.use((shares) =>
        shares.mentionAsAgent({
          threadId: thread.threadId,
          person,
          providerInstanceId: instance.instanceId,
          driver: instance.driverKind,
          senderName,
        }),
      ).pipe(Effect.mapError(mcpFailure));
    }),
  ),
});
