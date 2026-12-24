import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  ProviderThreadId,
  ProviderTurnId,
  TurnItemId,
  MessageId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import {
  ProviderAdapterProtocolError,
  ProviderAdapterSteerDeclinedError,
  type ProviderAdapter,
  type ProviderAdapterEvent,
  type ProviderAdapterTurnInput,
} from "@t3tools/provider-core/server/ProviderAdapter";
import { PiProviderCapabilities } from "@t3tools/provider-pi/server/driver";
import { ClaudeProviderCapabilities } from "./Adapters/ClaudeAdapterSupport.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import type { JobMessage, JobStep } from "./sharedRuntime.fork.ts";

const profiles = {
  pi: PiProviderCapabilities,
  claudeAgent: ClaudeProviderCapabilities,
  codex: CodexProviderCapabilities,
};
export type Driver = keyof typeof profiles;

/** Both reports return false once the turn is over. */
export interface JobControls {
  readonly step: (step: JobStep) => Effect.Effect<boolean>;
  /** A message the job never takes runs as the next turn. */
  readonly take: (messageId: string) => Effect.Effect<boolean>;
  readonly onMessage: (listener: (message: JobMessage) => void) => void;
}
interface ActiveTurn {
  readonly model: string;
  readonly stopped: Deferred.Deferred<void>;
  readonly offered: Map<string, JobMessage>;
  listener: ((message: JobMessage) => void) | undefined;
}

export function make<E>(
  name: Driver,
  takesMessages: boolean,
  execute: (input: ProviderAdapterTurnInput, controls: JobControls) => Effect.Effect<string, E>,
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
    turns: { ...base.turns, supportsActiveSteering: takesMessages },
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
      const active = new Map<string, ActiveTurn>();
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
          const turn: ActiveTurn = {
            model: input.modelSelection.model,
            stopped: yield* Deferred.make<void>(),
            offered: new Map(),
            listener: undefined,
          };
          active.set(providerTurnId, turn);
          const open = new Map<string, OrchestrationV2TurnItem>();
          const settled = new Set<string>();
          const item = {
            threadId,
            runId,
            nodeId,
            providerThreadId,
            providerTurnId,
            nativeItemRef: null,
            parentItemId: null,
            // V2 places items in the order they first arrive, so the answer comes last.
            ordinal: runOrdinal * 100 + 1,
            title: null,
          };
          const publish = (turnItem: OrchestrationV2TurnItem) =>
            PubSub.publish(events, { type: "turn_item.updated", driver, turnItem });
          const controls: JobControls = {
            step: Effect.fn("JobAdapter.step")(function* (step) {
              if (active.get(providerTurnId) !== turn) return false;
              if (settled.has(step.key)) return true;
              const now = yield* DateTime.now;
              const id = "step:" + attemptId + ":" + step.key;
              const base = {
                ...item,
                id: TurnItemId.make(id),
                status: step.status,
                startedAt: open.get(step.key)?.startedAt ?? now,
                completedAt: step.status === "running" ? null : now,
                updatedAt: now,
              };
              const streaming = step.status === "running";
              const next: OrchestrationV2TurnItem =
                step.kind === "tool"
                  ? {
                      ...base,
                      type: "dynamic_tool",
                      toolName: step.name,
                      input: step.input,
                      ...(step.output === undefined ? {} : { output: step.output }),
                    }
                  : step.kind === "reasoning"
                    ? { ...base, type: "reasoning", text: step.text, streaming }
                    : {
                        ...base,
                        type: "assistant_message",
                        phase: "commentary",
                        messageId: MessageId.make(id),
                        text: step.text,
                        streaming,
                      };
              if (streaming) open.set(step.key, next);
              else {
                open.delete(step.key);
                settled.add(step.key);
              }
              yield* publish(next);
              return true;
            }),
            take: Effect.fn("JobAdapter.take")(function* (messageId) {
              if (active.get(providerTurnId) !== turn || !turn.offered.has(messageId)) return false;
              yield* PubSub.publish(events, {
                type: "steer.updated",
                driver,
                threadId,
                runId,
                messageId: MessageId.make(messageId),
                status: "completed",
              });
              return true;
            }),
            onMessage: (listener) => {
              turn.listener = listener;
              for (const message of turn.offered.values()) listener(message);
            },
          };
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
              const answer = yield* execute(input, controls).pipe(
                Effect.result,
                Effect.raceFirst(Deferred.await(turn.stopped)),
              );
              active.delete(providerTurnId);
              const now = yield* DateTime.now;
              const text = answer?._tag === "Success" ? answer.success.trim() : "";
              const status = answer === undefined ? "interrupted" : text ? "completed" : "failed";

              // V2 leaves an open tool call running after its turn.
              for (const step of open.values()) {
                yield* publish({
                  ...step,
                  ...("streaming" in step ? { streaming: false } : {}),
                  status: "interrupted",
                  completedAt: now,
                  updatedAt: now,
                });
              }
              if (status === "completed")
                yield* publish({
                  ...item,
                  id: TurnItemId.make("answer:" + attemptId),
                  status,
                  startedAt,
                  completedAt: now,
                  updatedAt: now,
                  type: "assistant_message",
                  messageId: MessageId.make("answer:" + attemptId),
                  text,
                  streaming: false,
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
                      failureItemOrdinal: item.ordinal,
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
            return pending
              ? Deferred.succeed(pending.stopped, undefined).pipe(Effect.asVoid)
              : Effect.void;
          }),
        // V2 sends a message that no job took again, as the next turn.
        reportsSteerAcceptance: true,
        steerTurn: ({ providerThread, providerTurnId, message, modelSelection }) =>
          Effect.suspend(() => {
            const turn = active.get(providerTurnId);
            // V2 counts its own notices as read once steered, and a job can still miss them.
            if (
              !turn ||
              message.createdBy === "system" ||
              (modelSelection !== undefined && modelSelection.model !== turn.model)
            )
              return Effect.fail(
                new ProviderAdapterSteerDeclinedError({
                  driver,
                  providerThreadId: providerThread.id,
                  providerTurnId,
                }),
              );
            const { messageId, text, senderThreadId = null } = message;
            if (turn.offered.has(messageId)) return Effect.void;
            const offer = { messageId, senderThreadId, text };
            turn.offered.set(messageId, offer);
            turn.listener?.(offer);
            return Effect.void;
          }),
        respondToRuntimeRequest: unsupported,
        readThreadSnapshot: unsupported,
        rollbackThread: unsupported,
        forkThread: unsupported,
      };
    }),
  };
}
