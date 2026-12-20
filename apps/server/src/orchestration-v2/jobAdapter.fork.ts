import { DateTime, Deferred, Effect, PubSub, Stream } from "effect";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  TurnItemId,
  MessageId,
} from "@t3tools/contracts";
import {
  ProviderAdapterProtocolError,
  type ProviderAdapter,
  type ProviderAdapterEvent,
  type ProviderAdapterTurnInput,
} from "@t3tools/provider-core/server/ProviderAdapter";
import { PiProviderCapabilities } from "../../../../packages/provider-pi/src/server/capabilities.ts";
import { ClaudeProviderCapabilities } from "./Adapters/ClaudeAdapterSupport.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";

const profiles = {
  pi: PiProviderCapabilities,
  claudeAgent: ClaudeProviderCapabilities,
  codex: CodexProviderCapabilities,
};
export type Driver = keyof typeof profiles;
export function adapter(
  name: Driver,
  execute: (input: ProviderAdapterTurnInput, signal: AbortSignal) => Promise<string>,
): ProviderAdapter["Service"] {
  const driver = ProviderDriverKind.make(name);
  const instanceId = ProviderInstanceId.make(name);
  const base = profiles[name];
  const capabilities = {
    ...base,
    threads: {
      ...base.threads,
      canReadThreadSnapshot: false,
      canRollbackThread: false,
      canForkThread: false,
      canForkFromTurn: false,
    },
    turns: { ...base.turns, supportsActiveSteering: false },
    streaming: {
      ...base.streaming,
      streamsAssistantText: false,
      streamsReasoning: false,
      streamsToolOutput: false,
      streamsPlanText: false,
    },
  };
  const unsupported = () =>
    Effect.fail(
      new ProviderAdapterProtocolError({ driver, detail: "Unsupported by the job executor" }),
    );
  return {
    driver,
    instanceId,
    getCapabilities: () => Effect.succeed(capabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: Effect.fn("JobAdapter.openSession")(function* (session) {
      const events = yield* PubSub.unbounded<ProviderAdapterEvent>();
      const started = yield* DateTime.now;
      const scope = yield* Effect.scope;
      const active = new Map<string, Deferred.Deferred<void>>();
      return {
        driver,
        instanceId,
        providerSessionId: session.providerSessionId,
        providerSession: {
          id: session.providerSessionId,
          driver,
          providerInstanceId: instanceId,
          status: "ready",
          cwd: session.runtimePolicy.cwd ?? process.cwd(),
          model: session.modelSelection.model,
          capabilities,
          createdAt: started,
          updatedAt: started,
          lastError: null,
        },
        events: Stream.fromPubSub(events),
        ensureThread: Effect.fn("JobAdapter.ensureThread")(function* ({ threadId }) {
          const now = yield* DateTime.now;
          return {
            id: ProviderThreadId.make(name + ":" + threadId),
            driver,
            providerInstanceId: instanceId,
            providerSessionId: session.providerSessionId,
            appThreadId: threadId,
            ownerNodeId: null,
            nativeThreadRef: { driver, nativeId: threadId, strength: "strong" as const },
            nativeConversationHeadRef: null,
            status: "idle" as const,
            firstRunOrdinal: null,
            lastRunOrdinal: null,
            handoffIds: [],
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
          };
        }),
        resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
        startTurn: Effect.fn("JobAdapter.startTurn")(function* (input) {
          const {
            threadId,
            runId,
            rootNodeId: nodeId,
            attemptId,
            runOrdinal,
            providerThread: { id: providerThreadId },
          } = input;
          const providerTurnId = ProviderTurnId.make("turn:" + attemptId);
          const startedAt = yield* DateTime.now;
          const controller = yield* Deferred.make<void>();
          active.set(providerTurnId, controller);
          const update = (
            status: "running" | "completed" | "failed" | "interrupted",
            completedAt: DateTime.Utc | null,
          ): ProviderAdapterEvent => ({
            type: "provider_turn.updated",
            driver,
            providerTurn: {
              id: providerTurnId,
              providerThreadId,
              nodeId,
              runAttemptId: attemptId,
              nativeTurnRef: { driver, nativeId: attemptId, strength: "strong" },
              ordinal: runOrdinal,
              status,
              startedAt,
              completedAt,
            },
          });
          yield* PubSub.publish(events, update("running", null));
          yield* Effect.forkIn(scope)(
            Effect.gen(function* () {
              const answer = yield* Effect.tryPromise({
                try: (signal) => execute(input, signal),
                catch: (cause) =>
                  new ProviderAdapterProtocolError({
                    driver,
                    detail: "Job execution failed",
                    cause,
                  }),
              }).pipe(Effect.result, Effect.raceFirst(Deferred.await(controller)));
              active.delete(providerTurnId);
              const now = yield* DateTime.now;
              const text = answer?._tag === "Success" ? answer.success.trim() : "";
              const status = answer === undefined ? "interrupted" : text ? "completed" : "failed";

              if (status === "completed")
                yield* PubSub.publish(events, {
                  type: "turn_item.updated",
                  driver,
                  turnItem: {
                    id: TurnItemId.make("answer:" + attemptId),
                    threadId,
                    runId,
                    nodeId,
                    providerThreadId,
                    providerTurnId,
                    nativeItemRef: null,
                    parentItemId: null,
                    ordinal: runOrdinal * 100 + 1,
                    status,
                    title: null,
                    startedAt,
                    completedAt: now,
                    updatedAt: now,
                    type: "assistant_message",
                    messageId: MessageId.make("answer:" + attemptId),
                    text,
                    streaming: false,
                  },
                });
              yield* PubSub.publish(events, {
                type: "turn.terminal",
                driver,
                providerThreadId,
                providerTurnId,
                runOrdinal,
                threadDisposition: "reusable",
                ...(status === "failed"
                  ? {
                      status,
                      failureItemOrdinal: runOrdinal * 100 + 1,
                      failure: {
                        class: "provider_error" as const,
                        message: name + " job ended without a reply.",
                        code: null,
                        retryable: false,
                      },
                    }
                  : { status, failure: null }),
              });
            }),
          );
        }),
        interruptTurn: ({ providerTurnId }) =>
          Effect.suspend(() => {
            const pending = active.get(providerTurnId);
            return pending ? Deferred.succeed(pending, undefined).pipe(Effect.asVoid) : Effect.void;
          }),
        steerTurn: unsupported,
        respondToRuntimeRequest: unsupported,
        readThreadSnapshot: unsupported,
        rollbackThread: unsupported,
        forkThread: unsupported,
      };
    }),
  };
}
