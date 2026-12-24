import {
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  OrchestrationV2ThreadStreamItem,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { v2MessageRow, v2Now, v2Projection, v2ThreadId } from "./orchestrationV2TestFixtures.ts";
import { createThreadReader } from "./sharedRuntime.fork.ts";

const scope = { scopeId: "one", projectId: v2Projection.thread.projectId, threadId: v2ThreadId };
const encode = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2ThreadStreamItem));
const frame = (afterSequence: number | null, item: OrchestrationV2ThreadStreamItem) => ({
  ...scope,
  afterSequence,
  item: JSON.parse(JSON.stringify(encode(item))),
});
const row = v2MessageRow("Hi", 1);
if (row.item.type !== "user_message") throw new Error("Expected message");
const question = row.item;
const reply: OrchestrationV2TurnItem = {
  ...question,
  type: "assistant_message",
  messageId: MessageId.make("reply"),
  status: "running",
  completedAt: null,
  text: "Hi",
  streaming: true,
};
const projection = {
  ...v2Projection,
  turnItems: [reply],
  visibleTurnItems: [{ ...row, item: reply }],
};
const snapshot = (snapshotSequence: number, value: OrchestrationV2ThreadProjection = projection) =>
  frame(null, { kind: "snapshot", snapshotSequence, projection: value });
const delta = (after: number, sequence: number, offset = 2) =>
  frame(after, {
    kind: "text-delta",
    sequence,
    id: reply.id,
    target: "turn-item",
    offset,
    chunk: "!",
    occurredAt: v2Now,
    done: true,
  });

describe("shared thread reader", () => {
  it("applies sparse V2 updates once and requires a fresh snapshot after a missing frame", () => {
    const read = createThreadReader(scope);
    const seed = read(snapshot(3));
    const update = read(delta(3, 8));
    expect(seed.thread?.messages[0]).toMatchObject({ text: "Hi", streaming: true });
    expect(update.thread?.messages[0]).toMatchObject({ text: "Hi!", streaming: false });
    expect(read(delta(3, 8))).toBe(update);
    expect(read(snapshot(3))).toBe(update);
    const gap = read(delta(9, 10, 3));
    expect(gap).toEqual({ ...update, needsSnapshot: true });
    expect(read(frame(10, { kind: "synchronized" }))).toBe(gap);
    expect(read(snapshot(9))).toBe(gap);
    expect(read(snapshot(10))).toMatchObject({ sequence: 10, needsSnapshot: false });
    expect(read(delta(10, 15, 77))).toMatchObject({ sequence: 10, needsSnapshot: true });
  });

  it("rejects other scopes and misrouted data without moving the cursor", () => {
    const read = createThreadReader(scope);
    const seed = read(snapshot(3));
    expect(() => read({ ...delta(3, 4), scopeId: "two" })).toThrow(/scope/);
    expect(() =>
      read(
        snapshot(5, {
          ...projection,
          thread: { ...projection.thread, projectId: ProjectId.make("other") },
        }),
      ),
    ).toThrow(/projection/);
    expect(() =>
      read(
        frame(3, {
          kind: "event",
          sequence: 6,
          event: {
            type: "thread.metadata-updated",
            id: EventId.make("meta"),
            threadId: ThreadId.make("other"),
            occurredAt: v2Now,
            payload: v2Projection.thread,
          },
        }),
      ),
    ).toThrow(/event/);
    expect(read(frame(3, { kind: "synchronized" }))).toBe(seed);
    expect(read(delta(3, 4)).sequence).toBe(4);
  });

  it("keeps the intercom sender distinct from the delegated child during a run", () => {
    const read = createThreadReader(scope);
    const senderThreadId = ThreadId.make("sender");
    const item = { ...question, createdBy: "agent" as const, senderThreadId };
    const runId = RunId.make("turn");
    const before = read(
      snapshot(1, {
        ...v2Projection,
        turnItems: [item],
        visibleTurnItems: [{ ...row, item }],
        runs: [
          {
            id: runId,
            threadId: v2ThreadId,
            ordinal: 1,
            providerInstanceId: v2Projection.thread.providerInstanceId,
            modelSelection: v2Projection.thread.modelSelection,
            providerThreadId: null,
            userMessageId: item.messageId,
            rootNodeId: null,
            activeAttemptId: null,
            status: "running",
            requestedAt: v2Now,
            startedAt: v2Now,
            completedAt: null,
            checkpointId: null,
            contextHandoffId: null,
          },
        ],
      }),
    );
    const result = read(
      frame(1, {
        kind: "event",
        sequence: 3,
        event: {
          id: EventId.make("spawned"),
          threadId: v2ThreadId,
          type: "subagent.updated",
          occurredAt: v2Now,
          payload: {
            id: NodeId.make("node"),
            threadId: v2ThreadId,
            runId,
            parentNodeId: NodeId.make("root"),
            origin: "app_owned",
            createdBy: "agent",
            driver: ProviderDriverKind.make("claudeAgent"),
            providerInstanceId: ProviderInstanceId.make("claudeAgent"),
            providerThreadId: null,
            childThreadId: ThreadId.make("child"),
            nativeTaskRef: null,
            prompt: "review",
            title: "Review",
            model: null,
            status: "running",
            result: null,
            startedAt: v2Now,
            completedAt: null,
            updatedAt: v2Now,
          },
        },
      }),
    );
    expect(result.thread?.messages[0]).toBe(before.thread?.messages[0]);
    expect(result.thread).toMatchObject({
      busy: true,
      status: "running",
      messages: [{ senderThreadId, role: "agent", text: "Hi" }],
      subagents: [{ childThreadId: "child", providerInstanceId: "claudeAgent", status: "running" }],
    });
  });
});
