import { assert, it } from "@effect/vitest";
import {
  COLLEAGUE_PROBE_ROUTE_FORK,
  COLLEAGUE_REFUSED_HEADER_FORK,
} from "@t3tools/contracts/collaborator.fork";
import { COLLEAGUE_THREADS_ROUTE_FORK } from "@t3tools/contracts/colleagueThreads.fork";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ColleagueThreadReads from "./ColleagueThreadReads.fork.ts";
import * as Colleagues from "./Colleagues.fork.ts";
import { routeLayerFork } from "./ColleaguesHttp.fork.ts";

const statusWhenAuth = (
  failure: EnvironmentAuth.ServerAuthCredentialError | EnvironmentAuth.ServerAuthInternalError,
) =>
  Effect.acquireRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(
        routeLayerFork.pipe(
          HttpRouter.provideRequest(
            Layer.mergeAll(
              Layer.mock(EnvironmentAuth.EnvironmentAuth)({
                authenticateHttpRequest: () => Effect.fail(failure),
              }),
              Layer.mock(Colleagues.ColleaguesFork)({
                removedHere: (environmentId) => Effect.succeed(environmentId === "removed-env"),
              }),
              Layer.mock(ColleagueThreadReads.ColleagueThreadReadsFork)({}),
            ),
          ),
        ),
        { disableLogger: true },
      ),
    ),
    (web) => Effect.promise(() => web.dispose()),
  ).pipe(
    Effect.flatMap((web) =>
      Effect.forEach(
        [
          [COLLEAGUE_PROBE_ROUTE_FORK, { environmentId: "removed-env" }],
          [COLLEAGUE_PROBE_ROUTE_FORK, { environmentId: "kept-env" }],
          [COLLEAGUE_THREADS_ROUTE_FORK, {}],
        ] as const,
        ([path, body]) =>
          Effect.promise(() =>
            web.handler(
              new Request(`http://host${path}`, { method: "POST", body: JSON.stringify(body) }),
            ),
          ).pipe(
            // Only a probe's refusal is read for its marker.
            Effect.map((response) =>
              path === COLLEAGUE_PROBE_ROUTE_FORK
                ? `${response.status} ${response.headers.get(COLLEAGUE_REFUSED_HEADER_FORK)}`
                : `${response.status}`,
            ),
          ),
      ),
    ),
  );

// A 401 tells the calling server its grant is refused here, and the probe's marker says this
// server's user removed it; a fault here must not say either.
it.effect("a colleague route answers 401 only for a refused credential", () =>
  Effect.scoped(
    Effect.gen(function* () {
      assert.deepStrictEqual(
        yield* statusWhenAuth(new EnvironmentAuth.ServerAuthInvalidCredentialError({})),
        ["401 removed", "401 null", "401"],
      );
      assert.deepStrictEqual(
        yield* statusWhenAuth(
          new EnvironmentAuth.ServerAuthSessionCredentialValidationError({ cause: "db busy" }),
        ),
        ["500 null", "500 null", "500"],
      );
    }),
  ),
);
