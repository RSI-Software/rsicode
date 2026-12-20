import { ProviderAdapterProtocolError } from "@t3tools/provider-core/server/ProviderAdapter";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { linkedSnapshotHash } from "../peer/linkedSnapshotHash.ts";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ThreadId,
  ProviderInstanceId,
  ProviderDriverKind,
  RunId,
  OrchestrationV2ThreadStreamItem,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as EventSink from "./EventSink.ts";
import { headlessRuntime } from "./headless.fork.ts";
import * as JobAdapter from "./jobAdapter.fork.ts";
import * as Orchestrator from "./Orchestrator.ts";
import { planProjectCommand } from "./ProjectCommands.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { projectThreadProjectionForWire } from "./WireProjection.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

export interface Route {
  readonly provider: "pi" | "claudeAgent" | "codex";
  readonly model: string;
}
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
}
export interface RuntimeOptions {
  readonly directory: string;
  readonly scopeId: string;
  readonly projectId: string;
  readonly title: string;
  readonly routes: ReadonlyArray<Route>;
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
  send(threadId: string, key: string, text: string, route?: Route): Promise<string>;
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
  const drivers = [...new Set(routes.map((r) => r.provider))];
  // Session recovery can start while the host is still opening the project.
  const ready = Deferred.makeUnsafe<void>();
  const adapters: Effect.Effect<ReadonlyArray<ReturnType<typeof JobAdapter.make>>> = Effect.sync(
    () =>
      drivers.map((provider) =>
        JobAdapter.make(provider, (input) =>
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
    return { v2, store, management };
  });
  const { v2, store, management } = await runtime.runPromise(load).catch(async (error) => {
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
      mode: "queue",
      ...(senderThreadId
        ? ({ senderThreadId, createdBy: "agent", creationSource: "mcp" } as const)
        : ({ createdBy: "user", creationSource: "web" } as const)),
    });
    return result.run.id;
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
    turn: Omit<JobTurn, "signal" | "delegate" | "send" | "restartOf" | "completion">,
    node: import("@t3tools/contracts").NodeId,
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
    const invoke = Effect.runPromiseWith(yield* Effect.context<never>());
    return yield* Effect.tryPromise({
      try: (signal) =>
        options.execute({
          ...turn,
          signal,
          completion,
          restartOf,
          delegate: (request) => invoke(delegate(request), { signal }),
          send: (request) => invoke(send(request), { signal }),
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
    async send(threadId, key, text, route) {
      return Effect.runPromise(post(ThreadId.make(threadId), key, text, undefined, route));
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
    close: () => runtime.dispose(),
  };
}
