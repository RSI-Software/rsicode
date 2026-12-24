import {
  CollaboratorMentionErrorFork,
  type CollaboratorMentionFork,
  type CollaboratorReadMentionInputFork,
} from "@t3tools/contracts/collaborator.fork";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SqlClient from "effect/sql/SqlClient";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";

class AgentMentionRecordErrorFork extends Schema.TaggedError<AgentMentionRecordErrorFork>()(
  "AgentMentionRecordErrorFork",
  { threadId: Schema.String, messageId: Schema.String, cause: Schema.Defect() },
) {
  override get message() {
    return "Could not record the mention.";
  }
}

interface AgentMentionFork {
  readonly threadId: string;
  readonly messageId: string;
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
      LEFT JOIN orchestration_v2_projection_messages AS m ON m.message_id = x.message_id
      -- A send_to_user text has no message: its mention names the tool item that shows it.
      LEFT JOIN orchestration_v2_projection_turn_items AS item ON item.turn_item_id = x.message_id
      LEFT JOIN orchestration_v2_projection_runs AS run ON run.run_id = COALESCE(m.run_id, item.run_id)
      LEFT JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = x.thread_id
      WHERE thread.deleted_at IS NULL
        AND (m.message_id IS NOT NULL OR item.turn_item_id IS NOT NULL)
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

  // Kept when already there: a reply can be written again after its recipient read it.
  const mentionAsAgent = Effect.fn("CollaboratorMentionsFork.mentionAsAgent")(function* (
    mention: AgentMentionFork,
  ) {
    const added = yield* sql`
      INSERT OR IGNORE INTO fork_agent_mentions (recipient_subject, thread_id, message_id,
        provider_instance_id, driver, sender_name, created_at)
      VALUES (${mention.recipient}, ${mention.threadId}, ${mention.messageId},
        ${mention.providerInstanceId}, ${mention.driver}, ${mention.senderName},
        ${DateTime.formatIso(yield* DateTime.now)})
      RETURNING message_id
    `.pipe(
      Effect.mapError(
        (cause) =>
          new AgentMentionRecordErrorFork({
            threadId: mention.threadId,
            messageId: mention.messageId,
            cause,
          }),
      ),
    );
    if (added.length > 0) yield* SubscriptionRef.update(revision, (value) => value + 1);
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
