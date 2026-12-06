// Fork-owned MCP tools (colleague-collab): an agent reads its user's saved colleagues' threads, as
// that user's colleague grant on each colleague's server, leaves messages there for the user's
// app to send, and mentions a person in its thread. `McpHttpServer.ts` registers them through
// the marked `colleague-collab/mcp-colleague-toolkit` hook.
import {
  ColleagueThreadOfInputFork,
  ColleagueThreadResultFork,
  ColleagueThreadSendInputFork,
  ColleagueThreadSendResultFork,
  ColleaguesThreadsInputFork,
  ColleaguesThreadsResultFork,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as CollaboratorShares from "../../../collaborator/CollaboratorShares.fork.ts";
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

const MentionPersonTool = Tool.make("t3_mention_person", {
  description:
    "@mention a person who shares this thread, like a teammate's @mention: they get a mention mark that opens this turn. Use it to ask for their answer, review, or decision; never for routine progress. `person`: their name. Then say in your reply what you need from them.",
  parameters: Schema.Struct({ person: Schema.String.check(Schema.isMaxLength(200)) }),
  success: Schema.Struct({ mentioned: Schema.String, messageId: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    CollaboratorShares.CollaboratorSharesFork,
    ThreadManagement.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Mention a person")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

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
  MentionPersonTool,
  ColleagueThreadSendTool,
);
