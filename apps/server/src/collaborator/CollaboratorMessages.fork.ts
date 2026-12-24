// Fork-only (colleague-collab): a collaborator with `approve` access sends nothing to the agent.
// Their messages wait here until the host sends, replies to or dismisses each one, or they
// withdraw it. An ask for Can send waits the same way; the host's send grants it.
// A dismissed or granted one stays, so its author sees the outcome, until they clear it.
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import {
  CollaboratorAskReplyErrorFork,
  CollaboratorMessageBusyErrorFork,
  CollaboratorMessageDeliveryErrorFork,
  type CollaboratorMessageFork,
  CollaboratorMessageMissingErrorFork,
  collaboratorMessageCommandId,
  type CollaboratorResolveMessageInputFork,
  type CollaboratorShareErrorFork,
  PersonMentionFork,
} from "@t3tools/contracts/collaborator.fork";
import { CommandId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { GUEST_PENDING_MESSAGE_LIMIT } from "@t3tools/contracts/guestShare";
import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import type { EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SqlClient from "effect/sql/SqlClient";

import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import {
  personMentionRecordsFromTransportFork,
  personMentionTransportFork,
} from "@t3tools/shared/personMentions.fork";
import { QUIET_MARKER } from "./quietTurn.fork.ts";
import {
  attachmentsColumnFork,
  attachmentsFromColumnFork,
  makeStoredAttachmentsFork,
} from "./storedAttachments.fork.ts";

// Model-facing: evals/shared-thread-quiet grades this text; rerun it after any change.
const MENTION_HINT = `When your reply asks people for an answer, review or decision, write each one's name with an @, like @Jordan or @owner, the writer's too: only that notifies them. Write any other name without the @. `;

const sharedThreadRule = (people: string) =>
  `This thread is shared: ${people} read it and your replies live, and people here also talk to each other. ` +
  `A message is for the agent when it asks the agent to do, check, explain, change or decide something, even with no name ("can you...", "it should...", "let's add..." said to the room); ` +
  `when it passes a request to the agent through a person ("Jordan, can you get it to add a test?", "ask it to...", "have the agent..."); ` +
  `when it answers a question the agent just asked ("yes, option 2", "sounds good, go ahead"); ` +
  `or when it says the agent's work is wrong or incomplete. ` +
  `A message is between people when it is addressed to a person about something only people can answer or do (meetings, plans, a person's opinion), ` +
  `or is thanks, agreement or small talk that asks nothing of the agent, or talks about what the agent made without asking for a change. ` +
  `When unsure, treat it as for the agent. ` +
  MENTION_HINT +
  `When the message is not for you, do nothing: no tools, no work, and reply with exactly ${QUIET_MARKER} and nothing else.`;

const FORCED_END = `never reply with ${QUIET_MARKER}.`;
// "Ask the agent": the writer chose the agent, so no judgement; earlier quiet turns made Haiku stay quiet.
const forcedRule = (people: string) =>
  `This thread is shared: ${people} read it and your replies live. ` +
  MENTION_HINT +
  `The writer chose to ask you directly, so this message is for you: answer it in words, even if it is addressed to a person or is only thanks or small talk, and ${FORCED_END}`;

const PREFIX_ENDS = [`${QUIET_MARKER} and nothing else.]\n\n`, `${FORCED_END}]\n\n`];

// Enough of a waiting message for the agent to tell what a reply answers.
const REPLY_QUOTE_MAX = 500;

export const replyQuote = (text: string) =>
  `"${text.length > REPLY_QUOTE_MAX ? `${text.slice(0, REPLY_QUOTE_MAX)}…` : text}"`;

/**
 * A queued edit starts from the already attributed text, maybe under an older share list or the
 * other rule, so any prefix by the same author is replaced rather than nested.
 */
const attributed = (intro: string, people: string, text: string, forced: boolean) => {
  const cut = text.startsWith(intro)
    ? Math.min(
        ...PREFIX_ENDS.map((end) => {
          const at = text.indexOf(end);
          return at === -1 ? Infinity : at + end.length;
        }),
      )
    : Infinity;
  const own = cut === Infinity ? text : text.slice(cut);
  const rule = forced ? forcedRule(people) : sharedThreadRule(people);
  return { own, text: `${intro}${rule}]\n\n${own}` };
};

/** What the agent reads from a collaborator, and the context that shows their own words. */
export const collaboratorAttribution = (
  { name, subject }: { readonly name: string; readonly subject: string },
  text: string,
  forced = false,
) => {
  // Naming the host here made Haiku read collaborators' doubts as addressed to them.
  const { own, text: prompt } = attributed(
    `[${name}, a collaborator the owner shared this thread with, wrote the message below. `,
    `the owner and ${name}`,
    text,
    forced,
  );
  return { text: prompt, context: { collaboratorFork: { name, subject, text: own } } };
};

/**
 * The host's own message in a shared thread names them too; people still see it as the host's.
 * A reply to a waiting message tells the agent it answers a person, and keeps what it answers.
 */
export const hostAttribution = (
  host: string | undefined,
  others: ReadonlyArray<string>,
  text: string,
  forced = false,
  replyTo?: { readonly name: string; readonly text: string },
) => {
  const reply =
    replyTo === undefined
      ? ""
      : ` to ${replyTo.name}, in reply to this message ${replyTo.name} wrote to the owner, which you were not sent: ` +
        `${replyQuote(replyTo.text)}. ` +
        `It answers ${replyTo.name}, not anything you asked, so it is between people, even when it turns down or puts off what ${replyTo.name} asked for, unless it also asks you to do something. ` +
        `It is addressed to ${replyTo.name}, so "you" in it means ${replyTo.name}, not you: whatever it asks of "you" or hands out is ${replyTo.name}'s or the owner's work, not yours; only what it asks of the agent is yours`;
  const { own, text: prompt } = attributed(
    `[${host === undefined ? "The owner of this thread" : `${host}, the owner of this thread,`} wrote the message below${reply}. `,
    [host ?? "the owner", ...others].join(" and "),
    text,
    forced,
  );
  return {
    text: prompt,
    context: {
      collaboratorFork: {
        name: host ?? "",
        text: own,
        host: true as const,
        ...(replyTo === undefined ? {} : { replyTo }),
      },
    },
  };
};

const mentionsJson = Schema.fromJsonString(Schema.Array(PersonMentionFork));
const decodeMentions = Schema.decodeUnknownOption(mentionsJson);
const encodeMentions = Schema.encodeEffect(mentionsJson);

interface MessageRow {
  readonly id: string;
  readonly thread_id: string;
  readonly subject: string;
  readonly collaborator_name: string;
  readonly text: string;
  readonly submitted_at: string;
  readonly outcome: string | null;
  readonly force_reply: number | null;
  readonly asks_access: string | null;
  readonly attachments_json: string | null;
  readonly mentions_json: string | null;
}

const fromRow = (row: MessageRow): CollaboratorMessageFork => ({
  id: row.id,
  threadId: ThreadId.make(row.thread_id),
  subject: row.subject,
  name: row.collaborator_name,
  text: row.text,
  submittedAt: row.submitted_at,
  outcome: row.outcome === "dismissed" || row.outcome === "granted" ? row.outcome : undefined,
  ...(row.force_reply === 1 ? { forceReplyFork: true as const } : {}),
  ...(row.asks_access === "send" ? { asksAccessFork: "send" as const } : {}),
  ...attachmentsFromColumnFork(row.attachments_json),
  ...Option.match(decodeMentions(row.mentions_json), {
    onNone: () => ({}),
    onSome: (mentionsFork) => ({ mentionsFork }),
  }),
});

/** A failed delivery on the thread, naming the step that failed where one does. */
const failed =
  (threadId: ThreadId, operation?: CollaboratorMessageDeliveryErrorFork["operation"]) =>
  (cause: unknown) =>
    new CollaboratorMessageDeliveryErrorFork({ operation, threadId, cause });

/** Who asked, for which thread: the host's grant gives them Can send there. */
export type GrantAccessFork = (ask: {
  readonly subject: string;
  readonly name: string;
  readonly threadId: ThreadId;
}) => Effect.Effect<void, CollaboratorShareErrorFork>;

/**
 * `people` names the host and a thread's collaborators, for the host's reply to the agent;
 * `grant` answers an ask for access.
 */
export const makeCollaboratorMessages = Effect.fn("makeCollaboratorMessages")(function* (
  people: (threadId: string) => Effect.Effect<{
    readonly host: string | undefined;
    readonly others: ReadonlyArray<string>;
  }>,
  grant: GrantAccessFork,
  validateMentions: (
    threadId: string,
    sender: string,
    selected: readonly PersonMentionFork[] | undefined,
  ) => Effect.Effect<readonly PersonMentionFork[], EnvironmentAuthorizationError>,
) {
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
  const random = yield* SecureRandom.SecureRandom;
  const stored = yield* makeStoredAttachmentsFork;
  // One change at a time: two tabs cannot both send one message, and a submit cannot slip
  // between an unshare's purge and its freeze.
  const lock = (yield* Semaphore.make(1)).withPermits(1);

  const read = sql<MessageRow>`
  SELECT id, thread_id, subject, collaborator_name, text, submitted_at, outcome, force_reply,
    asks_access, attachments_json, mentions_json
  FROM fork_collaborator_messages ORDER BY submitted_at
`.pipe(Effect.map((rows) => rows.map(fromRow)));
  const ref = yield* SubscriptionRef.make(yield* read.pipe(Effect.orDie));
  const reload = read.pipe(Effect.flatMap((next) => SubscriptionRef.set(ref, next)));
  // A send or reply that landed under the message's id, maybe before its row's delete failed.
  const landed = Effect.fn("CollaboratorMessagesFork.landed")(function* (
    messageId: string,
    threadId: ThreadId,
  ) {
    const receipt = yield* receipts
      .getByCommandId(CommandId.make(collaboratorMessageCommandId(messageId)))
      .pipe(Effect.mapError(failed(threadId, "read-receipt")));
    return Option.exists(receipt, (found) => found.status === "accepted");
  });

  const submit = Effect.fn("CollaboratorMessagesFork.submit")(function* (input: {
    readonly subject: string;
    readonly name: string;
    readonly threadId: ThreadId;
    readonly text?: string | undefined;
    readonly id?: string | undefined;
    readonly forceReplyFork?: true | undefined;
    readonly asksAccessFork?: "send" | undefined;
    readonly attachments?: ReadonlyArray<ChatAttachment> | undefined;
    readonly mentionsFork?: readonly PersonMentionFork[] | undefined;
  }) {
    const mentions = yield* validateMentions(
      input.threadId,
      input.subject,
      personMentionTransportFork(
        input.text ?? "",
        personMentionRecordsFromTransportFork(input.mentionsFork),
      ),
    );
    const messages = yield* SubscriptionRef.get(ref);
    const mine = ({ subject, threadId, outcome }: CollaboratorMessageFork) =>
      subject === input.subject && threadId === input.threadId && outcome === undefined;
    // Asking again while an ask waits changes nothing.
    if (input.asksAccessFork && messages.some((m) => mine(m) && m.asksAccessFork)) return;
    // A flush from their queue may repeat after a lost reply: it already waits here, or it went
    // out under the id both delivery paths share.
    if (messages.some(({ id, subject }) => id === input.id && subject === input.subject)) return;
    if (input.id !== undefined) {
      const sent = yield* receipts
        .getByCommandId(CommandId.make(collaboratorMessageCommandId(input.id)))
        .pipe(Effect.mapError(failed(input.threadId)));
      if (Option.exists(sent, (r) => r.status === "accepted" && r.threadId === input.threadId)) {
        return;
      }
      // A rejected id replays its rejection forever; the sender edits it to try again.
      if (Option.isSome(sent)) return yield* failed(input.threadId)(sent.value.error);
    }
    if (messages.filter(mine).length >= GUEST_PENDING_MESSAGE_LIMIT) {
      return yield* new CollaboratorMessageBusyErrorFork({ threadId: input.threadId });
    }
    const id = input.id ?? (yield* random.uuidV4().pipe(Effect.mapError(failed(input.threadId))));
    const submittedAt = DateTime.formatIso(yield* DateTime.now);
    const kept = yield* stored
      .store(input.threadId, input.attachments)
      .pipe(Effect.mapError(failed(input.threadId, "claim-attachments")));
    const mentionsJson = yield* encodeMentions(mentions).pipe(
      Effect.mapError(failed(input.threadId, "record-message")),
    );
    const attachmentsJson = attachmentsColumnFork(kept.attachments);
    yield* sql`
    INSERT INTO fork_collaborator_messages
      (id, thread_id, subject, collaborator_name, text, submitted_at, force_reply, asks_access, attachments_json, mentions_json)
    VALUES (${id}, ${input.threadId}, ${input.subject}, ${input.name}, ${input.text ?? ""}, ${submittedAt}, ${input.forceReplyFork ? 1 : null}, ${input.asksAccessFork ?? null}, ${attachmentsJson}, ${mentions.length === 0 ? null : mentionsJson})
  `.pipe(
      Effect.onError(() => stored.removePaths(kept.claimedPaths)),
      Effect.mapError(failed(input.threadId, "record-message")),
    );
    yield* reload.pipe(Effect.mapError(failed(input.threadId, "read-messages")));
  });

  /**
   * `subject` null is the host, who sends, dismisses or replies to a waiting message; a
   * collaborator may only remove their own, withdrawing it while it waits or clearing it once
   * dismissed.
   */
  const resolve = Effect.fn("CollaboratorMessagesFork.resolve")(function* (
    input: CollaboratorResolveMessageInputFork,
    subject: string | null,
  ) {
    const message = (yield* SubscriptionRef.get(ref)).find(
      (candidate) =>
        candidate.id === input.messageId &&
        candidate.threadId === input.threadId &&
        (subject === null ? candidate.outcome === undefined : candidate.subject === subject),
    );
    if (message === undefined) {
      return yield* new CollaboratorMessageMissingErrorFork({ messageId: input.messageId });
    }
    // An ask carries no words to reply to.
    if (message.asksAccessFork && input.decision === "reply") {
      return yield* new CollaboratorAskReplyErrorFork({ messageId: input.messageId });
    }
    if (message.asksAccessFork && input.decision === "send" && subject === null) {
      yield* grant(message).pipe(Effect.mapError(failed(input.threadId, "grant-access")));
      yield* sql`UPDATE fork_collaborator_messages SET outcome = 'granted' WHERE id = ${message.id}`.pipe(
        Effect.mapError(failed(input.threadId, "record-outcome")),
      );
      yield* reload.pipe(Effect.mapError(failed(input.threadId, "read-messages")));
      return;
    }
    // Read before the outcome write, so a failed read leaves the row to retry.
    const sent = yield* landed(message.id, input.threadId);
    if (input.decision !== "dismiss" && subject === null) {
      const reply = input.decision === "reply";
      // A reply answers the person, so a forced ask on the request does not carry over.
      const forced = !reply && message.forceReplyFork === true;
      const attribution =
        input.decision === "reply"
          ? yield* people(message.threadId).pipe(
              // A team thread's requester reads it with no hand share naming them.
              Effect.map(({ host, others }) =>
                hostAttribution(host, [...new Set([...others, message.name])], input.text, false, {
                  name: message.name,
                  text: message.text,
                }),
              ),
            )
          : collaboratorAttribution(message, message.text, forced);
      const selectedMentions = yield* validateMentions(
        message.threadId,
        reply ? "host" : message.subject,
        personMentionTransportFork(
          reply ? input.text : message.text,
          personMentionRecordsFromTransportFork(reply ? input.mentionsFork : message.mentionsFork),
        ),
      );
      const context: OrchestrationMessageContext = {
        version: 1,
        records: personMentionRecordsFromTransportFork(selectedMentions),
        ...(forced ? { forceReplyFork: true as const } : {}),
        collaboratorFork: reply
          ? attribution.context.collaboratorFork
          : { ...attribution.context.collaboratorFork, sentByHost: true },
      };
      // Ids from the message, so a retry after a failed delete skips the send it already made;
      // a reply shares it, so a repeat flush of the request it answers stays delivered.
      const commandId = CommandId.make(collaboratorMessageCommandId(message.id));
      // A reply's files are the host's fresh uploads; claimed here, as a request's were at submit.
      const kept = sent
        ? null
        : reply
          ? yield* stored
              .store(message.threadId, input.attachments)
              .pipe(Effect.mapError(failed(input.threadId, "claim-attachments")))
          : { attachments: message.attachments ?? [], claimedPaths: [] };
      if (kept !== null) {
        yield* threads
          .dispatch({
            type: "message.dispatch",
            commandId,
            threadId: message.threadId,
            messageId: MessageId.make(collaboratorMessageCommandId(message.id)),
            text: attribution.text,
            context,
            attachments: kept.attachments,
            dispatchMode: { type: "queue_after_active" },
            createdBy: "user",
            creationSource: "server",
          })
          .pipe(
            Effect.onError(() => stored.removePaths(kept.claimedPaths)),
            Effect.mapError(failed(input.threadId, "dispatch-message")),
          );
        // A reply carries its own files, so the request's go now: a retry after a failed delete
        // cannot tell this landed reply from a landed send, whose files it keeps.
        if (reply) yield* stored.remove(message.attachments);
      }
    }
    yield* (
      input.decision === "dismiss" && subject === null
        ? sql`UPDATE fork_collaborator_messages SET outcome = 'dismissed', attachments_json = NULL WHERE id = ${message.id}`
        : sql`DELETE FROM fork_collaborator_messages WHERE id = ${message.id}`
    ).pipe(Effect.mapError(failed(input.threadId, "record-outcome")));
    // The snapshot closes it before its files go, so a failed reload cannot leave it to send.
    yield* SubscriptionRef.update(ref, (messages) =>
      input.decision === "dismiss" && subject === null
        ? messages.map((m) => (m.id === message.id ? { ...m, outcome: "dismissed" as const } : m))
        : messages.filter((m) => m.id !== message.id),
    );
    // A dismissed or withdrawn message's files go unused, unless a send landed with them.
    if (input.decision === "dismiss" && !sent) yield* stored.remove(message.attachments);
    yield* reload.pipe(Effect.mapError(failed(input.threadId, "read-messages")));
  }, lock);

  /**
   * Drops a collaborator's messages on a thread they no longer share, or, on leaving, only their
   * waiting ask for Can send, so a later grant cannot rejoin them.
   */
  // Untraced: its callers, `setJoined` and `endShare`, trace it.
  const drop = Effect.fnUntraced(function* (subject: string, threadId: string, asksOnly = false) {
    const thread = ThreadId.make(threadId);
    const gone = (yield* SubscriptionRef.get(ref)).filter(
      (message) =>
        message.subject === subject &&
        message.threadId === threadId &&
        (!asksOnly || (message.asksAccessFork && message.outcome === undefined)),
    );
    if (gone.length === 0) return;
    const unused = yield* Effect.filter(gone, (message) =>
      (message.attachments ?? []).length === 0
        ? Effect.succeed(false)
        : Effect.map(landed(message.id, thread), (sent) => !sent),
    );
    yield* sql`DELETE FROM fork_collaborator_messages WHERE ${sql.in(
      "id",
      gone.map((message) => message.id),
    )}`.pipe(Effect.mapError(failed(thread, "drop-messages")));
    yield* SubscriptionRef.update(ref, (messages) => messages.filter((m) => !gone.includes(m)));
    yield* stored.remove(unused.flatMap((message) => message.attachments ?? []));
    yield* reload.pipe(Effect.mapError(failed(thread, "read-messages")));
  });

  /**
   * A merged duplicate's messages go to the subject it merged into. Outside the lock: its caller's
   * transaction holds the database, which a locked submit may be waiting for.
   */
  const move = Effect.fn("CollaboratorMessagesFork.move")(function* (from: string, to: string) {
    yield* sql`UPDATE fork_collaborator_messages SET subject = ${to} WHERE subject = ${from}`;
    yield* reload;
  });

  return {
    /** Runs `effect` alone; `submit` and `drop` run only inside it, with the share check. */
    exclusive: lock,
    submit,
    resolve,
    drop,
    move,
    /** The messages a session may see, re-emitted whenever any changes or `access` emits. */
    visible: (
      visibleTo: (message: CollaboratorMessageFork) => Effect.Effect<boolean>,
      access: Stream.Stream<unknown>,
    ): Stream.Stream<ReadonlyArray<CollaboratorMessageFork>> =>
      Stream.zipLatest(SubscriptionRef.changes(ref), access).pipe(
        Stream.mapEffect(([messages]) => Effect.filter(messages, visibleTo)),
      ),
  };
});
