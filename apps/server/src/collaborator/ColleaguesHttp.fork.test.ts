import { assert, it } from "@effect/vitest";
import {
  COLLEAGUE_FORGET_ROUTE_FORK,
  COLLEAGUE_REFUSED_HEADER_FORK,
  COLLEAGUE_THREADS_ROUTE_FORK,
  PERSON_SYNC_ROUTE_FORK,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ColleagueThreadReads from "./ColleagueThreadReads.fork.ts";
import * as Colleagues from "./Colleagues.fork.ts";
import { routeLayerFork } from "./ColleaguesHttp.fork.ts";
import * as PersonSync from "./PersonSync.fork.ts";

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
                authenticateMcpClient: () => Effect.fail(failure),
              }),
              Layer.mock(Colleagues.ColleaguesFork)({}),
              Layer.mock(ColleagueThreadReads.ColleagueThreadReadsFork)({}),
              Layer.mock(PersonSync.PersonSyncFork)({}),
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
        [COLLEAGUE_FORGET_ROUTE_FORK, COLLEAGUE_THREADS_ROUTE_FORK, PERSON_SYNC_ROUTE_FORK],
        (path) =>
          Effect.promise(() =>
            web.handler(new Request(`http://host${path}`, { method: "POST", body: "{}" })),
          ).pipe(
            Effect.map(
              (response) =>
                `${response.status} ${response.headers.get(COLLEAGUE_REFUSED_HEADER_FORK)}`,
            ),
          ),
      ),
    ),
  );

// A 401 with the header tells the calling server its grant is refused here, not by a proxy; a fault
// here must not say so.
it.effect("a colleague or person route answers 401 only for a refused credential", () =>
  Effect.scoped(
    Effect.gen(function* () {
      assert.deepStrictEqual(
        yield* statusWhenAuth(new EnvironmentAuth.ServerAuthInvalidCredentialError({})),
        ["401 grant", "401 grant", "401 grant"],
      );
      assert.deepStrictEqual(
        yield* statusWhenAuth(
          new EnvironmentAuth.ServerAuthSessionCredentialValidationError({ cause: "db busy" }),
        ),
        ["500 null", "500 null", "500 null"],
      );
    }),
  ),
);
