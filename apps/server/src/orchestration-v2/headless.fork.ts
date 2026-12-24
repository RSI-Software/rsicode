import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { DEFAULT_SERVER_SETTINGS, ServerSettingsError } from "@t3tools/contracts/settings";
import { TextGenerationError } from "@t3tools/contracts/git";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import type { ProviderAdapter } from "@t3tools/provider-core/server/ProviderAdapter";
import { DEFAULT_SIGNAL_EXPORT } from "@t3tools/shared/observability";
import * as OtelEnvironment from "@t3tools/shared/otelEnvironment";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpServer from "effect/http/HttpServer";
import * as Layer from "effect/Layer";
import * as NetAddress from "effect/net/NetAddress";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../project/ProjectFaviconResolver.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as T3ProjectFileLoader from "../project/T3ProjectFileLoader.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as LayoutCommandApprovals from "../workspace/LayoutCommandApprovals.ts";
import * as TaskFolderStore from "../workspace/TaskFolderStore.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as RestoreMissingWorktree from "../workspace/restoreMissingWorktree.ts";
import * as WorktrunkHookRunner from "../worktrunk/WorktrunkHookRunner.ts";
import * as CommandOutputHub from "./CommandOutputHub.ts";
import * as DelegateLaunches from "./DelegateLaunches.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderRuntimeRecoveryService from "./ProviderRuntimeRecoveryService.ts";
import * as RuntimeLayer from "./runtimeLayer.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

interface HeadlessOptions<E, R> {
  readonly directory: string;
  readonly adapters: Effect.Effect<ReadonlyArray<ProviderAdapter["Service"]>, E, R>;
}

const config = (directory: string) =>
  Layer.effect(
    ServerConfig.ServerConfig,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = path.resolve(directory);
      const paths = yield* ServerConfig.deriveServerPaths(baseDir, undefined);
      yield* ServerConfig.ensureServerDirectories(paths);
      const cwd = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "rsi-turn-" }));
      return ServerConfig.make({
        ...paths,
        baseDir,
        cwd,
        mode: "web",
        autoBootstrapProjectFromCwd: false,
        logWebSocketEvents: false,
        tailscaleServeEnabled: false,
        tailscaleServePort: 443,
        port: 0,
        host: undefined,
        desktopBootstrapToken: undefined,
        desktopTelemetryFd: undefined,
        desktopTelemetryControlFd: undefined,
        desktopBrowserFd: undefined,
        desktopBrowserControlFd: undefined,
        resourceMonitorPath: undefined,
        staticDir: undefined,
        devUrl: undefined,
        devAllowedOrigins: [],
        noBrowser: true,
        startupPresentation: "headless",
        logLevel: "Info",
        traceMinLevel: "Info",
        traceTimingEnabled: false,
        traceBatchWindowMs: 200,
        traceMaxBytes: 10 * 1024 * 1024,
        traceMaxFiles: 10,
        otlpTracesUrl: undefined,
        otlpMetricsUrl: undefined,
        otlpLogsUrl: undefined,
        otlpTracesExport: DEFAULT_SIGNAL_EXPORT,
        otlpMetricsExport: DEFAULT_SIGNAL_EXPORT,
        otlpLogsExport: DEFAULT_SIGNAL_EXPORT,
        otelEnvironment: OtelEnvironment.none,
      });
    }),
  );

const settings = Layer.effect(
  ServerSettings.ServerSettingsService,
  Effect.gen(function* () {
    const registry = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
    const instances = yield* Effect.forEach(yield* registry.list(), (instanceId) =>
      registry
        .get(instanceId)
        .pipe(Effect.map(({ driver }) => [instanceId, { driver, enabled: true }] as const)),
    );
    const snapshot = {
      ...DEFAULT_SERVER_SETTINGS,
      promptSuggestionsEnabled: false,
      providerInstances: Object.fromEntries(instances),
    };
    const readOnly = () =>
      Effect.fail(
        new ServerSettingsError({
          settingsPath: "headless",
          operation: "write-file",
          cause: "RSI owns runtime settings",
        }),
      );
    return ServerSettings.ServerSettingsService.of({
      start: Effect.void,
      ready: Effect.void,
      getSettings: Effect.succeed(snapshot),
      updateSettings: readOnly,
      updateProviderInstance: readOnly,
      updateProjectMcpServer: readOnly,
      updateProjectSettingsOverrides: readOnly,
      withSettingsSnapshot: Effect.fn("Headless.withSettingsSnapshot")((use) => use(snapshot)),
      streamChanges: Stream.never,
      subscribeChanges: Effect.succeed(Stream.never),
    });
  }),
);

// RSI supplies inference only through the adapters. Never discover local CLI providers.
const unavailable = () =>
  Effect.fail(
    new TextGenerationError({ operation: "headless", detail: "No auxiliary text generation" }),
  );
const generation = Layer.succeed(
  TextGeneration.TextGeneration,
  TextGeneration.TextGeneration.of({
    generateTranscriptionPostProcessing: unavailable,
    generateCommitMessage: unavailable,
    generatePrContent: unavailable,
    generateBranchName: unavailable,
    generateThreadTitle: unavailable,
    generateReviewGuide: unavailable,
  }),
);

// V2 manages per-turn credential lifetimes. Its desktop endpoint is deliberately
// unbound. RSI adapters bring their own intercom and do not use that endpoint.
const credentials = McpSessionRegistry.layer.pipe(
  Layer.provide(
    Layer.succeed(
      HttpServer.HttpServer,
      HttpServer.make({
        address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 0),
        serve: () => Effect.die("The headless runtime does not serve desktop MCP"),
      }),
    ),
  ),
  Layer.provide(
    Layer.effect(
      ServerEnvironment.ServerEnvironment,
      Effect.map(ServerEnvironment.ServerEnvironmentIdentity, ({ getEnvironmentId }) => ({
        getEnvironmentId,
        getDescriptor: Effect.die("No desktop environment"),
      })),
    ).pipe(Layer.provide(ServerEnvironment.layerIdentity)),
  ),
);

const policy = Layer.effect(
  RuntimePolicy.RuntimePolicyV2,
  Effect.map(ServerConfig.ServerConfig, ({ cwd }) =>
    RuntimePolicy.RuntimePolicyV2.of({
      resolve: Effect.fn("Headless.resolve")(function* ({ thread, modelSelection }) {
        if (thread.worktreePath !== null) {
          return yield* new RuntimePolicy.RuntimePolicyResolveError({
            projectId: thread.projectId,
            providerInstanceId: modelSelection.instanceId,
            cause: "Headless threads cannot use worktrees",
          });
        }
        return {
          cwd,
          runtimeMode: "approval-required" as const,
          interactionMode: thread.interactionMode,
        };
      }),
    }),
  ),
);

// Turn start tries to recreate a missing checkout before it resolves the
// provider policy. Reject the checkout at both public command boundaries.
type DispatchCommand = Parameters<Orchestrator.OrchestratorV2Shape["dispatch"]>[0];
const withoutWorktrees =
  <E>(
    dispatch: (
      command: DispatchCommand,
    ) => Effect.Effect<Orchestrator.OrchestratorV2DispatchResult, E>,
  ) =>
  (command: DispatchCommand) =>
    "worktreePath" in command && command.worktreePath != null
      ? Effect.fail(
          new Orchestrator.OrchestratorCommandRejectedError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Headless threads cannot use worktrees",
          }),
        )
      : dispatch(command);

const startup = Layer.effectContext(
  Effect.gen(function* () {
    const recovery = yield* ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const management = yield* ThreadManagementService.ThreadManagementService;
    const sink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    yield* recovery.recover;
    yield* orchestrator.recoverDelegatedTasks;
    yield* EffectWorker.runDaemon.pipe(Effect.forkScoped);
    return Context.make(Orchestrator.OrchestratorV2, {
      ...orchestrator,
      dispatch: withoutWorktrees(orchestrator.dispatch),
    }).pipe(
      Context.add(ThreadManagementService.ThreadManagementService, {
        ...management,
        dispatch: withoutWorktrees(management.dispatch),
      }),
      Context.add(EventSink.EventSinkV2, sink),
      Context.add(ProjectionStore.ProjectionStoreV2, projections),
    );
  }),
);

/** One trusted state directory per runtime. Adapters own their sandbox and identity. */
export function headlessRuntime<E, R>({ directory, adapters }: HeadlessOptions<E, R>) {
  const providers = ProviderAdapterRegistry.layerFromAdaptersEffect(adapters);
  const graph = Layer.mergeAll(
    DelegateLaunches.layer,
    RuntimeLayer.layerOrchestratorProvided,
    RuntimeLayer.layerThreadManagementProvided,
    RuntimeLayer.layerEffectWorkerProvided,
    RuntimeLayer.layerProviderContinuationWorkerProvided,
    RuntimeLayer.layerProviderRuntimeRecoveryProvided,
    RuntimeLayer.layerEventSink,
  ).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        ProviderContinuationRequests.layer,
        policy,
        ProjectionStore.layer,
        CommandOutputHub.layer.pipe(
          Layer.provide(Layer.merge(RuntimeLayer.layerEventSink, ProjectionStore.layer)),
        ),
        generation,
        RestoreMissingWorktree.layerThreadWorktreeRestore,
      ),
    ),
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(ProjectSetupScriptRunner.ProjectSetupScriptRunner, {
          runForThread: Effect.fn("Headless.runForThread")(() =>
            Effect.succeed({ status: "no-script" as const }),
          ),
        }),
        CheckpointStore.layer,
        TaskFolders.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              TaskFolderStore.layer,
              LayoutCommandApprovals.layer,
              ProjectStore.layer,
              ProjectionStore.layer,
            ),
          ),
        ),
        RuntimeLayer.layerProjectService,
      ),
    ),
    Layer.provide(
      Layer.mergeAll(
        GitWorkflowService.layerGitOnly,
        ProjectEnrichmentService.layer.pipe(
          Layer.provide(
            Layer.merge(RepositoryIdentityResolver.layer, ProjectFaviconResolver.layer),
          ),
          Layer.provide(T3ProjectFileLoader.layer),
        ),
      ),
    ),
    Layer.provide(
      Layer.merge(
        WorkspacePaths.layer,
        WorktrunkHookRunner.layer.pipe(Layer.provide(ProcessRunner.layer)),
      ),
    ),
    Layer.provide(VcsDriverRegistry.layer),
    Layer.provide(GitVcsDriver.layer),
    Layer.provide(VcsProcess.layer),
    Layer.provide(
      Layer.mergeAll(
        ProviderInstanceRegistry.layerEmpty,
        McpProviderSessions.layer,
        credentials,
        Layer.effect(
          ManagedPolicy.ManagedPolicy,
          ManagedPolicy.fromDocument("headless", undefined),
        ),
        settings.pipe(Layer.provideMerge(providers)),
        Sqlite.layerConfig,
      ),
    ),
    Layer.provide(config(directory)),
    Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
  );
  // V2 module layers are singletons. Scope their memoization to this runtime
  // so sibling Spaces never share the first database, adapter pool, or worker.
  // Keep the outer layer memoized when multiple consumers use this instance.
  return Layer.suspend(() => startup.pipe(Layer.provide(graph), Layer.fresh));
}
