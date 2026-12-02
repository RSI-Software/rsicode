import { assert, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { ensureForkSchema } from "../persistence/ForkSchema.ts";
import { personMentionRecordsFromTransportFork } from "@t3tools/shared/personMentions.fork";
import { makeCollaboratorMentions } from "./CollaboratorMentions.fork.ts";

const layer = it.layer(
  Layer.mergeAll(
    NodeSqliteClient.layer({ filename: ":memory:" }),
    Layer.mock(ThreadManagement.ThreadManagementService)({
      streamStoredEventsFrom: () => Stream.never,
    }),
  ),
);

layer("personal mentions", (it) => {
  it.effect(
    "persists recipient receipts across reconnects without clearing another recipient",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`CREATE TABLE orchestration_v2_projection_messages (
      message_id TEXT PRIMARY KEY, thread_id TEXT, role TEXT, created_at TEXT, payload_json TEXT, run_id TEXT
    )`;
        yield* sql`CREATE TABLE orchestration_v2_projection_runs (run_id TEXT PRIMARY KEY, status TEXT, payload_json TEXT)`;
        yield* sql`CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, deleted_at TEXT, project_id TEXT, payload_json TEXT)`;
        yield* sql`CREATE TABLE orchestration_events (sequence INTEGER PRIMARY KEY)`;
        yield* ensureForkSchema();
        const records = personMentionRecordsFromTransportFork([
          { contextId: "sam", subject: "colleague:sam", name: "Sam" },
          { contextId: "ana", subject: "colleague:ana", name: "Ana" },
          { contextId: "host", subject: "host", name: "Owner" },
        ]);
        const payload = JSON.stringify({
          context: { records, collaboratorFork: { host: true, name: "Logan" } },
        });
        yield* sql`INSERT INTO orchestration_v2_projection_messages VALUES ('m1','t1','user','2026-12-01T00:00:00.000Z',${payload}, 'run1')`;
        const mentions = yield* makeCollaboratorMentions;
        const snapshot = (subject: string) =>
          mentions
            .subscribe(subject, () => Effect.succeed(true), Stream.never)
            .pipe(Stream.runHead, Effect.map(Option.getOrThrow));
        assert.strictEqual((yield* snapshot("colleague:sam"))[0]?.senderName, "Logan");
        assert.strictEqual((yield* snapshot("colleague:ana")).length, 1);
        assert.deepStrictEqual(yield* snapshot("host"), []);
        const input = { threadId: ThreadId.make("t1"), messageId: "m1" };
        yield* mentions.read("colleague:sam", input);
        assert.deepStrictEqual(yield* snapshot("colleague:sam"), []);
        assert.strictEqual((yield* snapshot("colleague:ana")).length, 1);
        const restarted = yield* makeCollaboratorMentions;
        assert.deepStrictEqual(
          yield* restarted
            .subscribe("colleague:sam", () => Effect.succeed(true), Stream.never)
            .pipe(Stream.runHead, Effect.map(Option.getOrThrow)),
          [],
        );
        // A guessed id cannot pre-acknowledge a message that has not arrived.
        yield* mentions.read("colleague:ana", { ...input, messageId: "m2" });
        yield* sql`INSERT INTO orchestration_v2_projection_messages VALUES ('m2','t1','user','2026-12-01T00:00:01.000Z',${payload}, 'run1')`;
        assert.strictEqual((yield* snapshot("colleague:ana")).length, 2);
        yield* sql`INSERT INTO orchestration_v2_projection_runs VALUES ('run1', 'queued', '{}')`;
        assert.strictEqual((yield* snapshot("colleague:ana")).length, 2);
        yield* sql`UPDATE orchestration_v2_projection_runs SET status = 'cancelled'`;
        assert.deepStrictEqual(yield* snapshot("colleague:ana"), []);
        yield* sql`UPDATE orchestration_v2_projection_runs SET payload_json = '{"startedAt":"2026-12-01T00:00:00.000Z"}'`;
        assert.strictEqual((yield* snapshot("colleague:ana")).length, 2);
        yield* sql`UPDATE orchestration_v2_projection_runs SET status = 'completed'`;
        const events = yield* Queue.unbounded<{
          readonly event: { readonly type: "run.updated" };
        }>();
        const liveMentions = yield* makeCollaboratorMentions.pipe(
          Effect.provide(
            Layer.mock(ThreadManagement.ThreadManagementService)({
              streamStoredEventsFrom: () => Stream.fromQueue(events) as never,
            }),
          ),
        );
        const visible = yield* SubscriptionRef.make(true);
        const received = yield* Queue.unbounded<readonly unknown[]>();
        yield* liveMentions
          .subscribe(
            "colleague:ana",
            () => SubscriptionRef.get(visible),
            SubscriptionRef.changes(visible),
          )
          .pipe(
            Stream.runForEach((rows) => Queue.offer(received, rows)),
            Effect.forkChild,
          );
        assert.strictEqual((yield* Queue.take(received)).length, 2);
        yield* sql`UPDATE orchestration_v2_projection_runs SET status = 'rolled_back'`;
        yield* Queue.offer(events, { event: { type: "run.updated" } });
        assert.deepStrictEqual(yield* Queue.take(received), []);
        yield* sql`UPDATE orchestration_v2_projection_runs SET status = 'completed'`;
        yield* Queue.offer(events, { event: { type: "run.updated" } });
        assert.strictEqual((yield* Queue.take(received)).length, 2);
        yield* SubscriptionRef.set(visible, false);
        assert.deepStrictEqual(yield* Queue.take(received), []);
        assert.strictEqual(
          (yield* sql`SELECT 1 FROM orchestration_v2_projection_messages`).length,
          2,
        );
      }),
  );

  it.effect("an agent's mention reaches only its recipient, at its turn, until read", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE IF NOT EXISTS orchestration_v2_projection_messages (
    message_id TEXT PRIMARY KEY, thread_id TEXT, role TEXT, created_at TEXT, payload_json TEXT, run_id TEXT
  )`;
      yield* sql`CREATE TABLE IF NOT EXISTS orchestration_v2_projection_runs (run_id TEXT PRIMARY KEY, status TEXT, payload_json TEXT)`;
      yield* sql`CREATE TABLE IF NOT EXISTS orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, deleted_at TEXT, project_id TEXT, payload_json TEXT)`;
      yield* sql`CREATE TABLE IF NOT EXISTS orchestration_events (sequence INTEGER PRIMARY KEY)`;
      yield* ensureForkSchema();
      yield* sql`INSERT INTO orchestration_v2_projection_runs VALUES ('turn', 'running', '{}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_messages VALUES
        ('ask', 'agent-thread', 'user', '2026-12-01T00:00:00.000Z', '{}', 'turn'),
        ('answer', 'agent-thread', 'assistant', '2026-12-01T00:00:01.000Z', '{}', 'turn')`;
      const mentions = yield* makeCollaboratorMentions;
      const inThread = (subject: string) =>
        mentions
          .subscribe(subject, () => Effect.succeed(true), Stream.never)
          .pipe(
            Stream.runHead,
            Effect.map(Option.getOrThrow),
            Effect.map((rows) => rows.filter((row) => row.threadId === "agent-thread")),
          );
      const mention = {
        threadId: "agent-thread",
        recipient: "colleague:sam",
        providerInstanceId: ProviderInstanceId.make("claude-work"),
        driver: ProviderDriverKind.make("claudeAgent"),
        senderName: "Claude",
      };
      assert.strictEqual(yield* mentions.mentionAsAgent(mention), "answer");
      const [row, ...more] = yield* inThread("colleague:sam");
      assert.deepStrictEqual(more, []);
      assert.strictEqual(row?.messageId, "answer");
      assert.strictEqual(row?.senderName, "Claude");
      assert.deepStrictEqual(row?.sender, {
        kind: "agent",
        providerInstanceId: mention.providerInstanceId,
        driver: mention.driver,
      });
      assert.deepStrictEqual(yield* inThread("colleague:ana"), []);
      assert.deepStrictEqual(yield* inThread("host"), []);
      yield* mentions.read("colleague:sam", {
        threadId: ThreadId.make("agent-thread"),
        messageId: "answer",
      });
      assert.deepStrictEqual(yield* inThread("colleague:sam"), []);
      // Outside a running turn there is nothing of the agent's to point at.
      yield* sql`UPDATE orchestration_v2_projection_runs SET status = 'completed' WHERE run_id = 'turn'`;
      const idle = yield* Effect.flip(mentions.mentionAsAgent(mention));
      assert.strictEqual(idle._tag, "AgentMentionRefusedErrorFork");
    }),
  );
});
