import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as NpmRelease from "./npmRelease.ts";
import * as NpmReleaseFork from "./npmRelease.fork.ts";

const github: Record<string, unknown> = {
  releases: [{ tag_name: "v0.1.16-rsi-nightly.20261209.50" }, { tag_name: "v0.1.15-rsi.3" }],
  "tags/v0.1.15-rsi.3": { body: "Upstream base: `v0.1.15`\nChannel: `stable`\n" },
  "tags/v0.1.16-rsi-nightly.20261209.50": {
    body: "Upstream base: `v0.1.16-nightly.20261209.1`\n",
  },
};

it.effect("answers RSI clients with the RSI release and stock clients with upstream's", () =>
  Effect.gen(function* () {
    const upstreamSpecs: string[] = [];
    const service = yield* NpmReleaseFork.make().pipe(
      Effect.provideService(
        NpmRelease.NpmRelease,
        NpmRelease.NpmRelease.of({
          get: ({ spec }) => {
            upstreamSpecs.push(spec);
            return spec.includes("nightly")
              ? Effect.succeed(null)
              : Effect.succeed({ version: spec, databaseMigration: 133 });
          },
        }),
      ),
      Effect.provideService(
        HttpClient.HttpClient,
        HttpClient.make((request) => {
          const key = Object.keys(github).find((path) =>
            new URL(request.url).pathname.endsWith(`/${path}`),
          );
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              key === undefined ? new Response(null, { status: 404 }) : Response.json(github[key]),
            ),
          );
        }),
      ),
    );
    expect(yield* service.get({ spec: "latest", forkRelease: true })).toEqual({
      version: "0.1.15-rsi.3",
      databaseMigration: 133,
    });
    expect(upstreamSpecs).toEqual(["0.1.15"]);
    // A missing migration must fail, not read as a release that predates database checks.
    expect((yield* Effect.flip(service.get({ spec: "nightly", forkRelease: true }))).reason).toBe(
      "Could not find the database version of RSI Code 0.1.16-rsi-nightly.20261209.50.",
    );
    expect(yield* service.get({ spec: "latest" })).toEqual({
      version: "latest",
      databaseMigration: 133,
    });
  }),
);
