import type {
  OrchestratorMcpDelegateTaskInput,
  OrchestratorMcpDelegateTaskResult,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { helperPressureNotice } from "../../helperPressureNotice.fork.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";
import type { OrchestratorToolkit } from "./tools.ts";

/** Reads the notice beside the start, so neither waits for the other. */
export const withHelperPressure = Effect.fn("HelperPressure.withHelperPressure")(function* <
  Result extends Pick<OrchestratorMcpDelegateTaskResult, "next">,
  E,
  R,
>(
  threadId: ThreadId | undefined,
  input: Pick<OrchestratorMcpDelegateTaskInput, "target" | "continueTaskId">,
  start: Effect.Effect<Result, E, R>,
) {
  // A named machine is the agent's choice, and a continued task stays where it ran.
  if (
    threadId === undefined ||
    input.target?.environmentId !== undefined ||
    input.continueTaskId !== undefined
  ) {
    return yield* start;
  }
  const [result, notice] = yield* Effect.all([start, helperPressureNotice(threadId, "main")], {
    concurrency: "unbounded",
  });
  if (notice === undefined) return result;
  const next = `Started here. ${notice.text}`;
  return { ...result, next: result.next === undefined ? next : `${next} ${result.next}` };
});

export const helperPressureHandlersFork = {
  delegate_task: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      return yield* withHelperPressure(
        scope.thread?.threadId,
        input,
        service.delegateTask(scope, input),
      );
    }),
  ),
} satisfies Pick<McpToolAccess.Handlers<typeof OrchestratorToolkit.tools>, "delegate_task">;
