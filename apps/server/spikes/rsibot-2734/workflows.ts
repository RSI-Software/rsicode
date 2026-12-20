import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { tsImport } from "./node_modules/rsi-source/node_modules/.bun/node_modules/tsx/dist/esm/api/index.mjs";
import { z } from "zod";

const change = z.strictObject({
  deliveryId: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
  repository: z.string().max(100),
  pullNumber: z.int().positive(),
  revision: z.int().positive(),
  action: z.string().max(48),
  summary: z.string().trim().min(1).max(1200),
  authorAssociation: z.string().max(48).default("NONE"),
  draft: z.boolean().default(false),
  fork: z.boolean().default(false),
});
export type Change = z.output<typeof change>;
export const exampleEvent = {
  deliveryId: "garden-release-1",
  repository: "acme/widget",
  pullNumber: 42,
  revision: 1,
  action: "synchronize",
  authorAssociation: "MEMBER",
  summary: "Garden events now require a bed and start time.",
};
export const secondEvent = {
  ...exampleEvent,
  deliveryId: "garden-test-1",
  repository: "acme/calendar",
};

type Job = { id: string; provider: "claude" | "codex" | "pi"; title: string; text: string };
type Receipt = Omit<Job, "text"> & {
  deliveryId: string;
  threadId: string | null;
  status: "pending" | "dispatching" | "dispatched" | "ignored" | "stale" | "cancelled";
};
let rules: Promise<typeof import("./workflow-rules.ts")> | undefined;

export function openWorkflows(dir: string, dispatch: (input: Job) => Promise<string>) {
  const db = new DatabaseSync(join(dir, "workflows.sqlite"));
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS receipts (
      deliveryId TEXT PRIMARY KEY, payload TEXT NOT NULL, subject TEXT NOT NULL, revision INTEGER NOT NULL,
      id TEXT UNIQUE NOT NULL, provider TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL,
      status TEXT NOT NULL, threadId TEXT
    ) STRICT;`);
  const select = "SELECT id, provider, title, status, threadId, deliveryId FROM receipts";
  const receipt = (id: string) => db.prepare(select + " WHERE id=?").get(id) as Receipt;
  const active = new Map<string, Promise<Receipt>>();
  async function enqueue(input: unknown) {
    const event = change.parse(input);
    const payload = JSON.stringify(event);
    const { deliveryId, repository, pullNumber, revision } = event;
    const subject = repository + "/" + pullNumber;
    rules ??= tsImport("./workflow-rules.ts", import.meta.url);
    const { plan } = await rules;
    db.exec("BEGIN IMMEDIATE");
    try {
      const seen = db.prepare("SELECT id,payload FROM receipts WHERE deliveryId=?").get(deliveryId);
      if (seen && seen.payload !== payload) throw Error("Delivery ID reused with different data.");
      if (seen) {
        db.exec("COMMIT");
        return { ...receipt(String(seen.id)), duplicate: true };
      }
      const { id, title, provider, text, admitted } = plan(event);
      const newer = db
        .prepare("SELECT 1 FROM receipts WHERE subject=? AND revision>? AND status!='ignored'")
        .get(subject, revision);
      const status = !admitted ? "ignored" : newer ? "stale" : "pending";
      if (status === "pending")
        db.prepare(
          "UPDATE receipts SET status='stale' WHERE subject=? AND revision<? AND status='pending'",
        ).run(subject, revision);
      db.prepare("INSERT INTO receipts VALUES(?,?,?,?,?,?,?,?,?,NULL)").run(
        deliveryId,
        payload,
        subject,
        revision,
        id,
        provider,
        title,
        text,
        status,
      );
      db.exec("COMMIT");
      return { ...receipt(id), duplicate: false };
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  async function deliver(id: string) {
    const inProgress = active.get(id);
    if (inProgress) return inProgress;
    const job = db
      .prepare(`UPDATE receipts SET status='dispatching'
      WHERE id=? AND status IN ('pending','dispatching') RETURNING id,provider,title,text`)
      .get(id) as Job | undefined;
    if (!job) return receipt(id);
    const attempt = Promise.resolve()
      .then(() => dispatch({ ...job }))
      .then((threadId) => {
        db.prepare(
          "UPDATE receipts SET status='dispatched', threadId=? WHERE id=? AND status='dispatching'",
        ).run(threadId, id);
        return receipt(id);
      })
      .finally(() => active.delete(id));
    active.set(id, attempt);
    return attempt;
  }

  return {
    enqueue,
    async ingest(input: unknown) {
      const { id, duplicate } = await enqueue(input);
      return { ...(await deliver(id)), duplicate };
    },
    async recover() {
      const queued = db
        .prepare("SELECT id FROM receipts WHERE status IN ('pending','dispatching') ORDER BY rowid")
        .all();
      const failures: unknown[] = [];
      for (const row of queued) {
        try {
          await deliver(String(row.id));
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length)
        throw new AggregateError(failures, "Some workflow deliveries still need reconciliation.");
    },
    cancel: (id: string) =>
      db.prepare("UPDATE receipts SET status='cancelled' WHERE id=? AND status='pending'").run(id)
        .changes === 1,
    list: () => db.prepare(select + " ORDER BY rowid").all() as Receipt[],
    close: () => db.close(),
  };
}
