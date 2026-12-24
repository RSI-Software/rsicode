// Fork-owned MCP tools (thread-watch): a thread or an outside client watches a thread and is told
// of every run end, input request, usage limit, and quiet. `McpHttpServer.ts` registers them through the marked
// `thread-watch/mcp-thread-watch-toolkit` hook.
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  ThreadUnwatchInputFork,
  ThreadWatchesResultFork,
  ThreadWatchInputFork,
  ThreadWatchResultFork,
} from "@t3tools/contracts/threadWatch.fork";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import {
  ThreadChangesToolFork,
  ThreadWatchServiceFork,
} from "../../../threadWatch/ThreadWatchService.fork.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

/** Threads and outside clients watch; a linked environment is neither, so it is not offered them. */
const notLinkedCallers = () => !McpInvocationContext.linkedCallersOnly();

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadWatchServiceFork,
  ThreadManagement.ThreadManagementService,
];

const ThreadWatchTool = Tool.make("t3_thread_watch", {
  description:
    "Watch another thread until `t3_thread_unwatch`: told each time one of its runs ends, it needs input, hits a usage limit, or its background work goes quiet. Past runs are not replayed. A thread gets a message: end your turn; do not poll. Outside clients read `thread.watch`: null cursor first, then watch. `events`: which of those; default all.",
  parameters: ThreadWatchInputFork,
  success: ThreadWatchResultFork,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Watch thread")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, notLinkedCallers);

const ThreadUnwatchTool = Tool.make("t3_thread_unwatch", {
  description: "Stop watching a thread: pass `watchId`, or the `threadId` you watch.",
  parameters: ThreadUnwatchInputFork,
  success: Schema.Struct({ removed: Schema.Boolean }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Stop watching thread")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, notLinkedCallers);

const ThreadWatchesTool = Tool.make("t3_thread_watches", {
  description: "List the threads you watch.",
  success: ThreadWatchesResultFork,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "List watched threads")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, notLinkedCallers);

export const ThreadWatchToolkitFork = Toolkit.make(
  ThreadWatchTool,
  ThreadUnwatchTool,
  ThreadWatchesTool,
  ThreadChangesToolFork,
);
