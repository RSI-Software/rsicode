import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as GraphQLClient from "effect/graphql/GraphQLClient";
import * as GraphQLResolver from "effect/graphql/GraphQLResolver";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as GitHubGraphQlClient from "./gitHubGraphQlClient.ts";
import * as GitHubRest from "./GitHubRest.ts";
import { PullRequestBatchesGraphQLGroup } from "./pullRequestBatches.graphql.ts";

const NOW = Date.parse("2026-12-22T09:00:00.000Z");
const RESET = NOW + 600_000;
const refusal = {
  errors: [{ type: "RATE_LIMIT", code: "graphql_rate_limit", message: "Try again later." }],
};

it.effect("a RATE_LIMIT refusal stops GraphQL requests until its reset time", () => {
  let requests = 0;
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      requests++;
      return HttpClientResponse.fromWeb(
        request,
        Response.json(refusal, { headers: { "x-ratelimit-reset": String(RESET / 1_000) } }),
      );
    }),
  );
  const layer = GitHubRest.layerWithDependencies.pipe(
    Layer.provideMerge(SourceControlRateLimit.layer),
    Layer.provideMerge(
      TestSourceControlHost.layer({
        process: { run: () => Effect.succeed(TestSourceControlHost.processOutput("gh-token\n")) },
      }),
    ),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(FeatureFlags.layerTest({})),
    Layer.provide(FileSystem.layerNoop({})),
    Layer.provideMerge(Layer.succeed(HttpClient.HttpClient, http)),
  );
  return Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const client = yield* GraphQLClient.make(
      PullRequestBatchesGraphQLGroup.middleware(GitHubGraphQlClient.GitHubGraphQlAuth),
    ).pipe(Effect.provide(GitHubGraphQlClient.layer));
    const resolver = GraphQLResolver.aliased(client.PullRequestStats, {
      batchKey: GitHubGraphQlClient.batchKey,
    });
    const target = { host: "github.com", operation: "stats" };
    const read = GraphQLResolver.request({ owner: "acme", name: "web", number: 7 }, resolver).pipe(
      Effect.provideService(GitHubGraphQlClient.GitHubGraphQlTarget, target),
      Effect.flip,
    );
    expect(yield* read).toMatchObject({ _tag: "GitHubApiRateLimitError", retryAt: RESET });
    yield* TestClock.setTime(RESET - 1_000);
    expect(yield* read).toMatchObject({ _tag: "SourceControlRateLimitPausedError" });
    expect(requests).toBe(1);
    yield* TestClock.setTime(RESET);
    yield* read;
    expect(requests).toBe(2);
  }).pipe(Effect.provide(layer));
});
