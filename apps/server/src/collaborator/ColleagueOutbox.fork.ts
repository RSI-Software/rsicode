// Fork-only (colleague-collab): messages for a saved colleague's thread, kept here while their
// machine is offline, or until the user's app sends one their agent left. A client delivers each one through the normal path once their environment
// reconnects, then removes it; the queued id makes a repeat delivery a no-op on their side.
import {
  type ColleagueClaimMessageInputFork,
  ColleagueMessageSendingErrorFork,
  type ColleagueQueuedMessageFork,
  type ColleagueQueueMessageInputFork,
  ColleagueStorageErrorFork,
  type ColleagueUnqueueMessageInputFork,
  EnvironmentId,
  IsoDateTime,
  PersonMentionFork,
  ThreadId,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import {
  attachmentsColumnFork,
  attachmentsFromColumnFork,
  makeStoredAttachmentsFork,
} from "./storedAttachments.fork.ts";

const mentionsJson = Schema.fromJsonString(Schema.Array(PersonMentionFork));
const decodeMentions = Schema.decodeUnknownOption(mentionsJson);
const encodeMentions = Schema.encodeEffect(mentionsJson);

interface OutboxRow {
  readonly id: string;
  readonly environment_id: string;
  readonly thread_id: string;
  readonly text: string;
  readonly queued_at: string;
  readonly attachments_json: string | null;
  readonly mentions_json: string | null;
  readonly agent: number | null;
}

const fromRow = (row: OutboxRow): ColleagueQueuedMessageFork => ({
  id: row.id,
  environmentId: EnvironmentId.make(row.environment_id),
  threadId: ThreadId.make(row.thread_id),
  text: row.text,
  queuedAt: IsoDateTime.make(row.queued_at),
  ...attachmentsFromColumnFork(row.attachments_json),
  ...Option.match(decodeMentions(row.mentions_json), {
    onNone: () => ({}),
    onSome: (mentionsFork) => ({ mentionsFork }),
  }),
  ...(row.agent === 1 ? { agentFork: true as const } : {}),
});

export const makeColleagueOutbox = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const stored = yield* makeStoredAttachmentsFork;

  // Insertion order is send order.
  const read = sql<OutboxRow>`
    SELECT id, environment_id, thread_id, text, queued_at, attachments_json, mentions_json, agent
    FROM fork_colleague_outbox ORDER BY rowid
  `.pipe(Effect.map((rows) => rows.map(fromRow)));
  const ref = yield* SubscriptionRef.make(yield* read.pipe(Effect.orDie));
  const reload = read.pipe(Effect.flatMap((next) => SubscriptionRef.set(ref, next)));

  const queue = Effect.fn("ColleagueOutboxFork.queue")(function* (
    input: ColleagueQueueMessageInputFork,
    agent = false,
  ) {
    const { threadId } = input;
    const fail = (operation: ColleagueStorageErrorFork["operation"]) => (cause: unknown) =>
      new ColleagueStorageErrorFork({ operation, threadId, cause });
    const id = yield* random.uuidV4().pipe(Effect.mapError(fail("queue-message")));
    const queuedAt = DateTime.formatIso(yield* DateTime.now);
    const kept = yield* stored
      .store(threadId, input.attachments)
      .pipe(Effect.mapError(fail("claim-attachments")));
    const mentionsJson = yield* encodeMentions(input.mentionsFork ?? []).pipe(
      Effect.mapError(fail("queue-message")),
    );
    const attachmentsJson = attachmentsColumnFork(kept.attachments);
    yield* sql`
      INSERT INTO fork_colleague_outbox (id, environment_id, thread_id, text, queued_at, attachments_json, mentions_json, agent)
      VALUES (${id}, ${input.environmentId}, ${threadId}, ${input.text}, ${queuedAt}, ${attachmentsJson}, ${input.mentionsFork === undefined ? null : mentionsJson}, ${agent ? 1 : null})
    `.pipe(
      Effect.onError(() => stored.removePaths(kept.claimedPaths)),
      Effect.mapError(fail("queue-message")),
    );
    yield* reload.pipe(Effect.mapError(fail("read-outbox")));
  });

  /**
   * Deletes rows with `DELETE … RETURNING` and their files, then reloads: a failed reload
   * leaves no orphaned file behind. Untraced: `unqueue` and `drop` call it inside their spans.
   */
  const remove = Effect.fnUntraced(function* (
    target: { readonly queueId?: string },
    deleted: Effect.Effect<ReadonlyArray<OutboxRow>, SqlError.SqlError>,
  ) {
    const fail = (operation: ColleagueStorageErrorFork["operation"]) => (cause: unknown) =>
      new ColleagueStorageErrorFork({ operation, ...target, cause });
    const rows = yield* deleted.pipe(Effect.mapError(fail("remove-message")));
    // Nothing gone, nothing to tell: `drop` runs on every sweep.
    if (rows.length === 0) return rows;
    yield* stored.remove(rows.flatMap((row) => fromRow(row).attachments ?? []));
    yield* reload.pipe(Effect.mapError(fail("read-outbox")));
    return rows;
  });

  /** A withdraw loses to a send that claimed the message first, in any window, or already sent it. */
  const unqueue = Effect.fn("ColleagueOutboxFork.unqueue")(function* ({
    id,
    delivered,
  }: ColleagueUnqueueMessageInputFork) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const removed = yield* remove(
      { queueId: id },
      delivered
        ? sql<OutboxRow>`DELETE FROM fork_colleague_outbox WHERE id = ${id} RETURNING *`
        : sql<OutboxRow>`
            DELETE FROM fork_colleague_outbox
            WHERE id = ${id} AND (claimed_until IS NULL OR claimed_until <= ${now}) RETURNING *
          `,
    );
    if (!delivered && removed.length === 0) {
      return yield* new ColleagueMessageSendingErrorFork({ queueId: id });
    }
  });

  /** True when the caller may send the message now: it still waits and no other sender has it. */
  const claim = Effect.fn("ColleagueOutboxFork.claim")(function* ({
    id,
  }: ColleagueClaimMessageInputFork) {
    const now = yield* DateTime.now;
    // Long enough for one send; a sender that dies mid-send frees its message once it runs out.
    const until = DateTime.formatIso(DateTime.add(now, { minutes: 1 }));
    const claimed = yield* sql<{ readonly id: string }>`
      UPDATE fork_colleague_outbox SET claimed_until = ${until}
      WHERE id = ${id} AND (claimed_until IS NULL OR claimed_until <= ${DateTime.formatIso(now)})
      RETURNING id
    `.pipe(
      Effect.mapError(
        (cause) =>
          new ColleagueStorageErrorFork({ operation: "claim-message", queueId: id, cause }),
      ),
    );
    return claimed.length > 0;
  });

  /** Drops everything queued for a colleague machine no longer saved. */
  const drop = Effect.fn("ColleagueOutboxFork.drop")(function* () {
    yield* remove(
      {},
      sql<OutboxRow>`
        DELETE FROM fork_colleague_outbox
        WHERE environment_id NOT IN (SELECT environment_id FROM fork_colleagues) RETURNING *
      `,
    );
  });

  return { queue, unqueue, claim, drop, changes: SubscriptionRef.changes(ref) };
});
