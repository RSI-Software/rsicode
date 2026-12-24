import { ServerNpmReleaseError, ServerNpmReleaseInput } from "@t3tools/contracts/server";
import { FORK_RELEASE_REPOSITORY } from "@t3tools/shared/forkVersion";
import * as Cache from "effect/Cache";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as NpmRelease from "./npmRelease.ts";

const decodeRelease = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ body: Schema.optionalKey(Schema.NullOr(Schema.String)) })),
);
const decodeInput = Schema.decodeUnknownEffect(ServerNpmReleaseInput);
// rsi-release.yml writes this line into every release body.
const UPSTREAM_BASE_LINE = /^Upstream base: `v([^`]+)`$/m;

/**
 * RSI Code installs from the fork's GitHub releases, never upstream's npm `t3`, so the track switch
 * reads those. Fork schema sits outside the migration ids, so a release's migration is its
 * upstream base's. The wire shape stays upstream's; RSI clients set `forkRelease`.
 */
export const make = Effect.fn("NpmRelease.makeFork")(function* () {
  const upstream = yield* NpmRelease.NpmRelease;
  const http = yield* HttpClient.HttpClient;
  const unreachable = new ServerNpmReleaseError({
    reason: "Could not read RSI Code releases from GitHub.",
  });
  const cache = yield* Cache.make({
    capacity: 2,
    timeToLive: Duration.minutes(1),
    lookup: Effect.fn("NpmRelease.lookupFork")(function* (track: "latest" | "nightly") {
      // Lazy: `cli/update.ts` reaches back into the server graph.
      const { resolveNewestVersion } = yield* Effect.promise(() => import("../cli/update.ts"));
      const version = yield* resolveNewestVersion(track === "latest" ? "stable" : "nightly").pipe(
        Effect.mapError(() => unreachable),
      );
      const body = yield* http
        .get(`https://api.github.com/repos/${FORK_RELEASE_REPOSITORY}/releases/tags/v${version}`)
        .pipe(
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap((ok) => ok.text),
          Effect.flatMap(decodeRelease),
          Effect.timeout(Duration.seconds(15)),
          Effect.mapError(() => unreachable),
        );
      const base = UPSTREAM_BASE_LINE.exec(body.body ?? "")?.[1];
      const baseRelease = base === undefined ? null : yield* upstream.get({ spec: base });
      // A missing migration would read as a release that predates database checks.
      if (baseRelease?.databaseMigration === undefined) {
        return yield* new ServerNpmReleaseError({
          reason: `Could not find the database version of RSI Code ${version}.`,
        });
      }
      return { version, databaseMigration: baseRelease.databaseMigration };
    }),
  });
  return NpmRelease.NpmRelease.of({
    get: Effect.fn("NpmRelease.getFork")(function* (input) {
      const { spec, forkRelease } = yield* decodeInput(input).pipe(
        Effect.tapError((error) =>
          Effect.logDebug("Invalid npm release request", { tag: error._tag }),
        ),
        Effect.mapError(
          () => new ServerNpmReleaseError({ reason: "Invalid release version or track." }),
        ),
      );
      // Stock clients reinstall upstream's build, so only RSI clients get RSI releases.
      if (forkRelease !== true || (spec !== "latest" && spec !== "nightly")) {
        return yield* upstream.get({ spec });
      }
      return yield* Cache.get(cache, spec);
    }),
  });
});

// Upstream's npm lookup, from the caller's context, stays the source of each base's migration.
export const live = make().pipe(Effect.provide(FetchHttpClient.layer));
