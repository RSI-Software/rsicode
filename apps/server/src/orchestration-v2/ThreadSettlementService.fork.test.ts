import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { EventId, MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as GitManager from "../git/GitManager.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as ServerActivation from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as PendingSettleScripts from "./PendingSettleScripts.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ThreadSettlementService from "./ThreadSettlementService.ts";

const NOW = DateTime.makeUnsafe("2026-08-28T12:00:00.000Z");
// Queued by the user days ago, far past the queued-turn grace window.
const HELD_AT = DateTime.makeUnsafe("2026-08-20T12:00:00.000Z");

const appThread = (
  id: string,
  settledOverride: OrchestrationV2AppThread["settledOverride"],
  parentThreadId: ThreadId | null,
): OrchestrationV2AppThread => {
  const threadId = ThreadId.make(id);
  return {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId: ProjectId.make("settlement-project"),
    title: id,
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage:
      parentThreadId === null
        ? { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId }
        : { parentThreadId, relationshipToParent: "subagent", rootThreadId: parentThreadId },
    forkedFrom: null,
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
    settledOverride,
    settledAt: settledOverride === "settled" ? NOW : null,
    lastVisitedAt: null,
    deletedAt: null,
  };
};

const settlementLayer = Effect.fn("forkSettlementLayer")(function* () {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const commands = yield* Ref.make<ReadonlyArray<unknown>>([]);
  const candidateReads = yield* Queue.unbounded<void>();
  const dependencies = Layer.mergeAll(
    PendingSettleScripts.layer,
    Layer.mock(ProjectStore.ProjectStoreV2)({ listShells: () => Effect.succeed([]) }),
    Layer.succeed(ProjectionStore.ProjectionStoreV2, {
      ...store,
      getSettlementCandidates: (threadId) =>
        Queue.offer(candidateReads, undefined).pipe(
          Effect.andThen(store.getSettlementCandidates(threadId)),
        ),
    }),
    Layer.mock(Orchestrator.OrchestratorV2)({
      streamDomainEvents: Stream.never,
      dispatch: (command) =>
        Ref.update(commands, (recorded) => [...recorded, command]).pipe(
          Effect.as({ sequence: 1, storedEvents: [] }),
        ),
    }),
    Layer.mock(TerminalManager.TerminalManager)({
      hasActiveSubprocess: () => Effect.succeed(false),
    }),
    Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({}),
    Layer.mock(GitManager.GitManager)({}),
    Layer.mock(PullRequestService.PullRequestService)({
      pollsChecks: () => false,
      subscribeMerges: Effect.succeed(Stream.never),
      subscribeRefreshes: Stream.never,
    }),
    Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({}),
    Layer.mock(ServerSettings.ServerSettingsService)({
      getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
      subscribeChanges: Effect.succeed(Stream.never),
    }),
    Layer.succeed(ServerActivation.ServerActivation, Effect.void),
    Layer.succeed(
      SecureRandom.SecureRandom,
      SecureRandom.make((size) => new Uint8Array(size)),
    ),
    FileSystem.layerNoop({}),
    Path.layer,
  );
  return {
    commands,
    candidateReads,
    dependencies,
  };
});

describe("ThreadSettlementServiceV2 queued messages", () => {
  it.effect("skips a subagent with a held queued message until the queue is cleared", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(NOW));
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const parent = appThread("settled-parent", "settled", null);
      const child = appThread("held-child", null, parent.id);
      for (const thread of [parent, child]) {
        yield* store.apply({
          type: "thread.created",
          id: EventId.make(`created:${thread.id}`),
          threadId: thread.id,
          occurredAt: thread.createdAt,
          payload: thread,
        });
      }
      const held: OrchestrationV2Run = {
        id: RunId.make(`run:${child.id}`),
        threadId: child.id,
        ordinal: 1,
        providerInstanceId: child.providerInstanceId,
        modelSelection: child.modelSelection,
        providerThreadId: null,
        userMessageId: MessageId.make(`message:${child.id}`),
        rootNodeId: null,
        activeAttemptId: null,
        status: "queued",
        queueHeld: true,
        requestedAt: HELD_AT,
        startedAt: null,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      };
      yield* store.apply({
        type: "run.created",
        id: EventId.make(`created:${held.id}`),
        threadId: child.id,
        occurredAt: HELD_AT,
        payload: held,
      });
      yield* store.apply({
        type: "message.updated",
        id: EventId.make(`created:${held.userMessageId}`),
        threadId: child.id,
        occurredAt: HELD_AT,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: held.userMessageId,
          threadId: child.id,
          runId: held.id,
          nodeId: null,
          role: "user",
          text: "held",
          attachments: [],
          streaming: false,
          createdAt: HELD_AT,
          updatedAt: HELD_AT,
        },
      });
      const fixture = yield* settlementLayer();
      yield* Effect.gen(function* () {
        const service = yield* ThreadSettlementService.make;
        yield* service.start();
        yield* Queue.take(fixture.candidateReads);
        yield* service.drain;
        expect(yield* Ref.get(fixture.commands)).toEqual([]);

        yield* store.apply({
          type: "run.updated",
          id: EventId.make(`cancelled:${held.id}`),
          threadId: child.id,
          occurredAt: NOW,
          payload: { ...held, status: "cancelled", completedAt: NOW },
        });
        yield* TestClock.adjust("1 minute");
        yield* Queue.take(fixture.candidateReads);
        yield* service.drain;
        expect(yield* Ref.get(fixture.commands)).toEqual([
          expect.objectContaining({ type: "thread.auto-settle", threadId: child.id }),
        ]);
      }).pipe(Effect.provide(fixture.dependencies));
    }).pipe(
      Effect.provide(
        ProjectionStore.layer.pipe(
          Layer.provide(NodeCrypto.layerDigest),
          Layer.provideMerge(SqlitePersistence.layerMemory),
        ),
      ),
    ),
  );
});
