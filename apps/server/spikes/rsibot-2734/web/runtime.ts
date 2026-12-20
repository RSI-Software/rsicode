import { OrchestrationV2ThreadProjectionJson } from "@t3tools/contracts";
import {
  applyThreadStreamItem,
  initialThreadStreamState,
} from "@t3tools/client-runtime/state/thread-stream";
import {
  deriveThreadActivityRun,
  deriveThreadRuntime,
} from "@t3tools/client-runtime/state/thread-execution";
import { deriveThreadTurnSubagents } from "@t3tools/client-runtime/state/thread-subagents";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import { decodeUnknownSync } from "effect/Schema";

type ThreadWire = {
  id: string;
  title: string;
  provider: "pi" | "claude" | "codex";
  status: string;
  lane: string;
  depth: number;
  parentId: string | null;
  kind: "lead" | "agent" | "workflow";
  projection: unknown;
};

export type SpaceWire = {
  space: string;
  mode: "simulation" | "live";
  sample: string;
  exampleEvent: { deliveryId: string };
  secondEvent?: { deliveryId: string };
  workflows: Array<{
    id: string;
    deliveryId: string;
    threadId: string | null;
    title: string;
    status: string;
  }>;
  leadId: string;
  sequence: number;
  activity: Array<{
    from: string;
    to: string;
    tool: string;
    detail: string;
    fromId?: string;
    toId?: string;
    delivery?: string;
  }>;
  threads: ThreadWire[];
};

const decode = decodeUnknownSync(OrchestrationV2ThreadProjectionJson);
function project(input: unknown, sequence: number) {
  const { projection } = applyThreadStreamItem(initialThreadStreamState, {
    kind: "snapshot",
    snapshotSequence: sequence,
    projection: decode(input),
  });
  if (!projection) throw Error("Missing thread");
  const run = deriveThreadActivityRun(projection);
  const runtime = deriveThreadRuntime(projection);
  const children = deriveThreadTurnSubagents(projection);
  const messages = projection.visibleTurnItems
    .map((row) => row.item)
    .filter((item) => item.type === "assistant_message" || item.type === "user_message");
  return { projection, run, runtime, children, messages };
}

type View = ReturnType<typeof project>;
export type Thread = Omit<ThreadWire, "projection"> &
  View & { label: string; group: string; busy: boolean };
const names = { pi: "Pi Durable", claude: "Claude", codex: "Codex" };
export function createReader() {
  const cache = new Map<string, { raw: string; view: View }>();
  return (data: SpaceWire) => {
    const byId = new Map<string, Thread>();
    const children = new Map<string | null, Thread[]>();
    const labels = new Map<string, number>();
    for (const row of data.threads) {
      const raw = JSON.stringify(row.projection);
      const hit = cache.get(row.id);
      const view = hit?.raw === raw ? hit.view : project(row.projection, data.sequence);
      if (view.projection.thread.id !== row.id) throw Error("Thread ID mismatch");
      cache.set(row.id, { raw, view });
      const status = view.run?.status ?? row.status;
      const title =
        row.kind === "lead" ? "Space lead" : row.kind === "workflow" ? row.title : row.lane;
      const occurrence = (labels.get(title) ?? 0) + 1;
      labels.set(title, occurrence);
      const label =
        title.charAt(0).toUpperCase() + title.slice(1) + (occurrence > 1 ? " " + occurrence : "");
      const thread: Thread = {
        ...row,
        ...view,
        status,
        label,
        group: "",
        busy: threadRuntimeIsActive(view.runtime) || status === "queued",
      };
      byId.set(row.id, thread);
      const group = children.get(row.parentId) ?? [];
      group.push(thread);
      children.set(row.parentId, group);
    }
    for (const id of cache.keys()) if (!byId.has(id)) cache.delete(id);
    const threads: Thread[] = [];
    const visit = (thread: Thread, group: string) => {
      thread.group = group;
      threads.push(thread);
      for (const child of children.get(thread.id) ?? []) visit(child, group);
    };
    const lead = byId.get(data.leadId);
    if (!lead) throw Error("Missing lead");
    visit(lead, "Space threads");
    for (const thread of children.get(null) ?? []) if (thread !== lead) visit(thread, "Workflows");
    return { ...data, threads, lead, byId, children };
  };
}
export type Space = ReturnType<ReturnType<typeof createReader>>;
export const caption = (thread: Thread) => thread.label + " · " + names[thread.provider];

export function speaker(space: Space, thread: Thread, message: Thread["messages"][number]) {
  if (message.type === "assistant_message") return thread.label;
  if (message.senderThreadId) return space.byId.get(message.senderThreadId)?.label ?? "Peer";
  if (thread.kind === "workflow") return "Workflow event";
  if (thread.projection.messages.find((m) => m.id === message.messageId)?.delegatedCompletion)
    return "Worker report";
  if (message.createdBy === "user") return "You";
  return (thread.parentId && space.byId.get(thread.parentId)?.label) || "Intercom";
}
