import { ProviderAdapterProtocolError } from "@t3tools/provider-core/server/ProviderAdapter";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { linkedSnapshotHash } from "../peer/linkedSnapshotHash.ts";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ThreadId,
  RunId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId, ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  OrchestrationV2ThreadStreamItem,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { isActiveRun } from "./CommandPolicy.ts";
import * as EventSink from "./EventSink.ts";
import { headlessRuntime } from "./headless.fork.ts";
import * as JobAdapter from "./jobAdapter.fork.ts";
import * as Orchestrator from "./Orchestrator.ts";
import { planProjectCommand } from "./ProjectCommands.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { neverStarted } from "./RestartBackgroundNote.ts";
import { projectThreadProjectionForWire } from "./WireProjection.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

export interface Route {
  readonly provider: "pi" | "claudeAgent" | "codex";
  readonly model: string;
}
/** One thing the job did. Reports with the same key update one timeline item. */
export type JobStep = {
  readonly key: string;
  readonly status: "running" | "completed" | "failed";
} & (
  | { readonly kind: "message" | "reasoning"; readonly text: string }
  | {
      readonly kind: "tool";
      readonly name: string;
      readonly input: unknown;
      readonly output?: unknown;
    }
);
/** A message sent while the job works. */
export interface JobMessage {
  readonly messageId: string;
  readonly senderThreadId: string | null;
  readonly text: string;
}
/** `auto` joins the running turn when its worker takes messages. Otherwise it queues. */
export type SendMode = "queue" | "auto";
export interface JobTurn extends Route {
  readonly threadId: string;
  readonly runId: string;
  readonly attemptId: string;
  readonly restartOf: { readonly runId: string; readonly attemptId: string } | null;
  readonly completion: boolean;
  readonly messageId: string;
  readonly senderThreadId: string | null;
  readonly text: string;
  readonly signal: AbortSignal;
  delegate(request: { key: string; title: string; task: string; route: Route }): Promise<string>;
  send(request: { key: string; threadId: string; text: string }): Promise<string>;
  /** Shows a step live. False once the turn is over. */
  step(step: JobStep): boolean;
  /** Receives each message sent mid-turn, earlier ones included. */
  onMessage(listener: (message: JobMessage) => void): void;
  /** Confirms that the job read a message. One it never confirms runs as the next turn. */
  take(messageId: string): boolean;
}
export interface RuntimeOptions {
  readonly directory: string;
  readonly scopeId: string;
  readonly projectId: string;
  readonly title: string;
  readonly routes: ReadonlyArray<Route>;
  /** Providers whose worker takes messages mid-turn. The others queue them. */
  readonly takesMessages?: ReadonlyArray<Route["provider"]>;
  execute(turn: JobTurn): Promise<string>;
}
export interface Frame {
  readonly scopeId: string;
  readonly projectId: string;
  readonly threadId: string;
  readonly afterSequence: number | null;
  readonly item: unknown;
}
export interface Runtime {
  create(threadId: string, title: string, route: Route): Promise<void>;
  /**
   * Send again with the same key to find the run that answers a message which missed its turn.
   * A stop drops a message the job never took, so its run is then the stopped one.
   */
  send(
    threadId: string,
    key: string,
    text: string,
    route?: Route,
    mode?: SendMode,
  ): Promise<string>;
  wait(
    threadId: string,
    runId: string,
    options: { timeoutMs: number; signal?: AbortSignal; untilDelegatedWorkSettled?: boolean },
  ): Promise<{ runId: string; status: string; timedOut: boolean; answer: string | null }>;
  stop(threadId: string, runId: string): Promise<void>;
  snapshot(threadId: string): Promise<Frame>;
  subscribe(
    threadId: string,
    receive: (frame: Frame) => Promise<void>,
    signal: AbortSignal,
  ): Promise<void>;
  close(): Promise<void>;
}

const id = (...parts: string[]) => linkedSnapshotHash(JSON.stringify(parts));
const modes = { runtimeMode: "approval-required", interactionMode: "default" } as const;
const threadFields = { threadId: Schema.String };
class RouteUnavailableError extends Schema.TaggedError<RouteUnavailableError>()(
  "RouteUnavailableError",
  threadFields,
) {
  override get message() {
    return "Route unavailable";
  }
}
class UnknownThreadError extends Schema.TaggedError<UnknownThreadError>()(
  "UnknownThreadError",
  threadFields,
) {
  override get message() {
    return "Unknown thread";
  }
}
class AttemptExpiredError extends Schema.TaggedError<AttemptExpiredError>()(
  "AttemptExpiredError",
  threadFields,
) {
  override get message() {
    return "Attempt expired";
  }
}
class MissingRestartSourceError extends Schema.TaggedError<MissingRestartSourceError>()(
  "MissingRestartSourceError",
  threadFields,
) {
  override get message() {
    return "Missing restart source";
  }
}
class MissingRestartAttemptError extends Schema.TaggedError<MissingRestartAttemptError>()(
  "MissingRestartAttemptError",
  threadFields,
) {
  override get message() {
    return "Missing restart attempt";
  }
}
class MissingDelegationReceiptError extends Schema.TaggedError<MissingDelegationReceiptError>()(
  "MissingDelegationReceiptError",
  threadFields,
) {
  override get message() {
    return "Missing delegation receipt";
  }
}
class DelegationChildMismatchError extends Schema.TaggedError<DelegationChildMismatchError>()(
  "DelegationChildMismatchError",
  threadFields,
) {
  override get message() {
    return "No matching child";
  }
}
class NotPeerThreadError extends Schema.TaggedError<NotPeerThreadError>()(
  "NotPeerThreadError",
  threadFields,
) {
  override get message() {
    return "Not a peer";
  }
}
class DifferentDelegationError extends Schema.TaggedError<DifferentDelegationError>()(
  "DifferentDelegationError",
  threadFields,
) {
  override get message() {
    return "Different delegation";
  }
}
class MessageMovingError extends Schema.TaggedError<MessageMovingError>()(
  "MessageMovingError",
  threadFields,
) {
  override get message() {
    return "Message still moves to its next turn. Send it again";
  }
}
class ThreadConsumerError extends Schema.TaggedError<ThreadConsumerError>()("ThreadConsumerError", {
  threadId: Schema.String,
  sequence: Schema.Number,
  cause: Schema.Unknown,
}) {}
const encode = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2ThreadStreamItem));

/** The host authorizes a scope and supplies its allowed routes. No client controls these options. */
export async function openRuntime(options: RuntimeOptions): Promise<Runtime> {
  const { scopeId, title } = options;
  if (!scopeId.trim() || !options.projectId.trim() || !options.routes.length)
    throw new Error("Missing runtime scope or route");
  const projectId = ProjectId.make(options.projectId);
  const { directory, workspaceRoot } = await Effect.runPromise(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      const directory = path.resolve(options.directory, id(scopeId, projectId));
      const workspaceRoot = path.join(directory, "empty");
      yield* fs.makeDirectory(workspaceRoot, { recursive: true, mode: 0o700 });
      return { directory, workspaceRoot };
    }).pipe(Effect.provide(NodeServices.layer)),
  );
  const routes = options.routes.map((route) => ({ ...route }));
  const selection = (threadId: string, { provider, model }: Route) => {
    if (!routes.some((r) => r.provider === provider && r.model === model))
      return Effect.fail(new RouteUnavailableError({ threadId }));
    return Effect.succeed({ instanceId: ProviderInstanceId.make(provider), model });
  };
  const takesMessages = new Set(options.takesMessages);
  const drivers = [...new Set(routes.map((r) => r.provider))];
  // Session recovery can start while the host is still opening the project.
  const ready = Deferred.makeUnsafe<void>();
  const adapters: Effect.Effect<ReadonlyArray<ReturnType<typeof JobAdapter.make>>> = Effect.sync(
    () =>
      drivers.map((provider) =>
        JobAdapter.make(provider, takesMessages.has(provider), (input, controls) =>
          Deferred.await(ready).pipe(
            Effect.flatMap(() =>
              perform(
                {
                  provider,
                  model: input.modelSelection.model,
                  threadId: input.threadId,
                  runId: input.runId,
                  attemptId: input.attemptId,
                  messageId: input.message.messageId,
                  senderThreadId: input.message.senderThreadId ?? null,
                  text: input.message.text,
                },
                input.rootNodeId,
                controls,
              ),
            ),
          ),
        ),
      ),
  );
  const runtime = ManagedRuntime.make(headlessRuntime({ directory, adapters }));
  const load = Effect.gen(function* () {
    const v2 = yield* Orchestrator.OrchestratorV2;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const sink = yield* EventSink.EventSinkV2;
    const management = yield* ThreadManagement.ThreadManagementService;
    const now = yield* DateTime.now;
    const commandId = CommandId.make(id("project", projectId));
    const planned = planProjectCommand({
      command: { type: "project.create", commandId, projectId, title, workspaceRoot },
      state: { project: undefined, workspaceOwner: undefined },
      eventId: EventId.make(id("created", projectId)),
      now,
    });
    if (planned._tag === "Failure") return yield* planned.failure;
    yield* sink.commitProjectCommand({
      commandId,
      projectId,
      commandType: "project.create",
      event: planned.success,
      acceptedAt: now,
    });
    return { v2, store, management, sequence: yield* sink.latestSequence() };
  });
  const { v2, store, management, sequence } = await runtime
    .runPromise(load)
    .catch(async (error) => {
      await runtime.dispose();
      throw error;
    });
  const read = Effect.fn("SharedRuntime.read")(function* (threadId: ThreadId) {
    const snapshot = yield* store.getThreadSnapshot(threadId);
    if (snapshot.projection.thread.projectId !== projectId)
      return yield* new UnknownThreadError({ threadId });
    return snapshot;
  });
  const post = Effect.fn("SharedRuntime.post")(function* (
    threadId: ThreadId,
    key: string,
    text: string,
    senderThreadId?: ThreadId,
    route?: Route,
    mode: SendMode = "queue",
  ) {
    const ref = id("send", senderThreadId ?? "", threadId, key);
    const result = yield* management.sendToThread({
      projectId,
      threadId,
      commandId: CommandId.make(ref),
      messageId: MessageId.make(ref),
      text,
      attachments: [],
      ...(route ? { modelSelection: yield* selection(threadId, route) } : {}),
      mode,
      ...(senderThreadId
        ? ({ senderThreadId, createdBy: "agent", creationSource: "mcp" } as const)
        : ({ createdBy: "user", creationSource: "web" } as const)),
    });
    // Once a turn ends, V2 still has to move a message the job never took to its next run.
    const standing = Effect.gen(function* () {
      const { runs, messages, turnItems } = yield* store.getThreadRecords(
        threadId,
        ["runs", "messages", "turnItems"],
        {
          messageIds: [MessageId.make(ref)],
          runForMessageId: MessageId.make(ref),
          firstUserMessageItemForMessageId: MessageId.make(ref),
        },
      );
      const runId = messages.find((message) => message.id === ref)?.runId ?? result.run.id;
      const run = runs.find((candidate) => candidate.id === runId);
      const moving =
        run !== undefined &&
        run.status !== "queued" &&
        !isActiveRun(run) &&
        turnItems.some((item) => item.runId === runId && item.status === "pending");
      return { runId, moving };
    });
    const before = yield* v2.getThreadEventSequence(threadId);
    const first = yield* standing;
    if (!first.moving) return first.runId;
    const moved = yield* v2.streamStoredEventsFrom({ threadId, afterSequence: before }).pipe(
      Stream.mapEffect(() => standing),
      Stream.filter(({ moving }) => !moving),
      Stream.runHead,
      Effect.timeoutOption("10 seconds"),
      Effect.map(Option.flatten),
    );
    if (Option.isNone(moved)) return yield* new MessageMovingError({ threadId });
    return moved.value.runId;
  });
  const restartChain = Effect.fn("SharedRuntime.restartChain")(function* (
    projection: OrchestrationV2ThreadProjection,
    runId: RunId,
  ) {
    const threadId = projection.thread.id;
    const source = projection.runs.find((r) => r.id === runId);
    if (!source) return yield* new MissingRestartSourceError({ threadId });
    const chain = new Set<RunId>([runId]);
    let restartOf: JobTurn["restartOf"] = null;
    let original = source;
    while (original.restartContinuationOfRunId) {
      const previous = projection.runs.find((r) => r.id === original.restartContinuationOfRunId);
      if (!previous || previous.ordinal >= original.ordinal)
        return yield* new MissingRestartSourceError({ threadId });
      const attempt = projection.attempts
        .filter((a) => a.runId === previous.id)
        .sort((a, b) => b.attemptOrdinal - a.attemptOrdinal)[0];
      if (!attempt) return yield* new MissingRestartAttemptError({ threadId });
      restartOf = { runId: previous.id, attemptId: attempt.id };
      chain.add(previous.id);
      original = previous;
    }
    return { source, chain, root: original.id, restartOf };
  });
  const perform = Effect.fn("SharedRuntime.perform")(function* (
    turn: Omit<
      JobTurn,
      "signal" | "restartOf" | "completion" | "delegate" | "send" | "step" | "onMessage" | "take"
    >,
    node: import("@t3tools/contracts/baseSchemas").NodeId,
    controls: JobAdapter.JobControls,
  ) {
    yield* selection(turn.threadId, turn);
    const threadId = ThreadId.make(turn.threadId);
    const runId = RunId.make(turn.runId);
    const current = Effect.gen(function* () {
      const { projection } = yield* read(threadId);
      const active = projection.runs.find((r) => r.id === runId);
      if (
        active?.activeAttemptId !== turn.attemptId ||
        !["starting", "running"].includes(active.status)
      )
        return yield* new AttemptExpiredError({ threadId });
      return projection;
    });
    const projection = yield* current;
    const { source, chain, root, restartOf } = yield* restartChain(projection, runId);
    const completion = projection.messages.some(
      (m) => m.id === source.userMessageId && m.delegatedCompletion !== undefined,
    );
    const delegate = Effect.fn("SharedRuntime.delegate")(function* ({
      key,
      title,
      task,
      route,
    }: Parameters<JobTurn["delegate"]>[0]) {
      const modelSelection = yield* selection(threadId, route);
      yield* current;
      const receipt = yield* v2.dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make(id("delegate", root, key)),
        parentThreadId: threadId,
        parentRunId: runId,
        parentNodeId: node,
        title,
        task,
        modelSelection,
        ...modes,
        completionWake: "always",
        createdBy: "agent",
        creationSource: "mcp",
      });
      const created = receipt.storedEvents.find(({ event }) => event.type === "subagent.updated");
      if (created?.event.type !== "subagent.updated")
        return yield* new MissingDelegationReceiptError({ threadId });
      const childId = created.event.payload.id;
      const child = (yield* current).subagents.find(
        (t) =>
          t.id === childId &&
          t.runId != null &&
          chain.has(t.runId) &&
          t.title === title &&
          t.prompt === task &&
          t.providerInstanceId === modelSelection.instanceId,
      );
      if (!child?.childThreadId) return yield* new DelegationChildMismatchError({ threadId });
      return child.childThreadId;
    });
    const send = Effect.fn("SharedRuntime.send")(function* ({
      key,
      threadId: target,
      text,
    }: Parameters<JobTurn["send"]>[0]) {
      const to = ThreadId.make(target);
      const peer = (yield* read(to)).projection.thread;
      const from = (yield* current).thread;
      if (
        to === threadId ||
        !from.lineage.parentThreadId ||
        from.lineage.parentThreadId !== peer.lineage.parentThreadId
      )
        return yield* new NotPeerThreadError({ threadId });
      const parent = (yield* read(from.lineage.parentThreadId)).projection;
      const senderRun = parent.subagents.find((t) => t.childThreadId === threadId)?.runId;
      const peerRun = parent.subagents.find((t) => t.childThreadId === to)?.runId;
      if (
        !senderRun ||
        !peerRun ||
        (senderRun !== peerRun &&
          (yield* restartChain(parent, senderRun)).root !==
            (yield* restartChain(parent, peerRun)).root)
      )
        return yield* new DifferentDelegationError({ threadId });
      yield* current;
      return yield* post(to, id(root, key), text, threadId);
    });
    // Only the host and its MCP callbacks use promises.
    const context = yield* Effect.context<never>();
    const invoke = Effect.runPromiseWith(context);
    const report = Effect.runSyncWith(context);
    return yield* Effect.tryPromise({
      try: (signal) =>
        options.execute({
          ...turn,
          signal,
          completion,
          restartOf,
          delegate: (request) => invoke(delegate(request), { signal }),
          send: (request) => invoke(send(request), { signal }),
          step: (step) => report(controls.step(step)),
          onMessage: controls.onMessage,
          take: (messageId) => report(controls.take(messageId)),
        }),
      catch: (cause) =>
        new ProviderAdapterProtocolError({
          driver: ProviderDriverKind.make(turn.provider),
          detail: "Job execution failed",
          cause,
        }),
    });
  });
  await Effect.runPromise(Deferred.succeed(ready, undefined));
  // V2 holds queued messages after a restart, a failed turn or a stop, until a person resumes them.
  // Nobody can do that here, and each message has its own waiting caller.
  const release = Effect.fn("SharedRuntime.release")(function* (threadId: ThreadId) {
    const held = yield* store.getHeldQueuedRuns(threadId);
    if (held.length === 0) return;
    // A queued run that starts first makes V2 drop the continuation of the turn a restart cut.
    const { runs } = yield* store.getThreadRecords(threadId, ["runs"], {
      runStatuses: ["cancelled", "failed"],
      includeLatestExecutedRun: true,
    });
    const latest = runs.findLast((run) => !neverStarted(run));
    if (latest) yield* v2.awaitRestartContinuation(latest);
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    yield* v2.dispatch({
      type: "queue.resume",
      commandId: CommandId.make(id("resume", threadId, String(now))),
      threadId,
    });
  });
  const persist = <A, E extends { readonly message: string }, R>(
    effect: Effect.Effect<A, E, R>,
    threadId?: ThreadId,
  ) => {
    const warn = (error: unknown) =>
      Effect.logWarning("Failed to release a held queue", { threadId, error });
    return effect.pipe(
      Effect.tapError(warn),
      Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 100 }),
      Effect.ignore,
      Effect.catchDefect(warn),
    );
  };
  // Each thread releases on its own, so one slow continuation holds back no other thread.
  const releasing = runtime.runFork(
    Stream.fromIterableEffect(store.getRecoveryThreadIds("queued-runs")).pipe(
      Stream.concat(
        v2
          .streamStoredEventsFrom({ eventType: "run.updated", afterSequence: sequence })
          .pipe(Stream.map(({ event }) => event.threadId)),
      ),
      Stream.groupByKey((threadId) => threadId, { idleTimeToLive: "1 minute" }),
      Stream.mapEffect(
        ([, threadIds]) =>
          Stream.runForEach(threadIds, (threadId) => persist(release(threadId), threadId)),
        { concurrency: "unbounded" },
      ),
      Stream.runDrain,
      persist,
    ),
  );
  const snapshot = Effect.fn("SharedRuntime.snapshot")(function* (threadId: string) {
    const { snapshotSequence, projection } = yield* read(ThreadId.make(threadId));
    const frame: Frame = {
      scopeId,
      projectId,
      threadId,
      afterSequence: null,
      item: encode({
        kind: "snapshot",
        snapshotSequence,
        projection: projectThreadProjectionForWire(projection),
      }),
    };
    return { frame, snapshotSequence };
  });
  return {
    async create(threadId, title, route) {
      await Effect.runPromise(
        v2.dispatch({
          type: "thread.create",
          threadId: ThreadId.make(threadId),
          commandId: CommandId.make(id("thread", threadId)),
          projectId,
          title,
          modelSelection: await Effect.runPromise(selection(threadId, route)),
          ...modes,
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        }),
      );
    },
    async send(threadId, key, text, route, mode) {
      return Effect.runPromise(post(ThreadId.make(threadId), key, text, undefined, route, mode));
    },
    async wait(threadId, runId, { timeoutMs, signal, untilDelegatedWorkSettled }) {
      const target = ThreadId.make(threadId);
      const result = await Effect.runPromise(
        management.waitForThread({
          projectId,
          threadId: target,
          runId: RunId.make(runId),
          timeoutMs,
          terminalOnly: true,
          untilDelegatedWorkSettled: untilDelegatedWorkSettled ?? false,
        }),
        signal ? { signal } : undefined,
      );
      const finished = result.resultRun ?? result.run;
      if (!finished) throw new Error("Missing run");
      let answer: string | null = null;
      if (!result.timedOut && finished.status === "completed") {
        const records = await Effect.runPromise(
          store.getThreadRecords(target, ["turnItems"], {
            turnItemRunId: finished.id,
            turnItemTypes: ["assistant_message"],
          }),
        );
        const item = records.turnItems.findLast(
          (item) => item.runId === finished.id && item.type === "assistant_message",
        );
        if (item?.type === "assistant_message") answer = item.text;
      }
      return { runId: finished.id, status: finished.status, timedOut: result.timedOut, answer };
    },
    async stop(threadId, runId) {
      await Effect.runPromise(
        management.interruptThread({
          projectId,
          followRestart: true,
          threadId: ThreadId.make(threadId),
          runId: RunId.make(runId),
          commandId: CommandId.make(id("stop", threadId, runId)),
        }),
      );
    },
    async snapshot(threadId) {
      return (await Effect.runPromise(snapshot(threadId))).frame;
    },
    async subscribe(threadId, receive, signal) {
      const { frame, snapshotSequence } = await Effect.runPromise(snapshot(threadId), { signal });
      signal.throwIfAborted();
      let afterSequence = snapshotSequence;
      await receive(frame);
      await Effect.runPromise(
        v2
          .streamStoredEventsFrom({
            threadId: ThreadId.make(threadId),
            afterSequence: snapshotSequence,
          })
          .pipe(
            Stream.runForEach(({ event, sequence }) =>
              Effect.tryPromise({
                try: async () => {
                  await receive({
                    scopeId,
                    projectId,
                    threadId,
                    afterSequence,
                    item: encode({ kind: "event", sequence, event }),
                  });
                  afterSequence = sequence;
                },
                catch: (cause) => new ThreadConsumerError({ threadId, sequence, cause }),
              }),
            ),
          ),
        { signal },
      );
    },
    async close() {
      await Effect.runPromise(Fiber.interrupt(releasing));
      await runtime.dispose();
    },
  };
}
