// Fork-owned MCP tools (colleague-collab): an agent reads its user's saved colleagues' threads, as
// that user's colleague grant on each colleague's server, and leaves messages there for the
// user's app to send. `McpHttpServer.ts` registers them through
// the marked `colleague-collab/mcp-colleague-toolkit` hook.
import {
  ColleagueThreadOfInputFork,
  ColleagueThreadResultFork,
  ColleagueThreadSendInputFork,
  ColleagueThreadSendResultFork,
  ColleaguesThreadsInputFork,
  ColleaguesThreadsResultFork,
} from "@t3tools/contracts/colleagueThreads.fork";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as Colleagues from "../../../collaborator/Colleagues.fork.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [McpInvocationContext.McpInvocationContext, Colleagues.ColleaguesFork];

const ColleagueThreadsTool = Tool.make("t3_colleague_threads", {
  description:
    "List what the user's saved colleagues are working on: every thread in their team projects, plus threads they shared with the user. Newest first. Read-only, on each colleague's machine. `colleague`: one by name, else all. `query`: keyword search by title, branch, PR, project, then message text. Read one with `t3_colleague_thread_read`.",
  parameters: ColleaguesThreadsInputFork,
  success: ColleaguesThreadsResultFork,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "List colleagues' threads")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true);

const ColleagueThreadReadTool = Tool.make("t3_colleague_thread_read", {
  description:
    "Read a thread `t3_colleague_threads` listed, on that colleague's machine: its newest messages; older: `beforePosition=earlierPosition`; cut-off text: `itemId`, `textOffset=nextTextOffset`. Read-only: it never sends, runs a turn, or changes anything there. In your reply, name it as its `link` verbatim.",
  parameters: ColleagueThreadOfInputFork,
  success: ColleagueThreadResultFork,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Read a colleague's thread")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true);

const ColleagueThreadSendTool = Tool.make("t3_colleague_thread_send", {
  description:
    'Send to a thread `t3_colleague_threads` listed, as "<user>\'s agent", where the user may send; their open T3 Code app delivers it. Not `t3_thread_send`.',
  parameters: ColleagueThreadSendInputFork,
  success: ColleagueThreadSendResultFork,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [...dependencies, ThreadManagement.ThreadManagementService],
})
  .annotate(Tool.Title, "Send to a colleague's thread")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true);

export const ColleagueToolkitFork = Toolkit.make(
  ColleagueThreadsTool,
  ColleagueThreadReadTool,
  ColleagueThreadSendTool,
);
