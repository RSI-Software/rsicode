import assert from "node:assert/strict";
import test from "node:test";
import { OrchestrationV2ThreadProjectionJson, ThreadId } from "@t3tools/contracts";
import { encodeSync } from "effect/Schema";
import {
  v2Projection,
  v2MessageRow,
} from "../../../../../packages/client-runtime/src/state/orchestrationV2TestFixtures.ts";
import { createReader, speaker, type SpaceWire } from "./runtime.ts";

const encode = encodeSync(OrchestrationV2ThreadProjectionJson);
function row(
  id: string,
  parentId: string | null,
  lane = id,
  text?: string,
  sender?: string,
): SpaceWire["threads"][number] {
  const threadId = ThreadId.make(id);
  const { item, ...message } = v2MessageRow("message-" + id, 1);
  if (item.type !== "user_message") throw Error("Missing user fixture");
  const visibleTurnItems = text
    ? [
        {
          ...message,
          sourceThreadId: threadId,
          item: {
            ...item,
            text,
            threadId,
            ...(sender
              ? { senderThreadId: ThreadId.make(sender), createdBy: "agent" as const }
              : {}),
          },
        },
      ]
    : [];
  return {
    id,
    title: lane,
    lane,
    status: "idle",
    parentId,
    depth: parentId ? (parentId === "lead" ? 1 : 2) : 0,
    provider: id === "lead" ? "pi" : "codex",
    kind: parentId ? "agent" : id === "lead" ? "lead" : "workflow",
    projection: encode({
      ...v2Projection,
      thread: { ...v2Projection.thread, id: threadId },
      visibleTurnItems,
    }),
  };
}
const base: SpaceWire = {
  space: "Garden",
  leadId: "lead",
  mode: "simulation",
  sample: "",
  exampleEvent: { deliveryId: "garden" },
  threads: [row("lead", null)],
  workflows: [],
  activity: [],
  sequence: 1,
};

test("groups a nested lane with its own parent and separates workflow runs", () => {
  const space = createReader()({
    ...base,
    threads: [
      row("run", null),
      row("child", "editor"),
      row("editor", "lead"),
      row("peer", "lead"),
      ...base.threads,
    ],
  });
  assert.deepEqual(
    space.threads.map((t) => t.id),
    ["lead", "editor", "child", "peer", "run"],
  );
  assert.equal(space.threads.at(-1)?.group, "Workflows");
  assert.equal(space.threads[2].group, "Space threads");
});

test("attributes an incoming message by ID even with repeated lane names", () => {
  const space = createReader()({
    ...base,
    threads: [
      ...base.threads,
      row("a", "lead", "review"),
      row("b", "lead", "review"),
      row("editor", "lead", "editor", "Approved", "b"),
    ],
  });
  const editor = space.byId.get("editor")!;
  assert.equal(speaker(space, editor, editor.messages[0]), "Review 2");
  assert.notEqual(space.byId.get("a")?.label, space.byId.get("b")?.label);
});

test("retains unchanged messages on activity but accepts edits with the same timestamp", () => {
  const read = createReader();
  const first = read({ ...base, threads: [row("lead", null, "lead", "One")] });
  const next = read({
    ...base,
    threads: [row("lead", null, "lead", "One")],
    sequence: 2,
    activity: [{ from: "lead", to: "a", tool: "delegate_task", detail: "review" }],
  });
  assert.equal(first.lead.messages, next.lead.messages);
  assert.equal(next.activity.length, 1);
  const changed = read({ ...base, threads: [row("lead", null, "lead", "Two")], sequence: 3 });
  assert.equal(changed.lead.messages[0].id, first.lead.messages[0].id);
  assert.equal(changed.lead.messages[0].text, "Two");
  assert.equal(first.lead.messages[0].text, "One");
});

test("rejects projections bound to another lane", () => {
  assert.throws(
    () => createReader()({ ...base, threads: [{ ...row("other", null), id: "lead" }] }),
    /Thread ID mismatch/,
  );
});
