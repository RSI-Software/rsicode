import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { Effect } from "effect";
import {
  CommandId,
  MessageId,
  ThreadId,
  ProjectId,
  withMessageSenderNote,
  type OrchestrationV2ThreadProjection as Projection,
} from "@t3tools/contracts";
import type { ProviderAdapterTurnInput } from "@t3tools/provider-core/server/ProviderAdapter";
import type { OrchestratorV2Shape } from "./fork/apps/server/src/orchestration-v2/Orchestrator.ts";
import type { ThreadManagementServiceShape } from "./fork/apps/server/src/orchestration-v2/ThreadManagementService.ts";
import { selection, type Driver } from "./adapter.ts";
import { toolsFor } from "./provider-tools.ts";
import { simulate, type Turn } from "./scenarios.ts";

export const modes = { runtimeMode: "approval-required", interactionMode: "default" } as const;
export const leadId = ThreadId.make("space:garden:lead");
export const projectId = ProjectId.make("space:garden");
export const key = (...parts: string[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 30);
export const providerDriver = (name: string): Driver =>
  name === "claude" ? "claudeAgent" : name === "codex" ? "codex" : "pi";
export type Lane = {
  id: ThreadId;
  lane: string;
  parentId: ThreadId | null;
  depth: number;
  group: string;
  kind: "lead" | "agent" | "workflow";
  p: Projection;
};
export type Trace = {
  fromId: string;
  toId: string;
  from: string;
  to: string;
  tool: string;
  detail: string;
  runId: string;
  delivery?: string;
};
type Dependencies = {
  v2: OrchestratorV2Shape;
  management: ThreadManagementServiceShape;
  tree: () => Promise<Lane[]>;
  read: (id: ThreadId) => Promise<Projection>;
  record: (entry: Trace) => Promise<void>;
  dir: string;
  live: boolean;
  capture: (turn: Turn, run: () => Promise<string>) => Promise<string>;
};

const laneName = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z][a-z0-9_-]{0,31}$/)
  .refine((s) => !["lead", "root", "workflow", "pi"].includes(s));
const run = Effect.runPromise;
export const makeExecutor =
  ({ v2, management, tree, read, record, dir, live, capture }: Dependencies) =>
  async (driver: Driver, turn: ProviderAdapterTurnInput, signal: AbortSignal) => {
    const { threadId, runId, rootNodeId } = turn;
    const lanes = await tree();
    const self = lanes.find((x) => x.id === threadId);
    if (!self) throw Error("Thread outside this Space");
    const { lane, parentId, depth, p, group, kind } = self;
    const owner = p.runs.find((r) => r.id === runId);
    const msg = p.messages.find((m) => m.id === owner?.userMessageId);
    if (!msg) throw Error("Missing V2 request");
    const sender =
      msg.senderThreadId === parentId
        ? undefined
        : lanes.find((t) => t.id === msg.senderThreadId)?.lane;
    const wake = !!msg.delegatedCompletion;
    const delegated = !!parentId && !sender && !wake && turn.runOrdinal === 1;
    const canDelegate =
      !wake && !sender && depth < 2 && kind !== "workflow" && (kind === "lead" || delegated);
    const canSend =
      kind === "agent" &&
      depth === 1 &&
      !wake &&
      (!sender ||
        !lanes.some(
          (t) =>
            t.id === msg.senderThreadId && t.p.messages.some((m) => m.senderThreadId === threadId),
        ));
    const prior =
      driver === "pi"
        ? []
        : p.turnItems
            .filter(
              (item) =>
                item.runId !== runId &&
                (item.type === "user_message" || item.type === "assistant_message"),
            )
            .slice(-6);
    const text = wake
      ? "Worker completion. Summarise only this result. No actions.\n" + msg.text
      : sender
        ? "Incoming peer message from lane " + sender + ". " + withMessageSenderNote(msg, msg.text)
        : msg.text;
    const brief = prior.length
      ? "Earlier messages (context only):\n" +
        prior
          .map((item) => ("text" in item ? item.text : ""))
          .join("\n")
          .slice(-4000) +
        "\nCurrent request: " +
        text
      : text;
    const server = new McpServer({ name: "t3-code", version: "2" });
    const client = new Client({ name: driver, version: "2" });
    const log = (tool: string, to: string, toId: string, detail: string, delivery?: string) =>
      record({ from: lane, fromId: threadId, to, toId, tool, detail, runId, delivery });
    const taskKey = (name: string) => CommandId.make("task:" + key(runId, name));
    const targetFor = async (name: string, peer: boolean) => {
      const candidates = (await tree()).filter(
        (t) => t.kind === "agent" && t.id !== threadId && (t.lane === name || t.id === name),
      );
      const target = candidates.findLast((t) =>
        kind === "lead"
          ? !peer
          : t.group === group && (t.parentId === parentId || (!peer && t.parentId === threadId)),
      );
      if (!target) throw Error("No matching lane in this delegation");
      return target;
    };
    const sent = new Set<string>();
    const handle = async (name: string, args: Record<string, unknown>) => {
      signal.throwIfAborted();
      const active = (await read(threadId)).runs.find((r) => r.id === runId);
      if (
        active?.activeAttemptId !== turn.attemptId ||
        !["starting", "running"].includes(active.status)
      )
        throw Error("Turn no longer active");
      if (name === "delegate_task" && canDelegate) {
        const label = laneName.parse(args.lane);
        const task = String(args.task);
        const child = providerDriver(String(args.provider));
        const sibling = (await read(threadId)).subagents.filter((t) => t.runId === runId);
        const previous = sibling.find((t) => t.title === label);
        if (previous) {
          if (previous.prompt !== task || previous.providerInstanceId !== child)
            throw Error("Lane name in use");
          return { threadId: previous.childThreadId, taskId: previous.id, duplicate: true };
        }
        if (sibling.length >= 4) throw Error("Local run fan-out limit");
        await run(
          v2.dispatch({
            type: "delegated_task.request",
            commandId: taskKey(label),
            parentThreadId: threadId,
            parentRunId: runId,
            parentNodeId: rootNodeId,
            task,
            title: label,
            modelSelection: selection(child),
            ...modes,
            completionWake: "always",
            createdBy: "agent",
            creationSource: "mcp",
          }),
        );
        const opened = (await read(threadId)).subagents.find(
          (t) => t.runId === runId && t.title === label,
        );
        if (!opened?.childThreadId) throw Error("No V2 child");
        await log(name, label, opened.childThreadId, task);
        return { threadId: opened.childThreadId, taskId: opened.id, lane: label };
      }
      if (name === "t3_thread_read" && kind !== "workflow") {
        const target = await targetFor(String(args.threadId), false);
        await log(name, target.lane, target.id, target.p.thread.title);
        return {
          threadId: target.id,
          status: target.p.runs.at(-1)?.status,
          answers: target.p.turnItems
            .filter((t) => t.type === "assistant_message")
            .map((t) => t.text),
        };
      }
      if (name === "t3_thread_send") {
        const body = String(args.text);
        if (args.target === undefined && driver !== "pi") {
          const parent = lanes.find((t) => t.id === parentId);
          await log(
            name,
            parent?.lane ?? "workflow output",
            parent?.id ?? threadId,
            body,
            "report",
          );
          return { accepted: true, parentThreadId: parentId };
        }
        if (canSend && args.target) {
          const target = await targetFor(String(args.target), true);
          if (sent.has(target.id)) throw Error("Already contacted this peer in this turn");
          sent.add(target.id);
          const ref = key("peer", runId, target.id);
          const receipt = await run(
            management.sendToThread({
              projectId,
              commandId: CommandId.make("send:" + ref),
              messageId: MessageId.make("peer:" + ref),
              threadId: target.id,
              senderThreadId: threadId,
              text: body,
              attachments: [],
              mode: "queue",
              createdBy: "agent",
              creationSource: "mcp",
            }),
          );
          await log(name, target.lane, target.id, body, receipt.delivery);
          return { threadId: target.id, runId: receipt.run.id, delivery: receipt.delivery };
        }
      }
      throw Error("Not allowed for this turn");
    };
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args }, undefined, { signal });
      const first = z
        .array(z.object({ type: z.literal("text"), text: z.string() }))
        .parse(result.content)[0];
      if (!first || result.isError) throw Error(first?.text ?? "MCP call failed");
      return first.text;
    };
    const input = {
      driver,
      lane,
      threadId,
      requestId: runId,
      dir,
      text,
      canRead: kind !== "workflow",
      canSend,
      canDelegate,
      signal,
      call,
      wake,
      sender,
    };
    for (const tool of toolsFor(input, driver !== "pi")) {
      const { name, description, inputSchema } = tool;
      server.registerTool(
        name,
        { description, inputSchema },
        async (args: Record<string, unknown>) => ({
          content: [{ type: "text" as const, text: JSON.stringify(await handle(name, args)) }],
        }),
      );
    }
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    await client.connect(b);
    try {
      return await capture(input, async () => {
        if (!live) {
          const answer = await simulate(input);
          if (driver !== "pi") await input.call("t3_thread_send", { text: answer });
          return answer;
        }
        if (driver === "pi") return (await import("./lead.ts")).lead(input);
        return (await import("./workers.ts")).worker({
          ...input,
          text: brief,
          provider: driver === "claudeAgent" ? "claude" : "codex",
          dir: dir + "/jobs",
        });
      });
    } finally {
      await client.close();
      await server.close();
    }
  };
