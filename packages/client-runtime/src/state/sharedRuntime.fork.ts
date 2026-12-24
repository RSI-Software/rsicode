import {
  OrchestrationV2ThreadStreamItem,
  orchestrationV2SubagentDisplayStatus,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import * as Schema from "effect/Schema";

import { threadRuntimeIsActive } from "./models.ts";
import { deriveThreadRuntime } from "./threadExecution.ts";
import { applyThreadStreamItem, initialThreadStreamState } from "./threadStream.ts";
import { selectLatestSubagentsByChildThread } from "./threadRelationships.ts";

export interface ThreadScope {
  readonly scopeId: string;
  readonly projectId: string;
  readonly threadId: string;
}

export interface ThreadFrame extends ThreadScope {
  /** Previous delivered cursor, not sequence minus one. V2 filters and coalesces events. */
  readonly afterSequence: number | null;
  readonly item: unknown;
}

export interface ThreadView {
  readonly id: string;
  readonly projectId: string;
  readonly parentThreadId: string | null;
  readonly title: string;
  readonly providerInstanceId: string;
  readonly status: string;
  readonly busy: boolean;
  readonly messages: ReadonlyArray<{
    readonly id: string;
    readonly role: "assistant" | "user" | "agent" | "system";
    readonly senderThreadId: string | null;
    readonly text: string;
    readonly streaming: boolean;
  }>;
  readonly subagents: ReadonlyArray<{
    readonly id: string;
    readonly childThreadId: string | null;
    readonly title: string | null;
    readonly providerInstanceId: string;
    readonly status: string;
  }>;
}

export interface ThreadRead {
  readonly sequence: number;
  readonly needsSnapshot: boolean;
  readonly thread: ThreadView | null;
}

const decode = Schema.decodeUnknownSync(Schema.toCodecJson(OrchestrationV2ThreadStreamItem));

type Message = ThreadView["messages"][number];
function summarize(
  projection: OrchestrationV2ThreadProjection,
  cache: WeakMap<object, Message>,
): ThreadView {
  const { thread } = projection;
  const runtime = deriveThreadRuntime(projection);
  const rolledBack = new Set(
    projection.runs.filter((run) => run.status === "rolled_back").map((run) => run.id),
  );
  const tasks = projection.subagents.filter((task) => !task.runId || !rolledBack.has(task.runId));
  const latest = selectLatestSubagentsByChildThread(tasks);
  const messages: Message[] = [];
  for (const { item } of projection.visibleTurnItems) {
    if (item.type !== "assistant_message" && item.type !== "user_message") continue;
    const message = cache.get(item) ?? {
      id: item.messageId,
      role: item.type === "assistant_message" ? "assistant" : item.createdBy,
      senderThreadId: item.type === "user_message" ? (item.senderThreadId ?? null) : null,
      text: item.text,
      streaming: item.type === "assistant_message" && item.streaming,
    };
    cache.set(item, message);
    messages.push(message);
  }
  return {
    id: thread.id,
    projectId: thread.projectId,
    parentThreadId: thread.lineage.parentThreadId,
    title: thread.title,
    providerInstanceId: thread.providerInstanceId,
    status: runtime?.status ?? "idle",
    busy: threadRuntimeIsActive(runtime) || runtime?.status === "queued",
    messages,
    subagents: tasks
      .filter((task) => !task.childThreadId || latest.get(task.childThreadId) === task)
      .map((task) => ({
        id: task.id,
        childThreadId: task.childThreadId,
        title: task.title,
        providerInstanceId: task.providerInstanceId,
        status: orchestrationV2SubagentDisplayStatus(task),
      })),
  };
}

export function createThreadReader({
  scopeId,
  projectId,
  threadId,
}: ThreadScope): (frame: ThreadFrame) => ThreadRead {
  if (!scopeId || !projectId || !threadId) throw new Error("Missing thread scope");
  const cache = new WeakMap<object, Message>();
  let state = initialThreadStreamState;
  let result: ThreadRead = { sequence: 0, needsSnapshot: true, thread: null };
  let requiredSequence = 0;
  function resync(sequence: number) {
    requiredSequence = Math.max(requiredSequence, sequence);
    if (!result.needsSnapshot) result = { ...result, needsSnapshot: true };
    return result;
  }
  return (frame: ThreadFrame): ThreadRead => {
    if (frame.scopeId !== scopeId || frame.projectId !== projectId || frame.threadId !== threadId) {
      throw new Error("Thread scope mismatch");
    }
    const item = decode(frame.item);
    if (item.kind === "synchronized") return result;
    if (item.kind === "snapshot") {
      if (item.snapshotSequence < requiredSequence) return result;
    } else {
      if (item.kind === "event") {
        const { event } = item;
        if (
          event.threadId !== threadId ||
          ("threadId" in event.payload && event.payload.threadId !== threadId)
        ) {
          throw new Error("Thread event mismatch");
        }
      }
      if (item.sequence <= state.sequence) return result;
      if (result.needsSnapshot || frame.afterSequence !== state.sequence) {
        return resync(item.sequence);
      }
    }
    const next = applyThreadStreamItem(state, item);
    if (item.kind === "text-delta" && next === state) return resync(item.sequence);
    const { projection } = next;
    if (projection?.thread.id !== threadId || projection.thread.projectId !== projectId) {
      throw new Error("Thread projection mismatch");
    }
    const thread = projection === state.projection ? result.thread : summarize(projection, cache);
    state = next;
    requiredSequence = state.sequence;
    result = { sequence: state.sequence, needsSnapshot: false, thread };
    return result;
  };
}
