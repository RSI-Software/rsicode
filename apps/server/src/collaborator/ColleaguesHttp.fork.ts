// Fork-only (colleague-collab): the routes a saved colleague's server calls with its grant here.
// The caller's subject is the colleague; nothing in the body names anyone.
import {
  AuthOrchestrationReadScope,
  COLLEAGUE_ADD_MACHINE_ROUTE_FORK,
  COLLEAGUE_FORGET_ROUTE_FORK,
  COLLEAGUE_NAME_ROUTE_FORK,
  COLLEAGUE_PAIR_CLIENT_ROUTE_FORK,
  COLLEAGUE_PROBE_ROUTE_FORK,
  COLLEAGUE_THREAD_ROUTE_FORK,
  ColleagueAddMachineInputFork,
  ColleagueGrantFork,
  ColleagueNotInvitedErrorFork,
  COLLEAGUE_THREADS_ROUTE_FORK,
  type ColleagueErrorFork,
  ColleagueNameFork,
  ColleagueThreadInputFork,
  ColleagueThreadsInputFork,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ColleagueThreadReads from "./ColleagueThreadReads.fork.ts";
import * as Colleagues from "./Colleagues.fork.ts";
import * as PersonSync from "./PersonSync.fork.ts";
import { isCollaboratorSubject } from "./collaboratorSubject.fork.ts";

const encodeGrant = Schema.encodeSync(ColleagueGrantFork);

const json = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: { "cache-control": "no-store" } });

/**
 * The calling colleague machine's session. Only a refused credential answers 401, which drops that
 * machine on the caller's side; a fault here answers 500 and keeps it. Untraced: EnvironmentAuth
 * owns the authentication span.
 */
const authenticate = Effect.fnUntraced(function* (request: HttpServerRequest.HttpServerRequest) {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  return yield* auth.authenticateHttpRequest(request).pipe(
    Effect.mapError((error) =>
      EnvironmentAuth.isServerAuthCredentialError(error)
        ? json({ error: "Authentication required." }, 401)
        : json({ error: "Authentication failed." }, 500),
    ),
    Effect.result,
  );
});

const route = <A>(
  path: `/${string}`,
  answer: (
    colleagues: Colleagues.ColleaguesFork["Service"],
    session: EnvironmentAuth.AuthenticatedSession,
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<A, ColleagueErrorFork>,
) =>
  HttpRouter.add(
    "POST",
    path,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const colleagues = yield* Colleagues.ColleaguesFork;
      const session = yield* authenticate(request);
      if (Result.isFailure(session)) return session.failure;
      const refused = (error: ColleagueErrorFork) =>
        Effect.succeed(json({ error: error.message }, 403));
      const failed = (error: ColleagueErrorFork) =>
        Effect.succeed(json({ error: error.message }, 500));
      return yield* answer(colleagues, session.success, request).pipe(
        Effect.map((body) => json(body ?? {})),
        Effect.catchTags({
          ColleagueMissingErrorFork: refused,
          ColleagueSelfErrorFork: refused,
          ColleagueOwnGrantErrorFork: refused,
          ColleagueNotCollaboratorErrorFork: refused,
          ColleagueNotInvitedErrorFork: refused,
          ColleagueNoScopeErrorFork: refused,
          ColleagueSavedAsAnotherErrorFork: refused,
          ColleagueNotHttpErrorFork: refused,
          ColleaguePublicHttpErrorFork: refused,
          ColleagueStorageErrorFork: failed,
          ColleagueSilentErrorFork: failed,
          ColleagueRevokedErrorFork: failed,
          ColleagueRemoteErrorFork: failed,
          ColleagueUnknownShapeErrorFork: failed,
        }),
      );
    }),
  );

/** A read for the calling colleague's subject; `canRead` inside decides every thread. */
const readRoute = <I, A>(
  path: `/${string}`,
  input: Schema.Codec<I, unknown>,
  answer: (
    reads: ColleagueThreadReads.ColleagueThreadReadsFork["Service"],
    subject: string,
    input: I,
  ) => Effect.Effect<
    A,
    | ColleagueThreadReads.ColleagueThreadUnreadableErrorFork
    | ColleagueThreadReads.ColleagueThreadReadErrorFork
  >,
) =>
  HttpRouter.add(
    "POST",
    path,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const reads = yield* ColleagueThreadReads.ColleagueThreadReadsFork;
      const session = yield* authenticate(request);
      if (Result.isFailure(session)) return session.failure;
      if (!session.success.scopes.includes(AuthOrchestrationReadScope)) {
        return json({ error: "This grant cannot read threads." }, 403);
      }
      const body = yield* request.json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(input)),
        Effect.option,
      );
      if (body._tag === "None") return json({ error: "Unknown request shape." }, 400);
      return yield* answer(reads, session.success.subject, body.value).pipe(
        Effect.map((result) => json(result)),
        Effect.catchTags({
          ColleagueThreadUnreadableErrorFork: (error) =>
            Effect.succeed(json({ error: error.message }, 404)),
          ColleagueThreadReadErrorFork: (error) =>
            Effect.succeed(json({ error: error.message }, 500)),
        }),
      );
    }),
  );

export const routeLayerFork = Layer.mergeAll(
  PersonSync.routeLayerFork,
  route(COLLEAGUE_PAIR_CLIENT_ROUTE_FORK, (colleagues, session) =>
    colleagues.issueClientPairing(session),
  ),
  route(COLLEAGUE_PROBE_ROUTE_FORK, (colleagues, session) =>
    isCollaboratorSubject(session.subject)
      ? colleagues.probe(session)
      : Effect.fail(new ColleagueNotInvitedErrorFork()),
  ),
  route(COLLEAGUE_ADD_MACHINE_ROUTE_FORK, (colleagues, session, request) =>
    request.json.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(ColleagueAddMachineInputFork)),
      Effect.mapError(() => new ColleagueNotInvitedErrorFork()),
      Effect.flatMap((input) => colleagues.addMachine(session, input)),
      Effect.map(encodeGrant),
    ),
  ),
  route(COLLEAGUE_FORGET_ROUTE_FORK, (colleagues, session) => colleagues.forget(session)),
  // A name that does not decode is no name: the caller still hears this side's.
  route(COLLEAGUE_NAME_ROUTE_FORK, (colleagues, session, request) =>
    request.json.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(ColleagueNameFork)),
      Effect.orElseSucceed((): ColleagueNameFork => ({})),
      Effect.flatMap((input) => colleagues.exchangeName(session, input)),
    ),
  ),
  readRoute(COLLEAGUE_THREADS_ROUTE_FORK, ColleagueThreadsInputFork, (reads, subject, input) =>
    reads.list(subject, input),
  ),
  readRoute(COLLEAGUE_THREAD_ROUTE_FORK, ColleagueThreadInputFork, (reads, subject, input) =>
    reads.read(subject, input),
  ),
);
