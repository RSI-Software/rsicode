import * as NodeServices from "@effect/platform-node/NodeServices";
import { linkedSnapshotHash } from "../peer/linkedSnapshotHash.ts";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ThreadId,
  ProviderInstanceId,
  RunId,
  OrchestrationV2ThreadStreamItem,
} from "@t3tools/contracts";
import { DateTime, Effect, FileSystem, ManagedRuntime, Path, Schema, Stream } from "effect";
import { EventSinkV2 } from "./EventSink.ts";
import { headlessRuntime } from "./headless.fork.ts";
import { adapter } from "./jobAdapter.fork.ts";
import { OrchestratorV2 } from "./Orchestrator.ts";
import { planProjectCommand } from "./ProjectCommands.ts";
import { ProjectionStoreV2 } from "./ProjectionStore.ts";
import { projectThreadProjectionForWire } from "./WireProjection.ts";
import { ThreadManagementService } from "./ThreadManagementService.ts";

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
class ThreadConsumerError extends Schema.TaggedError<ThreadConsumerError>()("ThreadConsumerError", {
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
  const selection = ({ provider, model }: Route) => {
    if (!routes.some((r) => r.provider === provider && r.model === model))
      throw new Error("Route unavailable");
    return { instanceId: ProviderInstanceId.make(provider), model };
  };
  const drivers = [...new Set(routes.map((r) => r.provider))];
  const adapters = drivers.map((provider) =>
    adapter(provider, (input, signal) =>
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
          signal,
        },
        input.rootNodeId,
      ),
    ),
  );
  const runtime = ManagedRuntime.make(headlessRuntime({ directory, adapters }));
  const run = Effect.runPromise;
  const load = Effect.gen(function* () {
    const v2 = yield* OrchestratorV2;
    const store = yield* ProjectionStoreV2;
    const sink = yield* EventSinkV2;
    const management = yield* ThreadManagementService;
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
  const ready = runtime.runPromise(load).catch(async (error) => {
    await runtime.dispose();
    throw error;
  });
  const { v2, store, management } = await ready;
  const read = async (threadId: ThreadId) => {
    const snapshot = await run(store.getThreadSnapshot(threadId));
    if (snapshot.projection.thread.projectId !== projectId) throw new Error("Unknown thread");
    return snapshot;
  };
  const post = async (
    threadId: ThreadId,
    key: string,
    text: string,
    senderThreadId?: ThreadId,
    route?: Route,
  ) => {
    const ref = id("send", senderThreadId ?? "", threadId, key);
    const result = await run(
      management.sendToThread({
        projectId,
        threadId,
        commandId: CommandId.make(ref),
        messageId: MessageId.make(ref),
        text,
        attachments: [],
        ...(route ? { modelSelection: selection(route) } : {}),
        mode: "queue",
        ...(senderThreadId
          ? ({ senderThreadId, createdBy: "agent", creationSource: "mcp" } as const)
          : ({ createdBy: "user", creationSource: "web" } as const)),
      }),
    );
    return result.run.id;
  };
  async function perform(
    turn: Omit<JobTurn, "delegate" | "send" | "restartOf" | "completion">,
    node: import("@t3tools/contracts").NodeId,
  ): Promise<string> {
    await ready;
    selection(turn);
    const threadId = ThreadId.make(turn.threadId);
    const runId = RunId.make(turn.runId);
    const current = async () => {
      const { projection } = await read(threadId);
      const active = projection.runs.find((r) => r.id === runId);
      turn.signal.throwIfAborted();
      if (
        active?.activeAttemptId !== turn.attemptId ||
        !["starting", "running"].includes(active.status)
      )
        throw new Error("Attempt expired");
      return projection;
    };
    const projection = await current();
    const source = projection.runs.find((r) => r.id === runId);
    const completion = projection.messages.some(
      (m) => m.id === source?.userMessageId && m.delegatedCompletion !== undefined,
    );
    let restartOf: JobTurn["restartOf"] = null;
    const chain = new Set<RunId>([runId]);
    let original = source;
    while (original?.restartContinuationOfRunId) {
      const previous = projection.runs.find((r) => r.id === original?.restartContinuationOfRunId);
      if (!previous || previous.ordinal >= original.ordinal)
        throw new Error("Missing restart source");
      const attempt = projection.attempts
        .filter((a) => a.runId === previous.id)
        .sort((a, b) => b.attemptOrdinal - a.attemptOrdinal)[0];
      if (!attempt) throw new Error("Missing restart attempt");
      restartOf = { runId: previous.id, attemptId: attempt.id };
      chain.add(previous.id);
      original = previous;
    }
    const root = original?.id ?? runId;
    return options.execute({
      ...turn,
      completion,
      restartOf,
      async delegate({ key, title, task, route }) {
        const modelSelection = selection(route);
        await current();
        const receipt = await run(
          v2.dispatch({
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
          }),
        );
        const created = receipt.storedEvents.find(({ event }) => event.type === "subagent.updated");
        if (created?.event.type !== "subagent.updated")
          throw new Error("Missing delegation receipt");
        const childId = created.event.payload.id;
        const child = (await current()).subagents.find(
          (t) =>
            t.id === childId &&
            t.runId != null &&
            chain.has(t.runId) &&
            t.title === title &&
            t.prompt === task &&
            t.providerInstanceId === modelSelection.instanceId,
        );
        if (!child?.childThreadId) throw new Error("No matching child");
        return child.childThreadId;
      },
      async send({ key, threadId: target, text }) {
        const to = ThreadId.make(target);
        const peer = (await read(to)).projection.thread;
        const from = (await current()).thread;
        if (
          to === threadId ||
          !from.lineage.parentThreadId ||
          from.lineage.parentThreadId !== peer.lineage.parentThreadId
        )
          throw new Error("Not a peer");
        const parent = (await read(from.lineage.parentThreadId)).projection;
        const source = parent.subagents.find((t) => t.childThreadId === threadId);
        if (
          !source?.runId ||
          !parent.subagents.some((t) => t.runId === source.runId && t.childThreadId === to)
        )
          throw new Error("Different delegation");
        await current();
        return post(to, id(root, key), text, threadId);
      },
    });
  }
  const snapshot = async (threadId: string) => {
    const { snapshotSequence, projection } = await read(ThreadId.make(threadId));
    return {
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
  };
  return {
    async create(threadId, title, route) {
      await run(
        v2.dispatch({
          type: "thread.create",
          threadId: ThreadId.make(threadId),
          commandId: CommandId.make(id("thread", threadId)),
          projectId,
          title,
          modelSelection: selection(route),
          ...modes,
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        }),
      );
    },
    async send(threadId, key, text, route) {
      return post(ThreadId.make(threadId), key, text, undefined, route);
    },
    async wait(threadId, runId, { timeoutMs, signal, untilDelegatedWorkSettled }) {
      const target = ThreadId.make(threadId);
      const result = await run(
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
        const records = await run(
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
      await run(
        management.interruptThread({
          projectId,
          followRestart: true,
          threadId: ThreadId.make(threadId),
          runId: RunId.make(runId),
          commandId: CommandId.make(id("stop", threadId, runId)),
        }),
      );
    },
    snapshot,
    async subscribe(threadId, receive, signal) {
      const { snapshotSequence, projection } = await read(ThreadId.make(threadId));
      let afterSequence = snapshotSequence;
      await receive({
        scopeId,
        projectId,
        threadId,
        afterSequence: null,
        item: encode({
          kind: "snapshot",
          snapshotSequence,
          projection: projectThreadProjectionForWire(projection),
        }),
      });
      await run(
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
                catch: (cause) => new ThreadConsumerError({ cause }),
              }),
            ),
          ),
        { signal },
      );
    },
    close: () => runtime.dispose(),
  };
}
