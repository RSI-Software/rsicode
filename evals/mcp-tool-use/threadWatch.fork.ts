// Fork-owned (thread-watch): the watch tools an in-thread agent sees. `t3_thread_changes` answers
// linked environments only, so the eval leaves it out.
import * as Context from "effect/Context";
import * as McpSchema from "effect/ai/McpSchema";

import * as McpInvocationContext from "../../apps/server/src/mcp/McpInvocationContext.ts";
import { ThreadWatchToolkitFork } from "../../apps/server/src/mcp/toolkits/threadWatch/tools.fork.ts";

export const ThreadWatchEvalToolkitFork = {
  tools: Object.values(ThreadWatchToolkitFork.tools).filter(
    (tool) =>
      Context.getOrUndefined(tool.annotations, McpSchema.EnabledWhen) !==
      McpInvocationContext.linkedCallersOnly,
  ),
};
