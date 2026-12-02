import {
  CollaboratorMentionErrorFork,
  type CollaboratorMentionFork,
  type CollaboratorReadMentionInputFork,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SqlClient from "effect/sql/SqlClient";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";

/** An agent mentioned outside a running turn of a shared thread. */
export class AgentMentionUnavailableErrorFork extends Schema.TaggedError<AgentMentionUnavailableErrorFork>()(
  "AgentMentionUnavailableErrorFork",
  {},
) {
  override get message() {
    return "Mention only from a running turn of a shared thread.";
  }
}

/** The agent's name matched no one, or several, of the thread's participants. */
export class AgentMentionUnknownPersonErrorFork extends Schema.TaggedError<AgentMentionUnknownPersonErrorFork>()(
  "AgentMentionUnknownPersonErrorFork",
  { asked: Schema.String, participants: Schema.Array(Schema.String) },
) {
  /** Echoes stay bounded: names cut to 200 characters, the list to its first 20. */
  static bounded(asked: string, participants: readonly string[]) {
    return new AgentMentionUnknownPersonErrorFork({
      asked: asked.slice(0, 200),
      participants: participants.slice(0, 20).map((name) => name.slice(0, 200)),
    });
  }
  override get message() {
    return `"${this.asked}" names no one person in this thread. Participants: ${this.participants.join(", ")}.`;
  }
}

/** The thread's provider instance is gone, so the mention has no sender to name. */
export class AgentMentionProviderMissingErrorFork extends Schema.TaggedError<AgentMentionProviderMissingErrorFork>()(
  "AgentMentionProviderMissingErrorFork",
  { providerInstanceId: Schema.String },
) {
  override get message() {
    return "This thread's provider is no longer configured.";
  }
}

export class AgentMentionRecordErrorFork extends Schema.TaggedError<AgentMentionRecordErrorFork>()(
  "AgentMentionRecordErrorFork",
  {
    stage: Schema.Literals(["find-turn", "record"]),
    threadId: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message() {
    return "Could not record the mention.";
  }
}

interface AgentMentionFork {
  readonly threadId: string;
  readonly recipient: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly senderName: string;
}

/** The transcript owns person mentions. Only each recipient's acknowledgement is additional state. */
export const makeCollaboratorMentions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const revision = yield* SubscriptionRef.make(0);

  const unread = Effect.fn("CollaboratorMentionsFork.unread")(function* (
    subject: string,
    canRead: (threadId: string) => Effect.Effect<boolean>,
  ) {
    const rows = yield* sql<{
      readonly message_id: string;
      readonly thread_id: string;
      readonly sender_name: string;
      readonly created_at: string;
      readonly provider_instance_id: string | null;
      readonly driver: string | null;
    }>`
      WITH mentioned AS (
        SELECT m.message_id, m.thread_id, m.created_at,
          COALESCE(NULLIF(json_extract(m.payload_json, '$.context.collaboratorFork.name'), ''), 'Owner') AS sender_name,
          NULL AS provider_instance_id, NULL AS driver
        FROM orchestration_v2_projection_messages AS m
        WHERE m.role = 'user' AND instr(m.payload_json, '"person-fork"') > 0
          AND json_extract(m.payload_json, '$.context.collaboratorFork') IS NOT NULL
          AND COALESCE(json_extract(m.payload_json, '$.context.collaboratorFork.subject'), 'host') <> ${subject}
          AND EXISTS (
            SELECT 1 FROM json_each(m.payload_json, '$.context.records') AS record
            WHERE json_extract(record.value, '$.kind') = 'person-fork'
              AND json_extract(record.value, '$.payload.subject') = ${subject}
          )
          AND NOT EXISTS (
            SELECT 1 FROM fork_person_mention_reads AS receipt
            WHERE receipt.recipient_subject = ${subject}
              AND receipt.thread_id = m.thread_id AND receipt.message_id = m.message_id
          )
        UNION ALL
        SELECT message_id, thread_id, created_at, sender_name, provider_instance_id, driver
        FROM fork_agent_mentions WHERE recipient_subject = ${subject} AND read_at IS NULL
      )
      SELECT x.* FROM mentioned AS x
      JOIN orchestration_v2_projection_messages AS m ON m.message_id = x.message_id
      LEFT JOIN orchestration_v2_projection_runs AS run ON run.run_id = m.run_id
      LEFT JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = x.thread_id
      WHERE thread.deleted_at IS NULL
        AND (run.status IS NULL OR (run.status <> 'rolled_back'
          AND NOT (run.status = 'cancelled' AND json_extract(run.payload_json, '$.startedAt') IS NULL)))
      ORDER BY x.created_at, x.message_id
    `.pipe(
      Effect.mapError(
        (cause) => new CollaboratorMentionErrorFork({ operation: "read-mentions", cause }),
      ),
    );
    const visible: CollaboratorMentionFork[] = [];
    for (const row of rows) {
      if (!(yield* canRead(row.thread_id))) continue;
      visible.push({
        threadId: ThreadId.make(row.thread_id),
        messageId: row.message_id,
        senderName: row.sender_name,
        createdAt: row.created_at,
        sender:
          row.provider_instance_id === null || row.driver === null
            ? { kind: "person" }
            : {
                kind: "agent",
                providerInstanceId: ProviderInstanceId.make(row.provider_instance_id),
                driver: ProviderDriverKind.make(row.driver),
              },
      });
    }
    return visible;
  });

  const read = Effect.fn("CollaboratorMentionsFork.read")(function* (
    subject: string,
    input: CollaboratorReadMentionInputFork,
  ) {
    // Only an existing addressed message can be acknowledged, never a guessed future id.
    yield* sql`
      INSERT OR IGNORE INTO fork_person_mention_reads (recipient_subject, thread_id, message_id)
      SELECT ${subject}, message.thread_id, message.message_id
      FROM orchestration_v2_projection_messages AS message
      WHERE message.thread_id = ${input.threadId} AND message.message_id = ${input.messageId}
        AND message.role = 'user'
        AND EXISTS (
          SELECT 1 FROM json_each(message.payload_json, '$.context.records') AS record
          WHERE json_extract(record.value, '$.kind') = 'person-fork'
            AND json_extract(record.value, '$.payload.subject') = ${subject}
        )
    `.pipe(
      Effect.mapError(
        (cause) => new CollaboratorMentionErrorFork({ operation: "read-receipt", cause }),
      ),
    );
    yield* sql`
      UPDATE fork_agent_mentions SET read_at = ${DateTime.formatIso(yield* DateTime.now)}
      WHERE recipient_subject = ${subject} AND thread_id = ${input.threadId}
        AND message_id = ${input.messageId} AND read_at IS NULL
    `.pipe(
      Effect.mapError(
        (cause) => new CollaboratorMentionErrorFork({ operation: "read-receipt", cause }),
      ),
    );
    yield* SubscriptionRef.update(revision, (value) => value + 1);
  });

  // Anchored at the turn's newest message now, so the recipient opens where the agent was.
  // Its own read state: a person's earlier receipt for that message must not hide it.
  const mentionAsAgent = Effect.fn("CollaboratorMentionsFork.mentionAsAgent")(function* (
    mention: AgentMentionFork,
  ) {
    const [anchor] = yield* sql<{ readonly message_id: string }>`
      SELECT m.message_id FROM orchestration_v2_projection_messages AS m
      JOIN orchestration_v2_projection_runs AS run ON run.run_id = m.run_id
      WHERE m.thread_id = ${mention.threadId}
        AND run.status IN ('starting', 'running', 'waiting')
      ORDER BY m.created_at DESC, m.message_id DESC LIMIT 1
    `.pipe(
      Effect.mapError(
        (cause) =>
          new AgentMentionRecordErrorFork({
            stage: "find-turn",
            threadId: mention.threadId,
            cause,
          }),
      ),
    );
    if (anchor === undefined) return yield* new AgentMentionUnavailableErrorFork();
    const createdAt = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      INSERT INTO fork_agent_mentions (recipient_subject, thread_id, message_id,
        provider_instance_id, driver, sender_name, created_at)
      VALUES (${mention.recipient}, ${mention.threadId}, ${anchor.message_id},
        ${mention.providerInstanceId}, ${mention.driver}, ${mention.senderName}, ${createdAt})
      ON CONFLICT (recipient_subject, thread_id, message_id) DO UPDATE SET
        provider_instance_id = excluded.provider_instance_id, driver = excluded.driver,
        sender_name = excluded.sender_name, created_at = excluded.created_at, read_at = NULL
    `.pipe(
      Effect.mapError(
        (cause) =>
          new AgentMentionRecordErrorFork({ stage: "record", threadId: mention.threadId, cause }),
      ),
    );
    yield* SubscriptionRef.update(revision, (value) => value + 1);
    return anchor.message_id;
  });

  const subscribe = (
    subject: string,
    canRead: (threadId: string) => Effect.Effect<boolean>,
    access: Stream.Stream<unknown>,
  ) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Read the cursor before the snapshot. Events committed during the query are replayed.
        const [cursor] = yield* sql<{ readonly sequence: number }>`
      SELECT COALESCE(MAX(sequence), 0) AS sequence FROM orchestration_events
    `.pipe(
          Effect.mapError(
            (cause) => new CollaboratorMentionErrorFork({ operation: "stream-events", cause }),
          ),
        );
        return Stream.mergeAll(
          [
            threads
              .streamStoredEventsFrom({
                afterSequence: cursor?.sequence ?? 0,
              })
              .pipe(
                // Only these change the unread query; assistant snapshots stream in every thread.
                Stream.filter(
                  ({ event }) =>
                    (event.type === "message.updated" && event.payload.role === "user") ||
                    event.type === "run.updated" ||
                    event.type === "thread.deleted",
                ),
                Stream.mapError(
                  (cause) =>
                    new CollaboratorMentionErrorFork({ operation: "stream-events", cause }),
                ),
              ),
            SubscriptionRef.changes(revision),
            access,
          ],
          { concurrency: "unbounded" },
        ).pipe(
          Stream.mapEffect(() => unread(subject, canRead)),
          Stream.changesWith((a, b) => JSON.stringify(a) === JSON.stringify(b)),
        );
      }).pipe(Effect.withSpan("CollaboratorMentionsFork.subscribe")),
    );

  return { read, subscribe, mentionAsAgent };
});
