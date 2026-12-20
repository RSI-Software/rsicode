import { spawnSync } from "node:child_process";
import { strict as assert } from "node:assert";
import { test, type TestContext } from "node:test";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openWorkflows, exampleEvent, secondEvent } from "./workflows.ts";

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "workflow-lab-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("PR-change dispatches both YAML records on their own provider and rejects invalid events", async (t) => {
  const seen: string[] = [];
  const db = openWorkflows(fixture(t), async ({ provider, id, text }) => {
    seen.push(provider);
    assert.match(text, provider === "claude" ? /Summarise changes/ : /regression test/);
    assert(text.includes(exampleEvent.summary));
    return "thread:" + id;
  });
  t.after(() => db.close());
  for (const [i, data] of [
    { draft: true },
    { fork: true },
    { authorAssociation: "CONTRIBUTOR" },
    { authorAssociation: undefined },
    { action: "closed" },
  ].entries()) {
    assert.equal(
      (await db.ingest({ ...exampleEvent, ...data, deliveryId: "skip-" + i })).status,
      "ignored",
    );
  }
  await assert.rejects(
    db.ingest({ ...exampleEvent, repository: "acme/other" }),
    /No local PR workflow/,
  );
  await assert.rejects(db.ingest({ ...exampleEvent, provider: "pi" }), /Unrecognized key/);
  await db.ingest(exampleEvent);
  await db.ingest(secondEvent);
  assert.deepEqual(seen, ["claude", "codex"]);
});

test("concurrent duplicate deliveries share a receipt and cannot rewrite the first payload", async (t) => {
  const gate = Promise.withResolvers<string>();
  const started = Promise.withResolvers<void>();
  let calls = 0;
  const db = openWorkflows(fixture(t), async () => {
    calls++;
    started.resolve();
    return gate.promise;
  });
  t.after(() => db.close());
  const one = db.ingest(exampleEvent);
  await started.promise;
  const two = db.ingest(exampleEvent);
  const retry = db.recover();
  assert(!db.cancel(db.list()[0]!.id));
  await assert.rejects(db.ingest({ ...exampleEvent, summary: "conflicting payload" }), /reused/);
  gate.resolve("v2-same-thread");
  const [a, b] = await Promise.all([one, two, retry]);
  assert.equal(a.duplicate, false);
  assert.equal(b.duplicate, true);
  assert.equal(b.threadId, a.threadId);
  assert.equal(calls, 1);
  assert.equal(db.list().length, 1);
});

test("restart before handoff drops cancelled and superseded jobs, including late arrivals", async (t) => {
  const dir = fixture(t);
  const calls: string[] = [];
  const reopen = () =>
    openWorkflows(dir, async ({ id }) => {
      calls.push(id);
      return "thread:" + id;
    });
  const db = reopen();
  const old = await db.enqueue(exampleEvent);
  const current = await db.enqueue({ ...exampleEvent, revision: 3, deliveryId: "new-head" });
  const cancelled = await db.enqueue(secondEvent);
  assert(db.cancel(cancelled.id));
  db.close();
  const next = reopen();
  t.after(() => next.close());
  await next.recover();
  assert.equal((await next.ingest(secondEvent)).status, "cancelled");
  assert.equal(
    (await next.ingest({ ...exampleEvent, revision: 2, deliveryId: "late-head" })).status,
    "stale",
  );
  assert.equal(next.list().find((row) => row.id === old.id)?.status, "stale");
  assert.deepEqual(calls, [current.id]);
});

test("restart after V2 accepts but before acknowledgement reuses the original command identity", async (t) => {
  const dir = fixture(t);
  const v2 = new Map<string, string>();
  const attempts: string[] = [];
  const reopen = () =>
    openWorkflows(dir, async (job) => {
      attempts.push(JSON.stringify(job));
      if (!v2.has(job.id)) {
        v2.set(job.id, "thread:" + job.id);
        throw Error("V2 reply lost");
      }
      return v2.get(job.id)!;
    });
  const db = reopen();
  await assert.rejects(db.ingest(exampleEvent), /reply lost/);
  assert.equal(db.list()[0]!.status, "dispatching");
  db.close();
  const next = reopen();
  t.after(() => next.close());
  await next.recover();
  await next.recover();
  const receipt = await next.ingest(exampleEvent);
  assert.equal(receipt.threadId, v2.get(receipt.id));
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0], attempts[1]);
  assert.equal(v2.size, 1);
});

test("a process crash loses neither a queued event nor the id of an accepted V2 command", async (t) => {
  const dir = fixture(t);
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import {openWorkflows, exampleEvent, secondEvent} from "./workflows.ts";
    import {writeFileSync} from "node:fs";
    const db = openWorkflows(process.argv[1], async job => {
      writeFileSync(process.argv[1]+"/accepted.json", JSON.stringify(job));
      process.kill(process.pid, "SIGKILL");
    });
    await db.enqueue(secondEvent);
    await db.ingest(exampleEvent);
  `,
      dir,
    ],
    { cwd: import.meta.dirname, timeout: 25_000 },
  );
  assert.equal(child.signal, "SIGKILL", child.stderr.toString());
  const accepted = JSON.parse(readFileSync(join(dir, "accepted.json"), "utf8"));
  const attempts: string[] = [];
  const db = openWorkflows(dir, async (job) => {
    attempts.push(job.id);
    if (job.id === accepted.id) assert.deepEqual(job, accepted);
    else if (attempts.length === 1) throw Error("Provider unavailable");
    return "thread:" + job.id;
  });
  t.after(() => db.close());
  await assert.rejects(db.recover(), AggregateError);
  assert.deepEqual(
    db.list().map((row) => row.status),
    ["dispatching", "dispatched"],
  );
  await db.recover();
  assert.equal(attempts.filter((id) => id === accepted.id).length, 1);
  assert.deepEqual(
    db.list().map((row) => row.status),
    ["dispatched", "dispatched"],
  );
});
