// Fork-only (colleague-collab): an open question carries who may be waited on, the people its text
// names with `@Name`, so every client reads one answer from the shell. No one named is the host.
import type { CollaboratorFork } from "@t3tools/contracts/collaborator.fork";
import { EventId, type RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2DomainEvent,
  OrchestrationV2RuntimeRequestJson,
  OrchestrationV2UserInputQuestion,
} from "@t3tools/contracts/orchestrationV2";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type * as SqlClient from "effect/sql/SqlClient";

import type { EventSinkV2Shape } from "../orchestration-v2/EventSink.ts";
import type { ProjectionStoreV2Shape } from "../orchestration-v2/ProjectionStore.ts";
import type { CollaboratorShare } from "./CollaboratorShares.fork.ts";

type Recipients = ReadonlyArray<CollaboratorFork>;
type Shares = ReadonlyMap<string, CollaboratorShare>;
type RequestEvent = Extract<OrchestrationV2DomainEvent, { type: "runtime-request.updated" }>;

/** Set by the collaborator session, which knows the shares; the event sink is built before it. */
export const InputRecipientsFork = Context.Reference<{
  /** `text` is undefined until the question's own item is written. */
  resolve?: (threadId: ThreadId, text: string | undefined) => Effect.Effect<Recipients | undefined>;
}>("t3/fork/InputRecipientsFork", { defaultValue: () => ({}) });

const decodeQuestions = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(OrchestrationV2UserInputQuestion)),
);
const decodeRequest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2RuntimeRequestJson),
);
const sameRecipients = (a: Recipients | undefined, b: Recipients | undefined) =>
  a?.length === b?.length &&
  (a ?? []).every(
    ({ subject, name }, index) => b?.[index]?.subject === subject && b[index].name === name,
  );
const RESTAMP = "fork:input-recipients:";
const isOpenQuestion = (event: OrchestrationV2DomainEvent): event is RequestEvent =>
  event.type === "runtime-request.updated" &&
  event.payload.kind === "user_input" &&
  event.payload.status === "pending";

/**
 * Stamps open questions as they are written, inside the sink's transaction, so no client sees one
 * unaddressed. Providers write the request and its text in either order; the later one stamps.
 */
export const withInputRecipientsFork =
  <Args extends unknown[], A, E, R>(
    sql: SqlClient.SqlClient,
    projections: Pick<ProjectionStoreV2Shape, "getRuntimeRequest">,
    normalize: (
      events: ReadonlyArray<OrchestrationV2DomainEvent>,
      ...args: Args
    ) => Effect.Effect<A, E, R>,
  ) =>
  (events: ReadonlyArray<OrchestrationV2DomainEvent>, ...args: Args) =>
    events.some(
      (event) =>
        isOpenQuestion(event) ||
        (event.type === "turn-item.updated" && event.payload.type === "user_input_request"),
    )
      ? stamp(sql, projections, events).pipe(Effect.flatMap((next) => normalize(next, ...args)))
      : normalize(events, ...args);

const stamp = Effect.fn("InputRecipientsFork.stamp")(function* (
  sql: SqlClient.SqlClient,
  projections: Pick<ProjectionStoreV2Shape, "getRuntimeRequest">,
  events: ReadonlyArray<OrchestrationV2DomainEvent>,
) {
  const { resolve } = yield* InputRecipientsFork;
  if (resolve === undefined) return events;
  const written = new Map<RuntimeRequestId, string>();
  for (const { type, payload } of events) {
    if (type === "turn-item.updated" && payload.type === "user_input_request")
      written.set(
        payload.requestId,
        payload.questions.map(({ question }) => question).join("\n\n"),
      );
  }
  const storedText = Effect.fnUntraced(function* (threadId: ThreadId, requestId: string) {
    const [row] = yield* sql<{ readonly questions: string }>`
      SELECT json_extract(payload_json, '$.questions') AS questions
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ${threadId} AND type = 'user_input_request'
        AND json_extract(payload_json, '$.requestId') = ${requestId}
      ORDER BY ordinal DESC LIMIT 1
    `;
    if (row === undefined) return undefined;
    return (yield* decodeQuestions(row.questions)).map(({ question }) => question).join("\n\n");
  });
  const addressed = Effect.fnUntraced(function* (event: RequestEvent) {
    const { neededFork: before, ...request } = event.payload;
    const text = written.get(request.id) ?? (yield* storedText(event.threadId, request.id));
    const neededFork = yield* resolve(event.threadId, text);
    return {
      changed: !sameRecipients(before, neededFork),
      event: { ...event, payload: { ...request, ...(neededFork && { neededFork }) } },
    };
  });

  const next: OrchestrationV2DomainEvent[] = [];
  const requested = new Set(
    events.flatMap((event) => (event.type === "runtime-request.updated" ? [event.payload.id] : [])),
  );
  for (const event of events) {
    if (isOpenQuestion(event)) {
      if (!event.id.startsWith(RESTAMP)) {
        next.push((yield* addressed(event)).event);
        continue;
      }
      // Answered since the share change was read: a restamp never reopens it.
      const current = yield* projections.getRuntimeRequest(event.threadId, event.payload.id);
      if (current?.status !== "pending") continue;
      const restamped = yield* addressed({ ...event, payload: current });
      if (restamped.changed) next.push(restamped.event);
      continue;
    }
    next.push(event);
    if (
      event.type !== "turn-item.updated" ||
      event.payload.type !== "user_input_request" ||
      requested.has(event.payload.requestId)
    )
      continue;
    const current = yield* projections.getRuntimeRequest(event.threadId, event.payload.requestId);
    if (current?.status !== "pending") continue;
    const { type: _type, payload: _payload, ...base } = event;
    const late = yield* addressed({
      ...base,
      id: EventId.make(`${event.id}:recipients`),
      type: "runtime-request.updated",
      nodeId: current.nodeId,
      payload: current,
    });
    if (late.changed) next.push(late.event);
  }
  return next;
});

/** Each thread's people and access, to tell which threads a share change touched. */
const threadPeople = (shares: Shares) => {
  const threads = new Map<string, string>();
  for (const [subject, { name, threadIds }] of shares) {
    for (const [threadId, access] of threadIds)
      threads.set(
        threadId,
        `${threads.get(threadId) ?? ""}${JSON.stringify([subject, name, access])}`,
      );
  }
  return threads;
};

/**
 * Readdresses open questions when who can answer them changes. The first emission covers every
 * shared thread, for questions asked before this ran.
 */
export const followInputRecipientsFork = Effect.fn("InputRecipientsFork.follow")(function* (input: {
  readonly sql: SqlClient.SqlClient;
  readonly eventSink: Pick<EventSinkV2Shape, "write">;
  readonly changes: Stream.Stream<Shares>;
}) {
  const { sql, eventSink } = input;
  const random = yield* SecureRandom.SecureRandom;
  let before = threadPeople(new Map());
  yield* input.changes.pipe(
    Stream.runForEach((shares) =>
      Effect.gen(function* () {
        const after = threadPeople(shares);
        const touched = new Set(
          [...before.keys(), ...after.keys()].filter((id) => before.get(id) !== after.get(id)),
        );
        if (touched.size === 0) return;
        const open = yield* sql<{ readonly thread_id: string; readonly payload_json: string }>`
          SELECT thread_id, payload_json FROM orchestration_v2_projection_runtime_requests
          WHERE status = 'pending' AND kind = 'user_input' AND ${sql.in("thread_id", [...touched])}
        `;
        for (const row of open) {
          const payload = yield* decodeRequest(row.payload_json);
          yield* eventSink.write({
            events: [
              {
                id: EventId.make(`${RESTAMP}${yield* random.uuidV4()}`),
                type: "runtime-request.updated",
                threadId: ThreadId.make(row.thread_id),
                nodeId: payload.nodeId,
                occurredAt: yield* DateTime.now,
                payload,
              },
            ],
          });
        }
        before = after;
      }).pipe(
        Effect.retry({ schedule: Schedule.spaced("1 second"), times: 5 }),
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not readdress open questions", { cause }),
        ),
      ),
    ),
  );
});
