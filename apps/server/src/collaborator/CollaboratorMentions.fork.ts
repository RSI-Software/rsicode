import {
  CollaboratorMentionErrorFork,
  type CollaboratorMentionFork,
  type CollaboratorReadMentionInputFork,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SqlClient from "effect/sql/SqlClient";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";

/** The transcript owns mentions. Only each recipient's acknowledgement is additional state. */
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
    }>`
      SELECT m.message_id, m.thread_id, m.created_at,
        COALESCE(NULLIF(json_extract(m.payload_json, '$.context.collaboratorFork.name'), ''), 'Owner') AS sender_name
      FROM orchestration_v2_projection_messages AS m
      LEFT JOIN orchestration_v2_projection_runs AS run ON run.run_id = m.run_id
      LEFT JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = m.thread_id
      WHERE thread.deleted_at IS NULL
        AND (run.status IS NULL OR (run.status <> 'rolled_back'
          AND NOT (run.status = 'cancelled' AND json_extract(run.payload_json, '$.startedAt') IS NULL)))
        AND m.role = 'user' AND instr(m.payload_json, '"person-fork"') > 0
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
      ORDER BY m.created_at, m.message_id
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
    yield* SubscriptionRef.update(revision, (value) => value + 1);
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

  return { read, subscribe };
});
