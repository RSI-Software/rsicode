import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  GuestMessageId,
  MessageId,
  NodeId,
  type OrchestrationMessageContext,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { requireTeamMarkRightsFork } from "./teamMark.fork.ts";

const parentId = ThreadId.make("thread-parent");
const childId = ThreadId.make("thread-child");
const runId = RunId.make("run-1");
const sent = DateTime.makeUnsafe(0);
const edited = DateTime.makeUnsafe(1);

interface FixtureThread {
  readonly parent?: ThreadId;
  /**
   * The user messages of `runId`, first one starting it; `sender` is a thread's agent,
   * `scheduled` a scheduled task's, `edited` a queued edit's, `wake` a provider wake's (`refreshed`
   * when the server rewrote it, as a pull request watch does), `client` a threadless MCP client's,
   * `handoff` a worktree handoff's continuation.
   */
  readonly messages: ReadonlyArray<FixtureMessage>;
  /** User messages of an earlier run, read only when every run is. */
  readonly earlier?: ReadonlyArray<FixtureMessage>;
}

type FixtureMessage =
  | OrchestrationMessageContext
  | undefined
  | { readonly sender: ThreadId }
  | { readonly scheduled: true }
  | { readonly edited: true }
  | { readonly wake: true; readonly refreshed?: true }
  | { readonly client: true }
  | { readonly handoff: true };

const attributed = (
  attribution: Partial<OrchestrationMessageContext>,
): OrchestrationMessageContext => ({ version: 1, records: [], ...attribution });
const collaborator = attributed({ collaboratorFork: { name: "Jordan", text: "mark it" } });

const threadsOf = (fixtures: Record<ThreadId, FixtureThread>) => {
  const shell = (id: ThreadId) => ({
    id,
    deletedAt: null,
    activeRunId: runId,
    latestRunId: runId,
    runtimeMode: "full-access",
    interactionMode: "default",
    lineage: {
      parentThreadId: fixtures[id]?.parent ?? null,
      relationshipToParent: fixtures[id]?.parent === undefined ? null : "subagent",
      rootThreadId: parentId,
    },
  });
  const records = (id: ThreadId, run: "earlier" | "messages") =>
    (fixtures[id]?.[run] ?? []).map((message, index) => ({
      id: MessageId.make(
        message !== undefined && "handoff" in message
          ? "message:mcp:session-1:worktree-continuation:uuid-1"
          : `${id}-${run}-${index}`,
      ),
      runId: run === "earlier" ? RunId.make("run-0") : runId,
      role: "user",
      createdAt: sent,
      updatedAt:
        message !== undefined && ("edited" in message || "refreshed" in message) ? edited : sent,
      ...(message !== undefined && "sender" in message
        ? { createdBy: "agent", senderThreadId: message.sender }
        : message !== undefined && "scheduled" in message
          ? { createdBy: "user", scheduledTaskId: "task-1" }
          : message !== undefined && "wake" in message
            ? {
                createdBy: "agent",
                creationSource: "provider",
                ...("refreshed" in message ? { notification: { summary: "PR updated" } } : {}),
              }
            : message !== undefined && ("client" in message || "handoff" in message)
              ? { createdBy: "agent", creationSource: "mcp" }
              : {
                  createdBy: "user",
                  ...(message !== undefined && "edited" in message ? {} : { context: message }),
                }),
    }));
  const messages = (id: ThreadId) => records(id, "messages");
  return Layer.succeed(ThreadManagement.ThreadManagementService, {
    getThreadShell: (id: ThreadId) => Effect.succeed(shell(id)),
    getThreadRecords: (id: ThreadId, _: unknown, options?: { messageRunIds?: unknown }) =>
      Effect.succeed({
        thread: shell(id),
        runs: [{ id: runId, userMessageId: messages(id)[0]?.id }],
        messages: [
          ...(options?.messageRunIds === undefined ? records(id, "earlier") : []),
          ...messages(id),
        ],
        subagents: Object.entries(fixtures)
          .filter(([, child]) => child.parent === id)
          .map(([child]) => ({ id: NodeId.make("task-1"), runId, childThreadId: child })),
      }),
    getMessagesById: (id: ThreadId) =>
      Effect.succeed(new Map(messages(id).map((message) => [message.id, message]))),
  } as unknown as ThreadManagement.ThreadManagementService["Service"]);
};

const scope = (
  caller: { readonly threadId: ThreadId } | { readonly client: true },
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("env-host"),
  requestNamespace: "thread",
  thread:
    "threadId" in caller
      ? {
          threadId: caller.threadId,
          providerSessionId: "session-1",
          providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        }
      : undefined,
  client:
    "client" in caller
      ? { sessionId: "client-1", label: "Claude Code", access: "full-access" }
      : undefined,
  capabilities: new Set(["orchestration" as const]),
  issuedAt: 0,
});

const markAs = (
  caller: { readonly threadId: ThreadId } | { readonly client: true },
  fixtures: Record<ThreadId, FixtureThread>,
) => {
  const threads = threadsOf(fixtures);
  return requireTeamMarkRightsFork({ teamFork: true }).pipe(
    Effect.match({ onFailure: (error) => error.code, onSuccess: () => "allowed" }),
    Effect.provide(
      Layer.merge(threads, Layer.succeed(McpInvocationContext.McpInvocationContext, scope(caller))),
    ),
  );
};

const asParent = (...messages: FixtureThread["messages"]) =>
  markAs({ threadId: parentId }, { [parentId]: { messages } });

it.effect("an agent marks a team project only for a user who holds sharing rights", () =>
  Effect.gen(function* () {
    expect(yield* asParent(undefined)).toBe("allowed");
    expect(
      yield* asParent(attributed({ collaboratorFork: { name: "Alex", text: "hi", host: true } })),
    ).toBe("allowed");
    expect(yield* asParent(collaborator)).toBe("capability_denied");
    expect(
      yield* asParent(
        attributed({ collaboratorFork: { name: "Jordan", text: "mark it", sentByHost: true } }),
      ),
    ).toBe("capability_denied");
    expect(yield* markAs({ client: true }, {})).toBe("capability_denied");
    // An agent may have written either, and neither records who drove that agent.
    expect(yield* asParent({ scheduled: true })).toBe("capability_denied");
    expect(yield* asParent({ edited: true })).toBe("capability_denied");
  }),
);

it.effect("a collaborator steering the host's run takes the host's rights away", () =>
  Effect.gen(function* () {
    expect(yield* asParent(undefined, collaborator)).toBe("capability_denied");
  }),
);

it.effect("a delegated agent holds the rights of the run that delegated it", () =>
  Effect.gen(function* () {
    const delegated = (parentMessages: FixtureThread["messages"]) =>
      markAs(
        { threadId: childId },
        {
          [parentId]: { messages: parentMessages },
          [childId]: { parent: parentId, messages: [undefined] },
        },
      );
    expect(yield* delegated([undefined])).toBe("allowed");
    expect(yield* delegated([collaborator])).toBe("capability_denied");
    // A follow-up names no run, so the delegating thread's every run must be the host's.
    const followedUp = (
      childMessages: FixtureThread["messages"],
      childEarlier: FixtureThread["earlier"] = [],
    ) =>
      markAs(
        { threadId: childId },
        {
          [parentId]: { messages: [undefined], earlier: [collaborator] },
          [childId]: { parent: parentId, messages: childMessages, earlier: childEarlier },
        },
      );
    expect(yield* followedUp([{ sender: parentId }])).toBe("allowed");
    expect(yield* followedUp([{ sender: parentId }, { sender: parentId }])).toBe(
      "capability_denied",
    );
    // The spawn started an earlier child run; this run's first message is still a follow-up.
    expect(yield* followedUp([{ sender: parentId }], [{ sender: parentId }])).toBe(
      "capability_denied",
    );
  }),
);

it.effect("a guest's run cannot lend the host's rights by sending to the host's thread", () =>
  Effect.gen(function* () {
    const sentFrom = (senderMessages: FixtureThread["messages"]) =>
      markAs(
        { threadId: childId },
        {
          [parentId]: { messages: senderMessages },
          [childId]: { messages: [{ sender: parentId }] },
        },
      );
    expect(yield* sentFrom([undefined])).toBe("allowed");
    expect(
      yield* sentFrom([
        attributed({
          guest: { guestMessageId: GuestMessageId.make("guest-1"), name: "Pat", text: "go" },
        }),
      ]),
    ).toBe("capability_denied");
    expect(yield* sentFrom([collaborator])).toBe("capability_denied");
    // A guest's earlier run can send a follow-up to its own thread.
    const guest = attributed({
      guest: { guestMessageId: GuestMessageId.make("guest-1"), name: "Pat", text: "go" },
    });
    expect(
      yield* markAs(
        { threadId: parentId },
        { [parentId]: { messages: [{ sender: parentId }], earlier: [guest] } },
      ),
    ).toBe("capability_denied");
  }),
);

it.effect("a wake acts for the host only when the host wrote every run of its thread", () =>
  Effect.gen(function* () {
    const wake = (earlier: ReadonlyArray<OrchestrationMessageContext>) =>
      markAs({ threadId: parentId }, { [parentId]: { messages: [{ wake: true }], earlier } });
    expect(yield* wake([])).toBe("allowed");
    expect(yield* wake([collaborator])).toBe("capability_denied");
    // A wake the server rewrote is no queued edit: nobody can edit a notification.
    const refreshed = (earlier: ReadonlyArray<OrchestrationMessageContext>) =>
      markAs(
        { threadId: parentId },
        { [parentId]: { messages: [{ wake: true, refreshed: true }], earlier } },
      );
    expect(yield* refreshed([])).toBe("allowed");
    expect(yield* refreshed([collaborator])).toBe("capability_denied");
    // A threadless client's prompt is no wake: it may route a client's request through the host.
    expect(yield* asParent({ client: true })).toBe("capability_denied");
  }),
);

it.effect("a worktree handoff's continuation keeps the rights of the run that handed off", () =>
  Effect.gen(function* () {
    const continued = (earlier: ReadonlyArray<OrchestrationMessageContext>) =>
      markAs({ threadId: parentId }, { [parentId]: { messages: [{ handoff: true }], earlier } });
    expect(yield* continued([])).toBe("allowed");
    expect(yield* continued([collaborator])).toBe("capability_denied");
  }),
);
