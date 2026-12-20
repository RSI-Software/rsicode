import { strict as assert } from "node:assert";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "./node_modules/rsi-source/apps/rsi-agent/node_modules/@earendil-works/pi-ai/dist/index.js";
import { lead } from "./lead.ts";

test("Pi Durable reopens the lead, deduplicates its V2 run, and isolates its child", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "rsibot-pi-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const faux = fauxProvider({ tokensPerSecond: 1e6 });
  const models = createModels();
  models.setProvider(faux.provider);
  const use = { model: faux.getModel(), models };
  const calls: unknown[] = [];
  const ask = (lane: string, requestId: string, text: string) =>
    lead(
      {
        lane,
        threadId: "thread:" + lane,
        requestId,
        text,
        dir,
        signal: AbortSignal.timeout(15000),
        canDelegate: lane === "lead",
        canSend: lane !== "lead",
        async call(name, args) {
          calls.push([lane, name, args]);
          return JSON.stringify({ threadId: args.lane ?? args.threadId, ok: true });
        },
      },
      use,
    );
  const invoke = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
    fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
  const editor = { provider: "claude", lane: "editor", task: "Choose a name" };
  const review = { provider: "codex", lane: "review", task: "Check the name" };
  faux.setResponses([
    invoke("delegate_task", editor),
    invoke("delegate_task", review),
    fauxAssistantMessage("Launched"),
    (context) =>
      fauxAssistantMessage(
        JSON.stringify(context.messages).includes("kakapo") ? "leaked" : "private",
      ),
    invoke("t3_thread_send", { target: "editor", text: "Report" }),
    fauxAssistantMessage("Sent"),
    invoke("t3_thread_read", { threadId: "editor" }),
    (context) =>
      fauxAssistantMessage(
        JSON.stringify(context.messages).includes("kakapo") ? "remembered" : "forgot",
      ),
  ]);
  const launch = () => ask("lead", "first", "Remember kakapo. Launch workers.");
  assert.equal(await launch(), "Launched");
  assert.equal(await launch(), "Launched");
  assert.equal(await ask("scout", "first", "Check scope"), "private");
  assert.equal(await ask("scout", "second", "Report to editor"), "Sent");
  assert.equal(await ask("lead", "second", "Read editor and check recall"), "remembered");
  assert.deepEqual(calls, [
    ["lead", "delegate_task", editor],
    ["lead", "delegate_task", review],
    ["scout", "t3_thread_send", { target: "editor", text: "Report" }],
    ["lead", "t3_thread_read", { threadId: "editor" }],
  ]);
});
