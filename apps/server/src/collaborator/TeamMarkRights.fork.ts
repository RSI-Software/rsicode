// Fork-only (colleague-collab): whether a thread's agent holds its host's colleague rights.
import type { MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { OrchestratorV2Error } from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";

type ThreadRef = Pick<OrchestrationV2ThreadShell, "id" | "lineage" | "activeRunId" | "latestRunId">;

export class TeamMarkRightsFork extends Context.Service<
  TeamMarkRightsFork,
  {
    /**
     * The agent acts for the host only when the host wrote every message of its run, steering
     * included, of each run up its delegation lineage that started it, and of each thread whose
     * agent sent it one. A run nobody wrote needs every run of its thread to be the host's. A
     * scheduled task, an edited message, or an MCP client's prompt never acts for the host.
     */
    readonly actsForHost: (thread: ThreadRef) => Effect.Effect<boolean, OrchestratorV2Error>;
  }
>()("t3/collaborator/TeamMarkRights.fork/TeamMarkRightsFork") {}

const fromHost = (context: OrchestrationMessageContext | undefined) =>
  context?.guest === undefined &&
  (context?.collaboratorFork === undefined || context.collaboratorFork.host === true);

// `WorktreeMcpService.handoffIds` builds this id server-side; only the thread's own agent can
// hand its thread off, so its continuation is that agent writing to its own thread.
const isWorktreeContinuation = (id: MessageId) => {
  const parts = id.split(":");
  return (
    parts.length === 5 &&
    parts[0] === "message" &&
    parts[1] === "mcp" &&
    parts[3] === "worktree-continuation"
  );
};

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;

  // `runId` undefined reads every run: another thread's agent lends the host's rights only when
  // nobody else ever wrote in that thread, so a guest cannot borrow them through a send.
  const walk: (
    thread: Pick<ThreadRef, "id" | "lineage">,
    runId: RunId | null | undefined,
    seen: Set<ThreadId>,
  ) => Effect.Effect<boolean, OrchestratorV2Error> = Effect.fn("TeamMarkRightsFork.walk")(
    function* (thread, runId, seen) {
      let threadId = thread.id;
      let lineage = thread.lineage;
      while (true) {
        // Only a full read settles a thread; a run's own follow-ups still need one.
        if (runId === undefined) seen.add(threadId);
        const delegator =
          lineage.relationshipToParent === "subagent" ? lineage.parentThreadId : null;
        const { messages } =
          runId === null
            ? { messages: [] }
            : yield* threads.getThreadRecords(threadId, ["messages"], {
                ...(runId === undefined ? {} : { messageRunIds: [runId] }),
                messageRoles: ["user"],
              });
        let spawn: MessageId | undefined;
        for (const message of messages) {
          if (!fromHost(message.context) || message.linkedSender !== undefined) return false;
          // A scheduled task keeps no record of who last wrote its prompt.
          if (message.scheduledTaskId !== undefined) return false;
          // A queued edit keeps the author, and anyone's agent may make one. The server alone
          // rewrites a notification or completion wake, as `dispatchQueuedRunEdit` refuses both.
          if (
            message.notification === undefined &&
            message.delegatedCompletion === undefined &&
            !DateTime.Equivalence(message.createdAt, message.updatedAt)
          )
            return false;
          const sender =
            message.senderThreadId ??
            (message.createdBy === "agent" && isWorktreeContinuation(message.id)
              ? threadId
              : undefined);
          // A run nobody wrote, such as a wake, is driven by the thread's earlier runs.
          if (message.createdBy !== "user" && sender === undefined) {
            // An MCP client's prompt names no thread, so nothing shows who drove it.
            if (message.creationSource === "mcp") return false;
            if (runId !== undefined && !(yield* walk({ id: threadId, lineage }, undefined, seen)))
              return false;
            continue;
          }
          if (sender === undefined || seen.has(sender)) continue;
          // The delegating run, checked below, wrote only the first; a follow-up names no run.
          if (sender === delegator) {
            spawn ??= (yield* threads.getThreadRecords(threadId, ["messages"], {
              messageRoles: ["user"],
            })).messages.find((first) => first.senderThreadId === delegator)?.id;
            if (message.id === spawn) continue;
          }
          const shell = yield* threads.getThreadShell(sender);
          if (shell === null || !(yield* walk(shell, undefined, seen))) return false;
        }
        if (delegator === null) return true;
        const childId = threadId;
        const parent = yield* threads.getThreadRecords(delegator, ["subagents"], {
          subagentChildThreadIds: [childId],
        });
        runId = parent.subagents.find((task) => task.childThreadId === childId)?.runId ?? null;
        threadId = delegator;
        lineage = parent.thread.lineage;
      }
    },
  );

  const actsForHost = Effect.fn("TeamMarkRightsFork.actsForHost")(function* (thread: ThreadRef) {
    return yield* walk(thread, thread.activeRunId ?? thread.latestRunId, new Set());
  });

  return TeamMarkRightsFork.of({ actsForHost });
});

export const layer = Layer.effect(TeamMarkRightsFork, make);
