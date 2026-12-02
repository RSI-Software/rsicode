// Fork-owned handlers for the colleague MCP tools (colleague-collab). Each read goes to the
// colleague's server as the grant it gave this one, which answers only what that grant may read.
// A send queues here after that read, for the user's app to deliver as the user's would go.
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as CollaboratorShares from "../../../collaborator/CollaboratorShares.fork.ts";
import * as Colleagues from "../../../collaborator/Colleagues.fork.ts";
import { requireActsForHostFork } from "../../actsForHost.fork.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ColleagueToolkitFork } from "./tools.fork.ts";

// The agent named no colleague the user saved; anything else failed on the way.
const askedWrong = new Set([
  "ColleagueNoneSavedErrorFork",
  "ColleagueUnknownNameErrorFork",
  "AgentMentionUnavailableErrorFork",
  "AgentMentionUnknownPersonErrorFork",
]);

const mcpFailure = (error: { readonly _tag: string; readonly message: string }) =>
  new OrchestratorMcpFailure({
    code: askedWrong.has(error._tag) ? "invalid_request" : "orchestration_error",
    message: error.message,
  });

const sendFailure = (
  error: Effect.Error<ReturnType<Colleagues.ColleaguesFork["Service"]["queueFromAgent"]>>,
) =>
  error._tag === "ColleagueThreadRefusedErrorFork"
    ? new OrchestratorMcpFailure({
        code: "capability_denied",
        message: `The user cannot send to that thread, so neither can you: ${error.colleague} has not shared it with them, and it is not in a team project there.`,
      })
    : error._tag === "ColleagueThreadReadOnlyErrorFork"
      ? new OrchestratorMcpFailure({ code: "capability_denied", message: error.message })
      : mcpFailure(error);

/** What a queued send tells the agent; the colleague, never the user, approves it. */
export const queuedSendStatusFork = (colleague: string) =>
  `Queued, not sent yet. Your user's own T3 Code app sends it to ${colleague} while open, straight in or for ${colleague}'s approval.`;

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
      return yield* CollaboratorShares.CollaboratorSharesFork.use((shares) =>
        shares.mentionAsAgent({
          threadId: thread.threadId,
          providerInstanceId: thread.providerInstanceId,
          person,
        }),
      ).pipe(Effect.mapError(mcpFailure));
    }),
  ),
  t3_colleague_thread_send: McpToolAccess.writes(
    (input) =>
      requireActsForHostFork(
        "Only the user, or work the user started, can send to a colleague's thread; someone else wrote to this run.",
      ).pipe(
        Effect.andThen(
          Colleagues.ColleaguesFork.use((colleagues) => colleagues.queueFromAgent(input)).pipe(
            Effect.mapError(sendFailure),
          ),
        ),
        Effect.map(({ colleague }) => ({
          colleague,
          threadId: input.threadId,
          status: queuedSendStatusFork(colleague),
        })),
      ),
    // The guard refuses linked callers itself, with the send's own refusal.
    { linkedCallers: "allowed" },
  ),
});
