import { assert, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestratorMcpThreadSendInput } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import { idleThreadProjection, liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { agentNoteSendFork } from "./agentNotes.fork.ts";

const caller = ThreadId.make("thread:caller");
const { thread } = idleThreadProjection(liveThreadShell(ThreadId.make("thread:target")));
const childOf = (parentThreadId: ThreadId) => ({
  ...thread,
  lineage: { ...thread.lineage, relationshipToParent: "subagent" as const, parentThreadId },
});
const remote = { environmentId: EnvironmentId.make("env-remote"), threadId: caller, title: "Far" };

it.effect.each<{
  readonly name: string;
  readonly send?: Partial<OrchestratorMcpThreadSendInput>;
  readonly target?: typeof thread;
  readonly linked?: true;
  readonly asking?: true;
  readonly expected: unknown;
}>([
  { name: "own child", target: childOf(caller), expected: {} },
  {
    name: "own linked child",
    linked: true,
    target: { ...thread, delegatedFrom: remote },
    expected: {},
  },
  { name: "urgent", send: { mode: "steer" }, expected: {} },
  { name: "a turn waiting on a question", asking: true, expected: {} },
  {
    name: "another agent's child",
    target: childOf(ThreadId.make("thread:other")),
    expected: { mode: "queue" },
  },
  { name: "a wanted result", send: { outputSchema: {} }, expected: { mode: "queue" } },
  { name: "fresh context", send: { freshContext: true }, expected: { mode: "queue" } },
  { name: "a command", send: { message: "/compact" }, expected: { mode: "queue" } },
  {
    name: "a linked agent's note",
    linked: true,
    send: { mode: "auto" },
    expected: {
      mode: "queue",
      agentNoteFork: { from: "[Far](t3-thread://v2/env-remote/thread:caller)" },
    },
  },
])("sends $name", ({ send, target, linked, asking, expected }) =>
  Effect.gen(function* () {
    assert.deepEqual(
      yield* agentNoteSendFork({
        send: { threadId: thread.id, message: "hello", ...send },
        caller: linked ? undefined : { id: caller },
        callerLink: linked ? undefined : "<link>",
        linkedSender: linked && remote,
        target: target ?? thread,
        waitsOnQuestion: Effect.succeed(asking === true),
      }),
      expected,
    );
  }),
);
