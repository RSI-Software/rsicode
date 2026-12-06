import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as KeyValueStore from "effect/persistence/KeyValueStore";
import * as Persistence from "effect/persistence/Persistence";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  type OrchestrationProjectShell,
  type ProjectId,
  type PullRequestReviewCapabilities,
  type PullRequestReviewerCapabilities,
  SourceControlProviderKind,
} from "@t3tools/contracts";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import type { SourceControlProvider } from "@t3tools/source-control-core/server/SourceControlProvider";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import {
  PullRequestProviderError,
  type PullRequestProviderApi,
} from "@t3tools/source-control-core/server/PullRequestProvider";
import { PullRequestProviderRegistry, fromProviders } from "./PullRequestProviderRegistry.ts";
import * as PullRequestService from "./PullRequestService.ts";
import * as PullRequestReadCache from "./PullRequestReadCache.ts";
import { PullRequestAttachmentStore } from "./PullRequestAttachmentStore.ts";
import { PullRequestFilesViewedRepository } from "../persistence/PullRequestFilesViewed.ts";
function project(input: {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly repository?: string;
  readonly provider?: string;
  readonly host?: string;
}): OrchestrationProjectShell {
  // The host defaults from the provider, so a fixture only names one when the point of the
  // test is two hosts of the same kind.
  const host = input.host ?? (input.provider === "gitlab" ? "gitlab.com" : "github.com");
  return {
    id: input.id as ProjectId,
    title: input.title,
    workspaceRoot: input.workspaceRoot,
    ...(input.repository
      ? {
          repositoryIdentity: {
            canonicalKey: `${host}/${input.repository}`,
            locator: {
              source: "git-remote" as const,
              remoteName: "origin",
              remoteUrl: `https://${host}/${input.repository}.git`,
            },
            provider: SourceControlProviderKind.make(input.provider ?? "github"),
            displayName: input.repository,
          },
        }
      : {}),
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-07-01T00:00:00Z",
    updatedAt: "2026-07-01T00:00:00Z",
  };
}
const requestFailed = new PullRequestProviderError({
  provider: SourceControlProviderKind.make("github"),
  operation: "listChangeRequests",
  reason: "failed",
  detail: "HTTP 404",
});
/** Everything a host could offer, so a fixture only narrows what its own test is about. */
const FULL_REVIEW: PullRequestReviewCapabilities = {
  inlineComment: true,
  reply: true,
  resolve: true,
  verdicts: ["comment", "approve", "request-changes"],
};
const FULL_REVIEWERS: PullRequestReviewerCapabilities = { request: true, listCandidates: true };
/** A provider whose every call is supplied by the test; anything unset succeeds emptily. */
function fakeProvider(
  kind: SourceControlProviderKind,
  overrides: Partial<PullRequestProviderApi> = {},
): PullRequestProviderApi {
  return {
    kind,
    capabilities: {
      diff: true,
      comment: true,
      actions: ["merge", "ready", "draft", "close", "reopen"],
      mergeMethods: ["merge"],
      search: true,
      reactions: true,
      review: FULL_REVIEW,
      reviewers: FULL_REVIEWERS,
      edit: { changeRequest: true, comment: true },
    },
    getViewer: () => Effect.succeed("bilal"),
    // A viewer who may do everything the host can, so a test only narrows what it is about.
    getViewerPermissions: () =>
      Effect.succeed({
        actions: ["merge", "ready", "draft", "close", "reopen"],
        comment: true,
        resolve: true,
        verdicts: ["comment", "approve", "request-changes"],
        requestReviewers: true,
      }),
    listChangeRequests: () => Effect.succeed({ items: [], truncated: false, continues: true }),
    getChangeRequest: () => Effect.die("unused"),
    getChangeRequestActivity: () => Effect.die("unused"),
    getDiff: () => Effect.die("unused"),
    runAction: () => Effect.void,
    updateChangeRequest: () => Effect.void,
    comment: () => Effect.void,
    updateComment: () => Effect.void,
    submitReview: () => Effect.void,
    replyToThread: () => Effect.void,
    setThreadResolution: () => Effect.void,
    setReaction: () => Effect.void,
    listReviewerCandidates: () => Effect.succeed({ candidates: [], truncated: false }),
    setReviewerRequest: () => Effect.void,
    ...overrides,
  };
}
function makeService(input: {
  readonly projects: ReadonlyArray<OrchestrationProjectShell>;
  readonly providers: ReadonlyArray<PullRequestProviderApi>;
  readonly resolveHandle?: SourceControlProviderRegistry.SourceControlProviderRegistry["Service"]["resolveHandle"];
  readonly attachmentStore?: Partial<PullRequestAttachmentStore["Service"]>;
}) {
  return PullRequestService.make.pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.mock(ServerSettingsService.ServerSettingsService)({
          getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        }),
        Layer.succeed(PullRequestProviderRegistry, fromProviders(input.providers)),
        Layer.mock(PullRequestAttachmentStore)({
          createUploadUrl: () => Effect.die("unused"),
          resolvePendingPath: () => null,
          deletePending: () => Effect.void,
          ...input.attachmentStore,
        }),
        Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
          resolveLink: () => Effect.undefined,
          resolveHandle:
            input.resolveHandle ?? (() => Effect.die("Unexpected provider refinement")),
          get: () => Effect.succeed({} as SourceControlProvider["Service"]),
        }),
        Layer.mock(ProjectService.ProjectService)({
          listShells: (options) =>
            Effect.succeed(
              input.projects.filter((project) => options?.projectIds?.includes(project.id) ?? true),
            ),
          getShell: (projectId) =>
            Effect.succeed(Option.fromNullishOr(input.projects.find((p) => p.id === projectId))),
        }),
        Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({
          resolve: () => Effect.succeed(null),
        }),
        Layer.mock(PullRequestFilesViewedRepository)({
          list: () => Effect.die("unused"),
          set: () => Effect.die("unused"),
        }),
        SourceControlRateLimit.layer,
        Layer.effect(PullRequestReadCache.PullRequestReadCache, PullRequestReadCache.make).pipe(
          Layer.provide(Persistence.layerKvs),
          Layer.provide(KeyValueStore.layerMemory),
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );
}
it.effect(
  "keeps activity's revision through turns but refreshes it for edits and explicit refreshes",
  () =>
    Effect.gen(function* () {
      const ref = { projectId: "p1" as ProjectId, repository: "acme/web", number: 1 };
      const service = yield* makeService({
        projects: [
          project({ id: "p1", title: "web", workspaceRoot: "/w", repository: ref.repository }),
        ],
        providers: [fakeProvider(SourceControlProviderKind.make("github"))],
      });
      const revision = (activity: boolean) =>
        Stream.runHead(
          activity ? service.subscribeActivityRefreshesFork : service.subscribeRefreshes,
        ).pipe(Effect.map(Option.getOrThrow));

      yield* service.invalidate({ reference: ref }, { notifyReaders: true });
      let activityRevision = yield* revision(true);
      assert.strictEqual(yield* revision(false), activityRevision);
      for (let turn = 0; turn < 20; turn++) yield* service.refreshAfterTurn(ref.projectId);
      assert.strictEqual(yield* revision(true), activityRevision);
      assert.isAbove(yield* revision(false), activityRevision);

      for (const edit of [
        service.comment({ ...ref, body: "new comment" }),
        service.runAction({ ...ref, action: "close" }),
        service.invalidate({}, { notifyReaders: true }),
      ]) {
        yield* edit;
        const next = yield* revision(true);
        assert.isAbove(next, activityRevision);
        activityRevision = next;
        yield* service.refreshAfterTurn(ref.projectId);
        assert.strictEqual(yield* revision(true), activityRevision);
      }
    }),
);

/** A row as a host that reads several repositories at once hands it over. */
it.effect("uses the requested project to read another repository on the same host", () =>
  Effect.gen(function* () {
    const repositories: string[] = [];
    const service = yield* makeService({
      projects: [
        project({ id: "p1", title: "t3code", workspaceRoot: "/a", repository: "pingdotgg/t3code" }),
      ],
      providers: [
        fakeProvider(SourceControlProviderKind.make("github"), {
          getDiff: (input) => {
            repositories.push(input.repository);
            return Effect.succeed({ patch: "", truncated: false, nextCursor: null });
          },
        }),
      ],
    });
    yield* service.diff({
      projectId: "p1" as ProjectId,
      host: "github.com",
      repository: "other/repo",
      number: 1,
    });
    assert.deepStrictEqual(repositories, ["other/repo"]);
  }),
);
it.effect("stages and publishes an attachment through the selected project's provider", () =>
  Effect.gen(function* () {
    const staged: Array<{
      name: string;
      mimeType: string;
      sizeBytes: number;
    }> = [];
    const published: Array<{
      cwd: string;
      repository: string;
      host: string;
      path: string;
      name: string;
      mimeType: string;
    }> = [];
    const deleted: Array<string> = [];
    const reference = { projectId: "p1" as ProjectId, repository: "acme/web", number: 1 };
    const service = yield* makeService({
      projects: [project({ id: "p1", title: "web", workspaceRoot: "/a", repository: "acme/web" })],
      providers: [
        fakeProvider(SourceControlProviderKind.make("github"), {
          capabilities: {
            ...fakeProvider(SourceControlProviderKind.make("github")).capabilities,
            attachments: true,
          },
          uploadAttachment: (input) => {
            published.push(input);
            return Effect.succeed("![demo.png](https://github.com/user-attachments/assets/id)");
          },
        }),
      ],
      attachmentStore: {
        createUploadUrl: (input) => {
          staged.push(input);
          return Effect.succeed({
            attachmentId: "pending-id",
            relativeUrl: "/api/attachments/upload?token=signed",
            expiresAt: 123,
          });
        },
        resolvePendingPath: (attachmentId) =>
          attachmentId === "pending-id" ? "/staged/pending-id.png" : null,
        deletePending: (attachmentId) =>
          Effect.sync(() => {
            deleted.push(attachmentId);
          }),
      },
    });
    const prepared = yield* service.createAttachmentUploadUrl({
      ...reference,
      name: "demo.png",
      mimeType: "image/png",
      sizeBytes: 42,
    });
    const uploaded = yield* service.uploadAttachment({
      ...reference,
      name: "demo.png",
      mimeType: "image/png",
      attachmentId: prepared.attachmentId,
    });
    assert.deepStrictEqual(staged, [{ name: "demo.png", mimeType: "image/png", sizeBytes: 42 }]);
    assert.deepStrictEqual(published, [
      {
        cwd: "/a",
        repository: "acme/web",
        host: "github.com",
        path: "/staged/pending-id.png",
        name: "demo.png",
        mimeType: "image/png",
      },
    ]);
    assert.deepStrictEqual(uploaded, {
      insertion: "![demo.png](https://github.com/user-attachments/assets/id)",
    });
    assert.deepStrictEqual(deleted, ["pending-id"]);
  }),
);
it.effect("removes a staged attachment when publication fails", () =>
  Effect.gen(function* () {
    const deleted: Array<string> = [];
    const service = yield* makeService({
      projects: [project({ id: "p1", title: "web", workspaceRoot: "/a", repository: "acme/web" })],
      providers: [
        fakeProvider(SourceControlProviderKind.make("github"), {
          capabilities: {
            ...fakeProvider(SourceControlProviderKind.make("github")).capabilities,
            attachments: true,
          },
          uploadAttachment: () => Effect.fail(requestFailed),
        }),
      ],
      attachmentStore: {
        resolvePendingPath: () => "/staged/pending-id.png",
        deletePending: (attachmentId) =>
          Effect.sync(() => {
            deleted.push(attachmentId);
          }),
      },
    });
    const error = yield* Effect.flip(
      service.uploadAttachment({
        projectId: "p1" as ProjectId,
        repository: "acme/web",
        number: 1,
        name: "demo.png",
        mimeType: "image/png",
        attachmentId: "pending-id",
      }),
    );
    assert.strictEqual(error._tag, "PullRequestOperationError");
    assert.deepStrictEqual(deleted, ["pending-id"]);
  }),
);
