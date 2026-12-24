import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import type { CollaboratorAccessFork } from "@t3tools/contracts/collaborator.fork";
import {
  EventId,
  NodeId,
  ProviderSessionId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { makeThread, threadCreatedEvent } from "../../testkit/PersistenceFixtures.ts";
import { makePersistenceLayers } from "../../testkit/PersistenceLayers.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import type { CollaboratorShare } from "./CollaboratorShares.fork.ts";
import { followInputRecipientsFork, InputRecipientsFork } from "./inputRecipients.fork.ts";

const { layerAll } = makePersistenceLayers();
const threadId = ThreadId.make("thread:asked");
const sam = { subject: "colleague:sam", name: "Sam" };

const sharesWith = (access: CollaboratorAccessFork): ReadonlyMap<string, CollaboratorShare> =>
  new Map([
    [
      sam.subject,
      {
        name: sam.name,
        threadIds: new Map([[threadId, access]]),
        frozen: new Map(),
        since: new Map(),
      },
    ],
  ]);

it.effect("addresses a question in either write order, and again when access changes", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const now = yield* DateTime.now;
    let shares = sharesWith("send");
    const recipients = yield* InputRecipientsFork;
    recipients.resolve = (id, text) =>
      Effect.sync(() =>
        text === undefined
          ? []
          : text.includes("@Sam") && shares.get(sam.subject)?.threadIds.get(id) === "send"
            ? [sam]
            : undefined,
      );
    yield* sink.write({ events: [threadCreatedEvent("thread", makeThread(threadId, now))] });

    let sequence = 0;
    const base = () => ({ id: EventId.make(`asked:${++sequence}`), threadId, occurredAt: now });
    const ask = (key: string, question: string) => {
      const nodeId = NodeId.make(`node:${key}`);
      const id = RuntimeRequestId.make(`request:${key}`);
      const request: OrchestrationV2RuntimeRequest = {
        id,
        nodeId,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "user_input",
        status: "pending",
        responseCapability: { type: "live", providerSessionId: ProviderSessionId.make("session") },
        createdAt: now,
        resolvedAt: null,
      };
      const item: OrchestrationV2TurnItem = {
        id: TurnItemId.make(`item:${key}`),
        threadId,
        runId: null,
        nodeId,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "waiting",
        title: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
        type: "user_input_request",
        requestId: id,
        questions: [{ id: "q", header: "Pick", question, options: [] }],
      };
      return {
        id,
        request: (
          status: OrchestrationV2RuntimeRequest["status"] = "pending",
        ): OrchestrationV2DomainEvent => ({
          ...base(),
          type: "runtime-request.updated",
          nodeId,
          payload: { ...request, status },
        }),
        item: (): OrchestrationV2DomainEvent => ({
          ...base(),
          type: "turn-item.updated",
          nodeId,
          payload: item,
        }),
      };
    };
    const needed = (id: RuntimeRequestId) =>
      projections.getRuntimeRequest(threadId, id).pipe(Effect.map((row) => row?.neededFork));

    const requestFirst = ask("request-first", "@Sam, which region?");
    yield* sink.write({ events: [requestFirst.request()] });
    assert.deepStrictEqual(yield* needed(requestFirst.id), []);
    yield* sink.write({ events: [requestFirst.item()] });
    assert.deepStrictEqual(yield* needed(requestFirst.id), [sam]);
    const itemFirst = ask("item-first", "@Sam, which region?");
    yield* sink.write({ events: [itemFirst.item()] });
    yield* sink.write({ events: [itemFirst.request()] });
    assert.deepStrictEqual(yield* needed(itemFirst.id), [sam]);
    assert.deepStrictEqual(
      (yield* projections.getThreadShell(threadId))?.pendingRuntimeRequest?.neededFork,
      [sam],
    );
    const unnamed = ask("unnamed", "Which region?");
    yield* sink.write({ events: [unnamed.request()] });
    yield* sink.write({ events: [unnamed.item()] });
    assert.isUndefined(yield* needed(unnamed.id));

    // Answered between the read of a share change and its write: the restamp must not reopen it.
    yield* sink.write({ events: [itemFirst.request("resolved")] });
    yield* sink.write({
      events: [{ ...itemFirst.request(), id: EventId.make("fork:input-recipients:late") }],
    });
    assert.strictEqual(
      (yield* projections.getRuntimeRequest(threadId, itemFirst.id))?.status,
      "resolved",
    );

    // Asked before the sink knew who shares, as across an upgrade: the first pass addresses it.
    const { resolve } = recipients;
    delete recipients.resolve;
    const older = ask("older", "@Sam, which region?");
    yield* sink.write({ events: [older.item(), older.request()] });
    assert.isUndefined(yield* needed(older.id));
    recipients.resolve = resolve;

    const changes = yield* Queue.unbounded<ReadonlyMap<string, CollaboratorShare>>();
    const written = yield* Queue.unbounded<void>();
    let failing = false;
    yield* followInputRecipientsFork({
      sql,
      eventSink: {
        write: (input) =>
          (failing ? Effect.fail("write failed" as never) : sink.write(input)).pipe(
            Effect.ensuring(Queue.offer(written, undefined)),
          ),
      },
      changes: Stream.fromQueue(changes),
    }).pipe(Effect.forkScoped);
    const pass = Effect.fnUntraced(function* (access: CollaboratorAccessFork, writes: number) {
      shares = sharesWith(access);
      yield* Queue.offer(changes, shares);
      yield* Queue.takeN(written, writes);
    });
    yield* pass("send", 3);
    assert.deepStrictEqual(yield* needed(older.id), [sam]);
    failing = true;
    yield* pass("approve", 1);
    failing = false;
    yield* TestClock.adjust("1 second");
    yield* Queue.takeN(written, 3);
    assert.isUndefined(yield* needed(older.id));
    yield* pass("send", 3);
    assert.deepStrictEqual(yield* needed(older.id), [sam]);
    delete recipients.resolve;
  }).pipe(Effect.provide(Layer.merge(layerAll, NodeCrypto.layerSecureRandom))),
);
