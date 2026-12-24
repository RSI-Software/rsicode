import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  OrchestrationV2RuntimeRequest,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type {
  ProviderThreadId,
  RunId,
  ThreadId,
  ProviderSessionId,
} from "@t3tools/contracts/baseSchemas";
import type {
  ProviderAdapterEvent,
  ProviderAdapterSessionRuntime,
} from "@t3tools/provider-core/server/ProviderAdapter";
import type { KeyedLock } from "@t3tools/shared/KeyedLock";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberSet from "effect/FiberSet";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";

import type { ProjectionStoreV2 } from "./ProjectionStore.ts";
import type { LiveSessionEntry } from "./ProviderSessionManager.ts";

/** A deliberate teardown ends owned turns without reporting a provider failure. */
const detachedTurnEventsFork = (
  projection: Pick<OrchestrationV2ThreadProjection, "providerThreads" | "providerTurns" | "runs">,
  sessionId: ProviderSessionId,
): ReadonlyArray<ProviderAdapterEvent> =>
  projection.providerTurns.flatMap((turn) => {
    const owner = projection.providerThreads.find(
      (thread) => thread.id === turn.providerThreadId && thread.providerSessionId === sessionId,
    );
    const run = projection.runs.find(
      (candidate) =>
        candidate.activeAttemptId === turn.runAttemptId && candidate.status === "running",
    );
    if (
      turn.status !== "running" ||
      turn.runAttemptId === null ||
      owner === undefined ||
      run === undefined
    )
      return [];
    return [
      {
        type: "turn.terminal",
        driver: owner.driver,
        providerThreadId: owner.id,
        providerTurnId: turn.id,
        runOrdinal: run.ordinal,
        status: "interrupted",
        failure: null,
        threadDisposition: "reusable",
      },
    ];
  });

/** Read only pending requests and their owners; Stop need not pull in old turn history. */
export const cancelStoppedRuntimeRequestsFork = Effect.fn(
  "providerSessionDetach.cancelStoppedRuntimeRequestsFork",
)(function* <E>(input: {
  threadId: ThreadId;
  runIds?: ReadonlySet<RunId>;
  includeRunless?: boolean;
  projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadRecords">;
  pendingRequests?: ReadonlyArray<OrchestrationV2RuntimeRequest>;
  now: DateTime.Utc;
  emit: <Event extends OrchestrationV2DomainEvent>(
    event: Omit<Event, "id">,
  ) => Effect.Effect<unknown, E>;
}) {
  const { projectionStore, threadId } = input;
  const requests =
    input.pendingRequests ??
    (yield* projectionStore.getThreadRecords(threadId, ["runtimeRequests"], {
      runtimeRequestStatuses: ["pending"],
    })).runtimeRequests;
  if (requests.length === 0) return;
  const { thread, nodes, turnItems } = yield* projectionStore.getThreadRecords(
    threadId,
    ["nodes", "turnItems"],
    {
      nodeIds: requests.map((request) => request.nodeId),
      turnItemRequestIds: requests.map((request) => request.id),
      turnItemTypes: ["user_input_request", "approval_request"],
      turnItemStatuses: ["pending", "running", "waiting"],
    },
  );
  const ownerIds = nodes.flatMap((node) => (node.runId === null ? [] : [node.runId]));
  const runIds =
    input.runIds ??
    new Set(
      (yield* projectionStore.getThreadRecords(threadId, ["runs"], { runIds: ownerIds })).runs
        .filter(
          (run) => !["queued", "preparing", "starting", "running", "waiting"].includes(run.status),
        )
        .map((run) => run.id),
    );
  for (const request of requests) {
    const node = nodes.find((candidate) => candidate.id === request.nodeId);
    if (
      request.status !== "pending" ||
      // Delegated completion dismisses only questions owned by the task's run chain.
      (thread.lineage.relationshipToParent === "subagent" &&
        thread.forkedFrom?.type === "node" &&
        request.kind === "user_input" &&
        request.responseCapability.type === "message") ||
      (node?.runId == null ? !input.includeRunless : !runIds.has(node.runId))
    )
      continue;
    const base = { threadId: input.threadId, nodeId: request.nodeId, occurredAt: input.now };
    yield* input.emit<Extract<OrchestrationV2DomainEvent, { type: "runtime-request.updated" }>>({
      ...base,
      type: "runtime-request.updated",
      payload: {
        ...request,
        status: "cancelled",
        resolvedAt: input.now,
        responseCapability: { type: "not_resumable", reason: "The owning work was stopped." },
      },
    });
    if (node !== undefined && ["pending", "running", "waiting"].includes(node.status)) {
      yield* input.emit<Extract<OrchestrationV2DomainEvent, { type: "node.updated" }>>({
        ...base,
        type: "node.updated",
        payload: { ...node, status: "cancelled", completedAt: input.now },
      });
    }
    for (const item of turnItems) {
      if (
        (item.type !== "user_input_request" && item.type !== "approval_request") ||
        item.requestId !== request.id
      )
        continue;
      yield* input.emit<Extract<OrchestrationV2DomainEvent, { type: "turn-item.updated" }>>({
        ...base,
        type: "turn-item.updated",
        payload: { ...item, status: "cancelled", completedAt: input.now, updatedAt: input.now },
      });
    }
  }
});

/** A detach whose session entry is already gone has nothing left to detach. */
export const detachedEntryGoneFork = (entry: LiveSessionEntry | undefined): entry is undefined =>
  entry === undefined;

/** A single-thread session whose last attached thread detaches is released whole. */
export const detachReleasesLastThreadFork = (entry: LiveSessionEntry, threadId: ThreadId) =>
  !entry.supportsMultipleProviderThreads &&
  entry.attachedThreadIds.size === 1 &&
  entry.attachedThreadIds.has(threadId);

interface ReleasedToolCallsFork {
  readonly threadId: ThreadId;
  readonly providerSessionId: ProviderSessionId;
  readonly providerThreadId: ProviderThreadId;
  readonly driver: ProviderDriverKind;
  readonly taskIds: Set<string>;
  readonly lostTasks: never[];
  readonly lostItems: never[];
}

interface DetachRequestCleanupFork {
  readonly entry: LiveSessionEntry;
  readonly reason: "manual_shutdown";
  readonly releasedAt: DateTime.Utc;
}

interface DeferredTeardownFork {
  readonly providerSessionId: ProviderSessionId;
  readonly threadId: ThreadId;
  readonly detached: LiveSessionEntry;
  readonly handoffId: ProviderThreadId | undefined;
}

/**
 * Fork detach and release fault tolerance, built on the session manager's own
 * internals: deliberate-release turn endings, detached-thread tool and request
 * cleanup, and the deferred native teardown retry.
 */
export const makeProviderSessionDetachFork = <ToolCallError, RequestError, UnloadError>(deps: {
  readonly sessions: Ref.Ref<Map<string, LiveSessionEntry>>;
  readonly sessionKey: (providerSessionId: ProviderSessionId) => string;
  readonly sessionOpen: KeyedLock<ProviderSessionId>;
  readonly threadAttachment: KeyedLock<string>;
  readonly threadAttachmentKey: (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly threadId: ThreadId;
  }) => string;
  readonly releaseRecordRetries: FiberSet.FiberSet<unknown, unknown>;
  readonly projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadRecords">;
  readonly publishTurnEvent: (
    subscribers: LiveSessionEntry["eventSubscribers"],
    event: ProviderAdapterEvent,
  ) => Effect.Effect<void>;
  readonly writeReleasedToolCallEvents: (
    released: ReleasedToolCallsFork,
    releasedAt: DateTime.Utc,
  ) => Effect.Effect<void, ToolCallError>;
  readonly writeReleasedRuntimeRequestEvents: (
    input: DetachRequestCleanupFork,
  ) => Effect.Effect<void, RequestError>;
  readonly logReleaseFailure: (
    providerSessionId: ProviderSessionId,
  ) => <E, R>(release: Effect.Effect<void, E, R>) => Effect.Effect<void, never, R>;
  readonly unloadUnattachedProviderThreads: (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly threadId: ThreadId;
    readonly runtime: ProviderAdapterSessionRuntime;
    readonly unloadThread: ProviderAdapterSessionRuntime["unloadThread"];
    readonly providerThreads: ReadonlyArray<OrchestrationV2ProviderThread>;
    readonly keepWithPendingWork: boolean;
  }) => Effect.Effect<void, UnloadError>;
}) => {
  // Mirrors the session manager's release-record retry: the same fiber set, an
  // exponential 1s to 30s policy, a 1s initial delay.
  const scheduleRetry = <E>(attempt: Effect.Effect<void, E, never>) =>
    attempt.pipe(
      // oxlint-disable-next-line t3code/no-unbounded-retry -- Stranded requests need release records; the session manager's fiber set stops retries on scope close.
      Effect.retry({
        schedule: Schedule.exponential("1 second").pipe(
          Schedule.modifyDelay(({ duration }) =>
            Effect.succeed(Duration.min(duration, Duration.seconds(30))),
          ),
        ),
      }),
      Effect.delay("1 second"),
      FiberSet.run(deps.releaseRecordRetries),
    );

  const ownedProviderThreadsBySession = (
    projection: {
      readonly providerThreads: ReadonlyArray<OrchestrationV2ProviderThread>;
    },
    providerSessionId: ProviderSessionId,
  ) =>
    new Map(
      projection.providerThreads
        .filter((thread) => thread.providerSessionId === providerSessionId)
        .map((thread) => [thread.id, thread] as const),
    );

  const interruptDetachedTurns = Effect.fn("providerSessionDetach.interruptDetachedTurns")(
    function* (
      exposedRuntime: ProviderAdapterSessionRuntime,
      providerSessionId: ProviderSessionId,
      threadId: ThreadId,
      providerThreads: ReadonlyMap<ProviderThreadId, OrchestrationV2ProviderThread>,
      providerTurns: ReadonlyArray<OrchestrationV2ProviderTurn>,
    ) {
      yield* Effect.forEach(
        providerTurns.filter(
          (turn) => turn.status === "running" && providerThreads.has(turn.providerThreadId),
        ),
        (turn) =>
          exposedRuntime
            .interruptTurn({
              providerThread: providerThreads.get(turn.providerThreadId)!,
              providerTurnId: turn.id,
            })
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("orchestration-v2.driver-session.detach-interrupt-failed", {
                  providerSessionId,
                  threadId,
                  providerTurnId: turn.id,
                  cause,
                }),
              ),
            ),
        { concurrency: 1, discard: true },
      );
    },
  );

  // A detached thread whose request cleanup failed still owns its cutoff
  // and entry snapshot: the retry retires only the stranded requests with
  // the captured cutoff and never writes the shared session's stopped
  // record, so replacement requests keep working meanwhile.
  const detachedRequestCleanupAttempt = Effect.fn(
    "providerSessionDetach.retryDetachedRequestCleanup",
  )(function* (input: {
    readonly requestCleanup: DetachRequestCleanupFork;
    readonly providerSessionId: ProviderSessionId;
  }) {
    const providerSessionId = input.providerSessionId;
    const exit = yield* Effect.exit(
      deps.sessionOpen.withLock(
        providerSessionId,
        deps
          .writeReleasedRuntimeRequestEvents(input.requestCleanup)
          .pipe(input.requestCleanup.entry.requestEventPermit.withPermits(1)),
      ),
    );
    if (Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause)) return yield* exit;
    yield* Effect.logWarning("orchestration-v2.driver-session.detach-request-cleanup-failed", {
      providerSessionId,
      cause: exit.cause,
    });
    // A failed SQL commit is a defect, so every failure but interruption
    // is retried.
    return yield* Effect.fail(exit.cause);
  });

  const readDetachedThread = (input: {
    readonly threadId: ThreadId;
    readonly providerSessionId: ProviderSessionId;
  }) =>
    deps.projectionStore
      .getThreadRecords(input.threadId, ["providerThreads", "providerTurns"], {
        runningProviderTurnsOnly: true,
        providerThreadSessionId: input.providerSessionId,
      })
      .pipe(
        Effect.catchTags({
          ProjectionStoreThreadNotFoundError: () =>
            Effect.succeed({ providerThreads: [], providerTurns: [] }),
        }),
      );

  // A thread-record failure in shared detach skips the inline teardown. The retry re-reads
  // under the attachment lock: an earlier replacement keeps its state, a gone runtime or
  // thread row ends it, and a read failure propagates so the shared schedule retries.
  const detachedThreadTeardownAttempt = Effect.fn(
    "providerSessionDetach.retryDetachedThreadTeardown",
  )(function* (input: DeferredTeardownFork) {
    const exit = yield* Effect.exit(
      deps.threadAttachment.withLock(
        deps.threadAttachmentKey(input),
        Effect.gen(function* () {
          const entry = (yield* Ref.get(deps.sessions)).get(
            deps.sessionKey(input.providerSessionId),
          );
          if (
            entry?.runtime !== input.detached.runtime ||
            entry.attachedThreadIds.has(input.threadId)
          ) {
            return;
          }
          const projection = yield* readDetachedThread(input);
          const providerThreads = ownedProviderThreadsBySession(
            projection,
            input.providerSessionId,
          );
          const candidates = [...providerThreads.values()].filter(
            (thread) => thread.id !== input.handoffId,
          );
          // Only the detached app thread's attachment is locked here.
          const owned = new Map(
            candidates
              .filter((thread) => (thread.appThreadId ?? input.threadId) === input.threadId)
              .map((thread) => [thread.id, thread] as const),
          );
          yield* interruptDetachedTurns(
            entry.exposedRuntime,
            input.providerSessionId,
            input.threadId,
            owned,
            projection.providerTurns,
          );
          return candidates;
        }),
      ),
    );
    if (Exit.isSuccess(exit)) {
      if (exit.value === undefined) return;
      // The upstream helper takes each owner's lock, including this thread's.
      yield* deps.unloadUnattachedProviderThreads({
        providerSessionId: input.providerSessionId,
        threadId: input.threadId,
        runtime: input.detached.runtime,
        unloadThread: input.detached.exposedRuntime.unloadThread,
        providerThreads: exit.value,
        keepWithPendingWork: input.handoffId !== undefined,
      });
      return;
    }
    if (Cause.hasInterruptsOnly(exit.cause)) return yield* exit;
    yield* Effect.logWarning("orchestration-v2.driver-session.detach-teardown-failed", {
      providerSessionId: input.providerSessionId,
      threadId: input.threadId,
      cause: exit.cause,
    });
    return yield* Effect.fail(exit.cause);
  });

  const publishReleaseTurns = Effect.fn("providerSessionDetach.publishDeliberateReleaseTurns")(
    function* (providerSessionId: ProviderSessionId, entry: LiveSessionEntry) {
      for (const threadId of entry.attachedThreadIds) {
        // A read failure must not skip the teardown below: the
        // runtime still closes, subscribers still learn, and
        // the release records still retry on their own path.
        yield* Effect.gen(function* () {
          const projection = yield* deps.projectionStore.getThreadRecords(threadId, [
            "providerThreads",
            "providerTurns",
            "runs",
          ]);
          for (const event of detachedTurnEventsFork(projection, providerSessionId)) {
            yield* deps.publishTurnEvent(entry.eventSubscribers, event);
          }
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("orchestration-v2.provider-session-release-interrupts-failed", {
              providerSessionId,
              threadId,
              cause,
            }),
          ),
        );
      }
    },
  );

  return {
    readDetachedThread,
    ownedProviderThreadsBySession,
    interruptDetachedTurns,

    /** A deliberate whole-session release ends every attached thread's running turns. */
    publishDeliberateReleaseTurns: (
      input: {
        readonly providerSessionId: ProviderSessionId;
        readonly reason: string;
        readonly detachedThreadId?: ThreadId;
      },
      entry: LiveSessionEntry,
    ) =>
      input.reason === "manual_shutdown" && input.detachedThreadId === undefined
        ? publishReleaseTurns(input.providerSessionId, entry)
        : Effect.void,

    /**
     * Retires the detached thread's tool calls and requests at its cutoff. The
     * runtime teardown after it must not hinge on this persistence: a failed
     * write logs and schedules a request-only retry instead. Untraced: it
     * runs inside the ProviderSessionManager.detach span.
     */
    cleanupDetachedThread: Effect.fnUntraced(function* (input: {
      readonly providerSessionId: ProviderSessionId;
      readonly threadId: ThreadId;
      readonly detached: LiveSessionEntry;
      readonly detachedProviderThreads: ReadonlyArray<OrchestrationV2ProviderThread>;
      readonly detachedAt: DateTime.Utc;
    }) {
      yield* Effect.forEach(
        input.detachedProviderThreads,
        (thread) =>
          deps.writeReleasedToolCallEvents(
            {
              threadId: input.threadId,
              providerSessionId: input.providerSessionId,
              providerThreadId: thread.id,
              driver: thread.driver,
              taskIds: new Set<string>(),
              lostTasks: [],
              lostItems: [],
            },
            input.detachedAt,
          ),
        { discard: true },
      ).pipe(deps.logReleaseFailure(input.providerSessionId));
      const requestCleanup: DetachRequestCleanupFork = {
        entry: { ...input.detached, attachedThreadIds: new Set([input.threadId]) },
        reason: "manual_shutdown",
        releasedAt: input.detachedAt,
      };
      yield* deps.writeReleasedRuntimeRequestEvents(requestCleanup).pipe(
        input.detached.requestEventPermit.withPermits(1),
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.driver-session.detach-request-cleanup-failed", {
            providerSessionId: input.providerSessionId,
            threadId: input.threadId,
            cause,
          }).pipe(
            Effect.andThen(
              scheduleRetry(
                detachedRequestCleanupAttempt({
                  requestCleanup,
                  providerSessionId: input.providerSessionId,
                }),
              ),
            ),
          ),
        ),
      );
    }),

    /** Schedules the native teardown a failed shared-detach read deferred. */
    retryDeferredThreadTeardown: (deferred: boolean, input: DeferredTeardownFork) =>
      deferred
        ? scheduleRetry(detachedThreadTeardownAttempt(input)).pipe(Effect.asVoid)
        : Effect.void,
  };
};
