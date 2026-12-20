import { DateTime, Effect, PubSub, Stream } from "effect";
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
import { PiProviderCapabilities } from "./fork/packages/provider-pi/src/server/capabilities.ts";
import { ClaudeProviderCapabilities } from "./fork/apps/server/src/orchestration-v2/Adapters/ClaudeAdapterSupport.ts";
import { CodexProviderCapabilities } from "./fork/apps/server/src/orchestration-v2/Adapters/CodexAdapterSupport.ts";

const profiles = {
  pi: PiProviderCapabilities,
  claudeAgent: ClaudeProviderCapabilities,
  codex: CodexProviderCapabilities,
};
export type Driver = keyof typeof profiles;
export const selection = (name: Driver) => ({
  instanceId: ProviderInstanceId.make(name),
  model: { pi: "openai/luna", claudeAgent: "claude-sonnet-5-5", codex: "gpt-6-luna" }[name],
});
export function adapter(
  name: Driver,
  execute: (input: ProviderAdapterTurnInput, signal: AbortSignal) => Promise<string>,
): ProviderAdapter["Service"] {
  const driver = ProviderDriverKind.make(name);
  const { instanceId, model } = selection(name);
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
      new ProviderAdapterProtocolError({ driver, detail: "Unsupported in the local runner" }),
    );
  return {
    driver,
    instanceId,
    getCapabilities: () => Effect.succeed(capabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (session) =>
      Effect.gen(function* () {
        const events = yield* PubSub.unbounded<ProviderAdapterEvent>();
        const started = yield* DateTime.now;
        const active = new Map<string, AbortController>();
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
            model,
            capabilities,
            createdAt: started,
            updatedAt: started,
            lastError: null,
          },
          events: Stream.fromPubSub(events),
          ensureThread: ({ threadId }) =>
            Effect.gen(function* () {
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
          startTurn: (input) =>
            Effect.gen(function* () {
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
              const controller = new AbortController();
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
              yield* Effect.forkDetach(
                Effect.gen(function* () {
                  const answer = yield* Effect.tryPromise(() =>
                    execute(
                      input,
                      AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]),
                    ),
                  ).pipe(Effect.result);
                  active.delete(providerTurnId);
                  const now = yield* DateTime.now;
                  const text = answer._tag === "Success" ? answer.success.trim() : "";
                  const status = controller.signal.aborted
                    ? "interrupted"
                    : text
                      ? "completed"
                      : "failed";
                  if (answer._tag === "Failure") console.error(name, answer.failure);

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
                            message: name + " stopped without a reply. Check the local runner.",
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
            Effect.sync(() => active.get(providerTurnId)?.abort()),
          steerTurn: unsupported,
          respondToRuntimeRequest: unsupported,
          readThreadSnapshot: unsupported,
          rollbackThread: unsupported,
          forkThread: unsupported,
        };
      }),
  };
}
