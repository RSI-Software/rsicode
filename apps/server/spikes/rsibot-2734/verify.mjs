import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createServer } from "node:net";

const lane = (s, l) => s.threads.find((t) => t.lane === l);
const answers = (t) =>
  t.projection.turnItems.filter((i) => i.type === "assistant_message").map((i) => i.text);
const idle = (s) =>
  s.threads.every(
    (t) =>
      ["failed", "completed", "interrupted", "cancelled"].includes(t.status) &&
      t.projection.runs.every((r) =>
        ["failed", "completed", "interrupted", "cancelled"].includes(r.status),
      ),
  );
export function verifyGraph(s) {
  const lead = lane(s, "lead"),
    editor = lane(s, "editor"),
    review = lane(s, "review"),
    scout = lane(s, "scout");
  assert.equal(s.threads.filter((t) => t.kind !== "workflow").length, 4);
  assert.deepEqual(
    [lead.provider, editor.provider, review.provider, scout.provider],
    ["pi", "claude", "codex", "pi"],
  );
  for (const [parent, child] of [
    [lead, editor],
    [lead, review],
    [editor, scout],
  ]) {
    assert.equal(child.projection.thread.lineage.parentThreadId, parent.id);
    const call = s.activity.find(
      (a) => a.fromId === parent.id && a.toId === child.id && a.tool === "delegate_task",
    );
    assert.equal(child.projection.messages[0].text, call.detail);
    const task = parent.projection.subagents.find((t) => t.childThreadId === child.id);
    assert.equal(task.completionDelivery?.state, "delivered");
    assert(
      parent.projection.contextTransfers.some(
        (t) => t.type === "subagent_result" && t.sourceThreadId === child.id,
      ),
    );
    assert(
      parent.projection.messages.some((m) => m.delegatedCompletion?.taskIds.includes(task.id)),
    );
    assert(child.projection.runs.every((r) => r.status === "completed"));
  }
  for (const [from, to] of [
    [editor, review],
    [review, editor],
  ]) {
    const relay = s.activity.filter(
      (a) => a.fromId === from.id && a.toId === to.id && a.tool === "t3_thread_send",
    );
    assert.equal(relay.length, 1);
    const messages = to.projection.messages.filter((m) => m.senderThreadId === from.id);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].text, relay[0].detail);
    const run = to.projection.runs.find((r) => r.userMessageId === messages[0].id);
    assert.equal(run.status, "completed");
    assert(
      to.projection.turnItems.some(
        (i) => i.runId === run.id && i.type === "assistant_message" && i.text.trim(),
      ),
    );
  }
}
export function verifyWorkflows(s) {
  assert.equal(s.workflows.length, 2);
  for (const [event, provider] of [
    [s.exampleEvent, "claude"],
    [s.secondEvent, "codex"],
  ]) {
    const receipt = s.workflows.find((w) => w.deliveryId === event.deliveryId);
    const thread = s.threads.find((t) => t.id === receipt.threadId);
    assert.equal(thread.provider, provider);
    assert.equal(thread.kind, "workflow");
    assert.equal(thread.parentId, null);
    assert.equal(thread.projection.runs.length, 1);
    assert.equal(thread.status, "completed");
    assert.equal(answers(thread).length, 1);
    assert.equal(
      s.activity.filter((a) => a.fromId === thread.id && a.toId !== thread.id).length,
      0,
    );
  }
}
async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), "space-v2-"));
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  probe.close();
  const url = "http://127.0.0.1:" + port + "/api/";
  let proc,
    output = "";
  async function stop(signal = "SIGTERM") {
    if (proc && proc.exitCode === null && !proc.signalCode) {
      const done = once(proc, "exit");
      proc.kill(signal);
      await done;
    }
  }
  t.after(async () => {
    await stop();
    await rm(root, { recursive: true, force: true });
  });
  async function state() {
    return (await fetch(url + "state")).json();
  }
  async function wait(check, timeout = 60000) {
    let s;
    for (const end = Date.now() + timeout; Date.now() < end;) {
      s = await state();
      if (check(s)) return s;
      await delay(65);
    }
    console.error(output.slice(-3000));
    throw Error(
      JSON.stringify(
        s.threads.map((t) => [t.lane, t.status, t.projection.runs.map((r) => r.status)]),
      ) +
        " " +
        output.slice(-900),
    );
  }
  async function start(options = {}) {
    await stop();
    proc = spawn(process.execPath, ["space.ts"], {
      env: {
        ...process.env,
        INFERENCE: "simulation",
        FAST_TESTS: "1",
        PORT: String(port),
        SPACE_DIR: root,
        RECORD: "",
        REPLAY: "",
        CRASH_AFTER_ACCEPT: "",
        ...options,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    output = "";
    for (const stream of [proc.stdout, proc.stderr])
      stream.on("data", (chunk) => (output += chunk));
    for (let i = 0; i < 1000; i++) {
      if (output.includes("Listening " + port)) return state();
      if (proc.exitCode !== null || proc.signalCode) break;
      await delay(75);
    }
    throw Error(output.slice(-1300));
  }
  const post = async (path, data, status = 200) => {
    const res = await fetch(url + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(data),
    });
    const result = await res.json();
    assert.equal(res.status, status, JSON.stringify(result) + " " + output.slice(-650));
    return result;
  };
  const ask = (text, requestId, status) =>
    post("send", { threadId: "space:garden:lead", text, requestId }, status);
  return { root, post, start, ask, wait, state, stop };
}
if (import.meta.main) {
  test("V2 • nested spawn, queued peer, reply, completions, restart, read-back and replay", async (t) => {
    const { root, start, ask, wait, post } = await setup(t);
    const tape = join(root, "record.jsonl");
    const { sample } = await start({ RECORD: tape });
    const [a, b] = await Promise.all([ask(sample, "one"), ask(sample, "one")]);
    assert.equal(a.messageId, b.messageId);
    await ask("changed", "one", 409);
    await post("send", { threadId: "outside", text: "hi" }, 403);
    const ready = (s) =>
      s.threads.length === 4 &&
      idle(s) &&
      answers(lane(s, "editor")).length === 3 &&
      lane(s, "lead").projection.subagents.every(
        (t) => t.completionDelivery?.state === "delivered",
      );
    const s = await wait(ready);
    verifyGraph(s);
    assert.equal(
      s.activity.find((a) => a.from === "editor" && a.to === "review").delivery,
      "queued",
    );
    const restored = await start();
    assert.deepEqual(
      restored.threads.map((t) => t.projection.messages),
      s.threads.map((t) => t.projection.messages),
    );
    assert.deepEqual(restored.activity, s.activity);
    await ask("[read back]");
    const read = await wait(
      (s) => idle(s) && s.activity.filter((a) => a.tool === "t3_thread_read").length === 2,
    );
    assert.match(answers(lane(read, "lead")).at(-1), /Sent the verdict/);
    await start({ REPLAY: tape, SPACE_DIR: join(root, "replay") });
    await ask(sample, "one");
    verifyGraph(await wait(ready));
  });
  test("V2 • concurrent same-provider children, duplicate launch, failure, group isolation, stop tree", async (t) => {
    const { start, ask, wait, post } = await setup(t);
    const { sample, leadId } = await start();
    for (const [text, name] of [
      ["[twins]", "beta"],
      ["[repeat]", "once"],
      ["[failed child]", "broken"],
      [sample, "scout"],
      ["[unsafe peer]", "intruder"],
    ]) {
      await ask(text);
      const s = await wait(
        (s) =>
          lane(s, name) &&
          idle(s) &&
          s.threads.every((r) =>
            r.projection.subagents.every((a) => a.completionDelivery?.state === "delivered"),
          ),
      );
      if (name === "beta") assert.notEqual(lane(s, "alpha").id, lane(s, "beta").id);
      if (name === "once") assert.equal(s.activity.filter((a) => a.to === "once").length, 1);
      if (["broken", "intruder"].includes(name)) assert.equal(lane(s, name).status, "failed");
      if (name === "intruder")
        assert(!lane(s, "review").projection.messages.some((m) => m.text === "Wrong group"));
    }
    const both = await Promise.allSettled([ask("request A", "race"), ask("request B", "race")]);
    assert.equal(both.filter((r) => r.status === "fulfilled").length, 1);
    const conflict = both.find((r) => r.status === "rejected");
    assert.equal(conflict.reason.actual, 409);
    const resolved = await wait((s) => idle(s));
    assert.equal(
      lane(resolved, "lead").projection.messages.filter((m) => /^request [AB]$/.test(m.text))
        .length,
      1,
    );
    await ask("[cancel tree]");
    await wait((s) => lane(s, "slow")?.status === "running");
    await post("stop", { threadId: leadId, runId: "old" }, 409);
    await post("stop", { threadId: leadId });
    const stopped = await wait((s) => idle(s));
    assert(["cancelled", "interrupted"].includes(lane(stopped, "slow").status));
    assert.deepEqual(answers(lane(stopped, "slow")), []);
  });
  test("V2 • two workflow routes, concurrent redelivery and event-only access", async (t) => {
    const { start, post, wait } = await setup(t);
    const { exampleEvent, secondEvent } = await start();
    const receipts = await Promise.all(
      [exampleEvent, secondEvent, exampleEvent].map((e) => post("workflow", e)),
    );
    assert.equal(receipts.filter((r) => r.duplicate).length, 1);
    const s = await wait((s) => s.workflows.every((r) => r.status === "completed"));
    verifyWorkflows(s);
    await post("send", { threadId: receipts[0].threadId, text: "spoof" }, 403);
  });
  test("V2 • SIGKILL between workflow acceptance and receipt, redelivery cannot duplicate a run", async (t) => {
    const { start, post, wait } = await setup(t);
    const { exampleEvent } = await start({ CRASH_AFTER_ACCEPT: "release-notes-garden-release-1" });
    await assert.rejects(post("workflow", exampleEvent), /fetch failed/);
    await start();
    const receipt = await post("workflow", exampleEvent);
    assert(receipt.duplicate);
    const s = await wait((s) =>
      ["completed", "interrupted", "failed", "cancelled"].includes(lane(s, "workflow")?.status),
    );
    const job = lane(s, "workflow");
    assert.equal(job.id, receipt.threadId);
    assert.equal(job.projection.runs.length, 1);
    assert.equal(job.projection.messages.length, 1);
    t.diagnostic("V2 recovered the accepted run as " + job.status);
    if (job.status !== "completed") {
      const input = { threadId: job.id, runId: job.projection.runs[0].id };
      await post("retry", input);
      const retried = lane(
        await wait((s) => lane(s, "workflow")?.status === "completed"),
        "workflow",
      );
      assert.equal(retried.projection.runs.length, 2);
      assert.equal(retried.projection.messages[1].text, job.projection.messages[0].text);
      assert.equal(answers(retried).length, 1);
      await post("retry", input, 409);
      t.diagnostic("Explicit retry completed in the same thread. Stale retry rejected.");
    }
  });
}
if (import.meta.main)
  test("V2 • offline replay of live Pi, Claude and Codex tool calls, including both workflows", async (t) => {
    const { start, post, ask, wait } = await setup(t);
    const { sample, exampleEvent, secondEvent } = await start({ REPLAY: "garden.jsonl" });
    await Promise.all([ask(sample), post("workflow", exampleEvent), post("workflow", secondEvent)]);
    const replayed = await wait(
      (s) =>
        s.threads.length === 6 &&
        idle(s) &&
        s.threads.every((r) =>
          r.projection.subagents.every((a) => a.completionDelivery?.state === "delivered"),
        ) &&
        answers(lane(s, "editor")).length === 3,
    );
    verifyGraph(replayed);
    verifyWorkflows(replayed);
    const frames = (await import("node:fs"))
      .readFileSync("garden.jsonl", "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const replies = replayed.threads.flatMap(answers);
    for (const frame of frames) assert(replies.includes(frame.answer), frame.answer);
    t.diagnostic(
      frames.length +
        " captured request and peer turns matched. V2 completion summaries used simulation.",
    );
  });
