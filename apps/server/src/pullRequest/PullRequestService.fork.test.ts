import { assert, it } from "@effect/vitest";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { PullRequestProviderError } from "@t3tools/source-control-core/server/PullRequestProvider";
import { fakePullRequestProvider } from "@t3tools/source-control-testing/fakeSourceControlDriver";
import * as Effect from "effect/Effect";

import { makePullRequestServiceHarness } from "../../testkit/PullRequestServiceHarness.ts";

const projectId = ProjectId.make("p1");
const github = fakePullRequestProvider("github");
const attachmentCapabilities = { ...github.capabilities, attachments: true };

function project(repository: string): OrchestrationProjectShell {
  return {
    id: projectId,
    title: repository,
    workspaceRoot: "/a",
    repositoryIdentity: {
      canonicalKey: `github.com/${repository}`,
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: `https://github.com/${repository}.git`,
      },
      provider: github.kind,
      displayName: repository,
    },
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-07-01T00:00:00Z",
    updatedAt: "2026-07-01T00:00:00Z",
  };
}

it.effect("uses the requested project to read another repository on the same host", () =>
  Effect.gen(function* () {
    const repositories: string[] = [];
    const { service } = yield* makePullRequestServiceHarness({
      projects: [project("pingdotgg/t3code")],
      providers: [
        fakePullRequestProvider("github", {
          getDiff: (input) => {
            repositories.push(input.repository);
            return Effect.succeed({ patch: "", truncated: false, nextCursor: null });
          },
        }),
      ],
    });
    yield* service.diff({
      projectId,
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
    const reference = { projectId, repository: "acme/web", number: 1 };
    const { service } = yield* makePullRequestServiceHarness({
      projects: [project(reference.repository)],
      providers: [
        fakePullRequestProvider("github", {
          capabilities: attachmentCapabilities,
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
    const requestFailed = new PullRequestProviderError({
      provider: github.kind,
      operation: "uploadAttachment",
      reason: "failed",
      detail: "HTTP 404",
    });
    const { service } = yield* makePullRequestServiceHarness({
      projects: [project("acme/web")],
      providers: [
        fakePullRequestProvider("github", {
          capabilities: attachmentCapabilities,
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
        projectId,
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
