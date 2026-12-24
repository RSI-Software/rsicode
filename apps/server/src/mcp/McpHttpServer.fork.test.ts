// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/process-env-in-effect -- toggles ~/.config/rsi/pr-watcher live across MCP requests.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { EnvironmentId, EventId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpRouter from "effect/http/HttpRouter";

import { forkSupersedes } from "../../../../scripts/lib/fork-supersedes.ts";
import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import { pullRequestAttachmentStoreTestLayer } from "../../testkit/PullRequestAttachments.fork.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as GitManager from "../git/GitManager.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as PullRequestSyncReactor from "../orchestration-v2/PullRequestSyncReactor.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as PullRequestFilesViewed from "../persistence/PullRequestFilesViewed.ts";
import * as PullRequestReviewGuides from "../persistence/PullRequestReviewGuides.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as PullRequestProviderRegistry from "../pullRequest/PullRequestProviderRegistry.ts";
import * as PullRequestReadCache from "../pullRequest/PullRequestReadCache.ts";
import * as PullRequestReviewGuideService from "../pullRequest/PullRequestReviewGuideService.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as PullRequestWatchService from "../pullRequest/PullRequestWatchService.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import * as McpToolAccessTestkit from "./McpToolAccess.testkit.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";
import * as PreviewAutomationBroker from "./PreviewAutomationBroker.ts";
import * as ToolFailures from "./ToolFailures.ts";
import * as PullRequestsHandlers from "./toolkits/pullRequests/handlers.ts";
import { RSI_PR_WATCH_REFUSAL_FORK } from "./toolkits/pullRequests/prWatcher.fork.ts";
import { PullRequestsToolkit } from "./toolkits/pullRequests/tools.ts";

const environmentId = EnvironmentId.make("environment-mcp-fork-test");
const environmentDescriptor = descriptorOf(environmentId, "MCP HTTP server fork test");
const layerEnvironment = Layer.succeed(ServerEnvironment.ServerEnvironment, {
  getEnvironmentId: Effect.succeed(environmentDescriptor.environmentId),
  getDescriptor: Effect.succeed(environmentDescriptor),
});
const layerSessionRegistry = McpSessionRegistry.layer.pipe(
  Layer.provide(layerEnvironment),
  Layer.provide(NodeCrypto.layer),
);

const makeLayerPullRequestsSupport = (
  prefix: string,
  servesProject: PullRequestService.PullRequestService["Service"]["servesProject"],
) => {
  const layerSupport = Layer.mergeAll(
    OrchestratorMcpService.layer,
    PreviewManager.layer,
    PreviewAutomationBroker.layer,
    DocumentText.layer,
  ).pipe(
    Layer.provideMerge(
      McpToolkitSupport.makeMcpTestBaseLayer({
        prefix,
        name: prefix,
        environmentDescriptor,
      }),
    ),
  );
  const layerPullRequests = PullRequestService.layer.pipe(
    Layer.provide(pullRequestAttachmentStoreTestLayer()),
    Layer.provide(PullRequestProviderRegistry.layer),
    Layer.provide(PullRequestFilesViewed.layer),
    Layer.provide(PullRequestReadCache.layer),
    Layer.provide(SourceControlRateLimit.layer),
  );
  const layerPullRequestsOverride = Layer.effect(
    PullRequestService.PullRequestService,
    Effect.map(PullRequestService.PullRequestService, (real) =>
      PullRequestService.PullRequestService.of({
        ...real,
        servesProject,
      }),
    ),
  ).pipe(Layer.provide(layerPullRequests));
  const layerGitManager = GitManager.layer.pipe(Layer.provide(layerPullRequestsOverride));
  return Layer.mergeAll(
    layerPullRequestsOverride,
    PullRequestReviewGuideService.layer.pipe(
      Layer.provide(PullRequestReviewGuides.layer),
      Layer.provide(layerPullRequestsOverride),
    ),
    layerGitManager,
    PullRequestSyncReactor.layer.pipe(
      Layer.provide(layerGitManager),
      Layer.provide(layerPullRequestsOverride),
    ),
    WorkspaceFolders.layer,
  ).pipe(Layer.provideMerge(layerSupport));
};

const seedThread = (
  eventSink: EventSink.EventSinkV2["Service"],
  threadId: ThreadId,
  projectId: ProjectId,
) =>
  eventSink.write({
    events: [
      {
        id: EventId.make(`seed:${threadId}`),
        type: "thread.created",
        threadId,
        occurredAt: DateTime.makeUnsafe(0),
        payload: McpToolAccessTestkit.idleThreadProjection({
          ...McpToolAccessTestkit.liveThreadShell(threadId),
          projectId,
        }).thread,
      },
    ],
  });

forkSupersedes({
  upstream:
    "apps/server/src/mcp/McpHttpServer.test.ts > lists watch tools only to threads that are not delegated children, and forge tools only where the project has a forge",
  reason:
    "RSI Code hides watch_pull_request from MCP tools/list while ~/.config/rsi/pr-watcher selects rsi, and restores it when it selects t3",
  commit: "pending",
});
it.effect(
  "hides watch_pull_request while rsi watches PRs, and lists it when pr-watcher is t3",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const configHome = yield* Effect.acquireRelease(
          Effect.sync(() => {
            const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rsicode-mcp-watcher-"));
            const previous = process.env.XDG_CONFIG_HOME;
            process.env.XDG_CONFIG_HOME = dir;
            return { dir, previous };
          }),
          ({ dir, previous }) =>
            Effect.sync(() => {
              if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
              else process.env.XDG_CONFIG_HOME = previous;
              NodeFS.rmSync(dir, { recursive: true, force: true });
            }),
        );
        const registryContext = yield* Layer.build(layerSessionRegistry);
        const registry = Context.get(registryContext, McpSessionRegistry.McpSessionRegistry);
        const supportContext = yield* Layer.build(
          makeLayerPullRequestsSupport("t3-mcp-pr-list-fork-", (projectId) =>
            Effect.succeed(projectId !== "project-noForgeToken"),
          ),
        );
        const eventSink = Context.get(supportContext, EventSink.EventSinkV2);
        const issueFor = (name: string, subagent: boolean) =>
          Effect.gen(function* () {
            const tid = ThreadId.make(`thread-${name}`);
            yield* seedThread(eventSink, tid, ProjectId.make(`project-${name}`));
            const issued = yield* registry.issue({
              threadId: tid,
              providerInstanceId: ProviderInstanceId.make("codex"),
              capabilities: new Set(["pull-requests"]),
              subagent,
            });
            return issued.config.authorizationHeader.slice("Bearer ".length);
          });
        const parentToken = yield* issueFor("parentToken", false);
        const childToken = yield* issueFor("childToken", true);
        const noForgeToken = yield* issueFor("noForgeToken", false);
        const serverLayer = McpHttpServer.layerMcpTransport(
          McpHttpServer.layerPullRequestsToolkit,
        ).pipe(
          Layer.provide(Layer.succeedContext(registryContext)),
          Layer.provide(Layer.succeedContext(supportContext)),
        );
        yield* HttpRouter.serve(serverLayer, { disableListenLog: true, disableLogger: true }).pipe(
          Layer.build,
        );
        const httpClient = yield* HttpClient.HttpClient;
        const listedTools = (token: string) =>
          Effect.gen(function* () {
            const headers = {
              accept: "application/json, text/event-stream",
              authorization: `Bearer ${token}`,
            };
            const initialize = yield* httpClient.post("/mcp", {
              headers,
              body: HttpBody.text(
                `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1.0.0"}}}`,
                "application/json",
              ),
            });
            const listed = yield* httpClient.post("/mcp", {
              headers: {
                ...headers,
                "mcp-session-id": initialize.headers["mcp-session-id"]!,
                "mcp-protocol-version": "2025-06-18",
              },
              body: HttpBody.text(
                `{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}`,
                "application/json",
              ),
            });
            const body = (yield* listed.json) as {
              readonly result: { readonly tools: ReadonlyArray<{ readonly name: string }> };
            };
            return body.result.tools.map((tool) => tool.name);
          });

        // Default watcher (`rsi`): `watch_pull_request` is hidden; `unwatch_pull_request` stays for cleanup.
        const rsiParentTools = yield* listedTools(parentToken);
        const rsiChildTools = yield* listedTools(childToken);
        const rsiNoForgeTools = yield* listedTools(noForgeToken);
        // Direct handler call under `rsi` also refuses with `RSI_PR_WATCH_REFUSAL_FORK` (covers handlers.ts hook).
        const handlerLayer = Layer.mergeAll(
          Layer.succeedContext(supportContext),
          ToolFailures.layer,
          Layer.succeed(PullRequestWatchService.PullRequestWatchService, {
            setWatching: () => Effect.die("watch_pull_request should refuse before setWatching"),
          }),
        );
        const prToolkit = yield* PullRequestsToolkit.pipe(
          Effect.provide(
            McpToolAccess.HandlersLayer.layer(PullRequestsHandlers.layer).pipe(
              Layer.provide(handlerLayer),
            ),
          ),
        );
        const watchExit = yield* Effect.exit(
          prToolkit
            .handle("watch_pull_request", {
              threadId: ThreadId.make("thread-parentToken"),
              url: "https://github.com/RSI-Software/rsi/pull/4531",
            })
            .pipe(
              Stream.unwrap,
              Stream.runCollect,
              Effect.provide(handlerLayer),
              Effect.provideService(McpInvocationContext.McpInvocationContext, {
                environmentId,
                requestNamespace: "pr-watch-handler-test",
                thread: undefined,
                client: {
                  sessionId: "pr-watch-handler-test",
                  label: "test",
                  access: "full-access",
                },
                capabilities: new Set(["pull-requests"] as const),
                issuedAt: 1,
              }),
            ),
        );
        expect(Exit.isFailure(watchExit)).toBe(true);
        if (Exit.isFailure(watchExit)) {
          expect(String(watchExit.cause)).toContain(RSI_PR_WATCH_REFUSAL_FORK);
        }
        expect(rsiParentTools).toEqual(
          expect.arrayContaining(["link_pull_request", "unwatch_pull_request"]),
        );
        expect(rsiParentTools).not.toContain("watch_pull_request");
        expect(rsiChildTools).toContain("link_pull_request");
        expect(rsiChildTools).not.toContain("watch_pull_request");
        expect(rsiChildTools).not.toContain("unwatch_pull_request");
        expect(rsiParentTools).toEqual(
          expect.arrayContaining([
            "pull_request_read",
            "pull_request_review",
            "pull_request_merge",
            "ci_logs",
            "ci_rerun",
          ]),
        );
        expect(rsiNoForgeTools).toContain("link_pull_request");
        expect(rsiNoForgeTools).not.toContain("watch_pull_request");
        expect(
          rsiNoForgeTools.filter(
            (name) => name.startsWith("pull_request_") || name.startsWith("ci_"),
          ),
        ).toEqual([]);

        // Switching `~/.config/rsi/pr-watcher` to `t3` restores `watch_pull_request` live.
        const watcherFile = NodePath.join(configHome.dir, "rsi", "pr-watcher");
        NodeFS.mkdirSync(NodePath.dirname(watcherFile), { recursive: true });
        NodeFS.writeFileSync(watcherFile, "t3\n");
        const t3ParentTools = yield* listedTools(parentToken);
        const t3ChildTools = yield* listedTools(childToken);
        const t3NoForgeTools = yield* listedTools(noForgeToken);
        expect(t3ParentTools).toEqual(
          expect.arrayContaining([
            "link_pull_request",
            "watch_pull_request",
            "unwatch_pull_request",
          ]),
        );
        expect(t3ChildTools).not.toContain("watch_pull_request");
        expect(t3NoForgeTools).toEqual(
          expect.arrayContaining(["link_pull_request", "watch_pull_request"]),
        );
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
