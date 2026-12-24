// Shared by the thread watch tests: in-memory threads over a real fork table and milestone hub.
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import {
  OrchestratorCommandPreviouslyRejectedError,
  OrchestratorDispatchError,
} from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Outbox from "./ThreadWatchOutbox.fork.ts";
import * as ThreadWatch from "./ThreadWatchService.fork.ts";

const environmentId = EnvironmentId.make("env:here");
export const projectId = ProjectId.make("project:watch");
export const lead = ThreadId.make("thread:lead");
export const worker = ThreadId.make("thread:worker");
export const at = DateTime.makeUnsafe("2026-12-20T00:00:00.000Z");

type Message = Extract<OrchestrationV2ServerCommand, { readonly type: "message.dispatch" }>;
type Command = Extract<
  OrchestrationV2ServerCommand,
  { readonly type: "message.dispatch" | "queued-run.cancel" }
>;

interface FakeThread {
  runs: Array<{
    id: RunId;
    ordinal: number;
    status: string;
    userMessageId: MessageId;
    requestedAt?: DateTime.Utc;
    completedAt?: DateTime.Utc;
  }>;
  requests: Array<{ id: string; status: string }>;
  /** Pending background work, as the shell's `pendingBackgroundTasks` carries it. */
  background?: Array<{ taskId: string; kind: string }>;
  /** Error items, as a failed run's turn items carry them. */
  errors?: Array<{
    type: "error";
    status: "failed";
    runId: RunId;
    failure: { class: string; message: string; resetAt?: string };
  }>;
  /** The projection's recovery candidate fields beyond the shell, such as a refused continuation. */
  candidate?: { refusedContinuationOfRunId?: RunId; usageLimitResetAt?: string | null };
  /** The shell's usage-limit fields, as `threadErrorSummary` derives them. */
  limit?: {
    lastErrorClass: "usage_limit";
    usageLimitResetAt: string | null;
    limitRecovery?: { runId: RunId; resetAt: string; autoResume: boolean };
  };
}

/** Two in-memory threads with the runs and requests the projection would hold. */
export const makeWorld = Effect.gen(function* () {
  const threads = new Map<ThreadId, FakeThread>([
    [lead, { runs: [], requests: [] }],
    [worker, { runs: [], requests: [] }],
  ]);
  const sent = yield* Queue.unbounded<Message>();
  /** Every notice dispatched, replays of an accepted command id included. */
  const attempts: Array<Message> = [];
  const seen = new Set<string>();
  const rejected = new Set<string>();
  /** Watchers busy in a turn: their notices queue as runs, with their messages here. */
  const busy = new Set<ThreadId>();
  const messages = new Map<MessageId, Message>();
  /** Watchers whose notices the orchestrator rejects. */
  const rejects = new Set<ThreadId>();
  /** Watchers whose dispatch, once queued, waits here: a pass caught mid-delivery. */
  const gates = new Map<ThreadId, Deferred.Deferred<void>>();
  /** Threads whose latest run a restart cut, its continuation not yet started. */
  const continuing = new Set<ThreadId>();
  const shellOf = (id: ThreadId) => {
    const thread = threads.get(id);
    if (thread === undefined) return null;
    const active = thread.runs.find((run) => run.status === "running");
    const pending = thread.requests.find((request) => request.status === "pending");
    return {
      id,
      projectId,
      deletedAt: null,
      archivedAt: null,
      lineage: { relationshipToParent: null },
      creationSource: "web",
      status: active === undefined ? "idle" : "running",
      activityRunStatus: active === undefined ? null : "running",
      pendingRuntimeRequest: pending ?? null,
      pendingBackgroundTasks: thread.background ?? [],
      activeRunId: active?.id ?? null,
      latestRunId: thread.runs.at(-1)?.id ?? null,
      updatedAt: at,
      ...(thread.limit === undefined ? {} : { status: "failed", ...thread.limit }),
    };
  };
  /** Runs a person stopped, as the projection's interrupt index holds them. */
  const stopped = new Set<RunId>();
  const fake = {
    getThreadShell: (id: ThreadId) => Effect.succeed(shellOf(id)),
    // A run or limit change moves its sequence, as each one appends an event.
    getThreadEventSequence: (id: ThreadId) =>
      Effect.sync(() => {
        const thread = threads.get(id);
        return `${thread?.runs.map((run) => run.status).join()}:${thread?.limit === undefined}`;
      }),
    // As upstream's run wait pinned to the latest run: it times out while a continuation is owed.
    waitForThread: (input: { threadId: ThreadId; runId: RunId }) =>
      Effect.succeed({ run: { id: input.runId }, timedOut: continuing.has(input.threadId) }),
    getProjectThreadRecords: (input: { threadId: ThreadId }) =>
      Effect.succeed({
        runs: threads.get(input.threadId)!.runs,
        runtimeRequests: threads.get(input.threadId)!.requests,
        turnItems: threads.get(input.threadId)!.errors ?? [],
      }),
    getThreadRecords: (
      id: ThreadId,
      _fields: ReadonlyArray<string>,
      filter: { runStatuses?: ReadonlyArray<string>; messageIds?: ReadonlyArray<MessageId> },
    ) =>
      Effect.succeed({
        runs: threads
          .get(id)!
          .runs.filter((run) => filter.runStatuses?.includes(run.status) ?? true),
        messages: (filter.messageIds ?? []).flatMap((messageId) => {
          const message = messages.get(messageId);
          return message === undefined ? [] : [{ ...message, id: messageId, role: "user" }];
        }),
      }),
    // Replays of an accepted command id are no-ops, as in the orchestrator.
    dispatch: (command: Command) =>
      Effect.gen(function* () {
        if (command.type === "queued-run.cancel") {
          const run = threads.get(command.threadId)!.runs.find(({ id }) => id === command.runId);
          if (run?.status !== "queued") {
            return yield* new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
            });
          }
          run.status = "cancelled";
          return {};
        }
        // As the orchestrator: a rejection is kept, and replays as a confirmed one.
        if (rejected.has(command.commandId)) {
          return yield* new OrchestratorCommandPreviouslyRejectedError({
            commandId: command.commandId,
            commandType: command.type,
            detail: "Previously rejected.",
          });
        }
        if (rejects.has(command.threadId)) {
          rejected.add(command.commandId);
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
          });
        }
        attempts.push(command);
        if (seen.has(command.commandId)) return { replayed: true as const };
        seen.add(command.commandId);
        yield* Queue.offer(sent, command);
        if (busy.has(command.threadId)) {
          const runs = threads.get(command.threadId)!.runs;
          messages.set(command.messageId, command);
          runs.push({
            id: RunId.make(`run:${command.threadId}:${runs.length + 1}`),
            ordinal: runs.length + 1,
            status: "queued",
            userMessageId: command.messageId,
          });
        }
        const gate = gates.get(command.threadId);
        if (gate !== undefined) yield* Deferred.await(gate);
        return {};
      }),
  } as unknown as ThreadManagementService.ThreadManagementService["Service"];
  // As the projection's recovery candidates: a limited thread's shell plus what only runs show.
  const store = {
    getLimitRecoveryCandidates: (options: {
      threadId: ThreadId;
      now: DateTime.Utc;
      activeLimitsOnly?: boolean;
    }) =>
      Effect.sync(() => {
        const thread = threads.get(options.threadId);
        const shell = shellOf(options.threadId);
        if (thread?.limit === undefined || shell === null) return [];
        // An undated limit counts as fresh: its run ended at `at`.
        const reset = thread.limit.usageLimitResetAt;
        if (
          options.activeLimitsOnly &&
          reset !== null &&
          !DateTime.isGreaterThan(DateTime.makeUnsafe(reset), options.now)
        ) {
          return [];
        }
        return [
          { ...shell, latestRunCompletedAt: at, latestRunRequestedAt: at, ...thread.candidate },
        ];
      }),
    hasRunInterruptRequest: (_threadId: ThreadId, runId: RunId) =>
      Effect.sync(() => stopped.has(runId)),
  } as unknown as ProjectionStore.ProjectionStoreV2["Service"];
  const hub = yield* MilestoneHub.MilestoneHub;
  const endRun = (threadId: ThreadId = worker, status = "completed", userMessageId?: string) => {
    const thread = threads.get(threadId)!;
    const ordinal = thread.runs.length + 1;
    const id = RunId.make(`run:${threadId}:${ordinal}`);
    thread.runs.push({
      id,
      ordinal,
      status,
      userMessageId: MessageId.make(userMessageId ?? `message:user:${ordinal}`),
      requestedAt: at,
      completedAt: at,
    });
    return id;
  };
  /** Ends a run on a provider usage limit; `autoResume` arms recovery for it. */
  const limitRun = (
    threadId: ThreadId,
    resetAt: string | null,
    autoResume?: boolean,
    userMessageId?: string,
  ) => {
    const id = endRun(threadId, "failed", userMessageId);
    const thread = threads.get(threadId)!;
    thread.errors = [
      ...(thread.errors ?? []),
      {
        type: "error",
        status: "failed",
        runId: id,
        failure: {
          class: "usage_limit",
          message: "Usage limit hit",
          ...(resetAt === null ? {} : { resetAt }),
        },
      },
    ];
    thread.limit = {
      lastErrorClass: "usage_limit",
      usageLimitResetAt: resetAt,
      ...(autoResume === undefined || resetAt === null
        ? {}
        : { limitRecovery: { runId: id, resetAt, autoResume } }),
    };
    return id;
  };
  return {
    threads,
    sent,
    attempts,
    fake,
    store,
    hub,
    endRun,
    limitRun,
    rejects,
    stopped,
    gates,
    busy,
    continuing,
  };
});

/** An outside client signed in as `sessionId`, as rsibot calls. */
export const clientScope = (sessionId: string): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: sessionId,
  thread: undefined,
  client: { sessionId, label: "Bot", access: "read-only" },
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

// Each test gets its own database and hub; service calls come from a signed-in client.
export const layerTest = Layer.mergeAll(
  Layer.succeed(McpInvocationContext.McpInvocationContext, clientScope("session:test")),
  SqlitePersistence.layerMemory,
  MilestoneHub.layer,
  Outbox.layerSignal,
  SecureRandom.layerWebCrypto,
  Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
    getEnvironmentId: Effect.succeed(environmentId),
  }),
);

export type World = Effect.Success<typeof makeWorld>;

/** A service over the shared database, as a server start would build it. */
export const start = (
  world: World,
  peers: {
    readonly forwarding: PeerForwarding.PeerForwarding["Service"];
    readonly links: PeerLinks.PeerLinks["Service"];
  },
) =>
  ThreadWatch.make.pipe(
    // The test-only pass sits beside the service's methods, so tests call it as one.
    Effect.map((made) => ({ ...made, service: { ...made.service, deliverNow: made.deliverNow } })),
    Effect.provideService(ThreadManagementService.ThreadManagementService, world.fake),
    Effect.provideService(PeerForwarding.PeerForwarding, peers.forwarding),
    Effect.provideService(PeerLinks.PeerLinks, peers.links),
    Effect.provideService(ProjectionStore.ProjectionStoreV2, world.store),
  );
