// Fork-only (colleague-collab): the routes a saved colleague's server calls with its grant here.
// The caller's subject is the colleague; nothing in the body names anyone.
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import {
  COLLEAGUE_ADD_MACHINE_ROUTE_FORK,
  COLLEAGUE_FORGET_ROUTE_FORK,
  COLLEAGUE_NAME_ROUTE_FORK,
  COLLEAGUE_PAIR_CLIENT_ROUTE_FORK,
  COLLEAGUE_PROBE_ROUTE_FORK,
  COLLEAGUE_REFUSED_HEADER_FORK,
  ColleagueAddMachineInputFork,
  ColleagueGrantFork,
  ColleagueNotInvitedErrorFork,
  ColleagueProbeInputFork,
  type ColleagueErrorFork,
  ColleagueNameFork,
} from "@t3tools/contracts/collaborator.fork";
import {
  COLLEAGUE_THREAD_ROUTE_FORK,
  COLLEAGUE_THREADS_ROUTE_FORK,
  ColleagueThreadInputFork,
  ColleagueThreadsInputFork,
} from "@t3tools/contracts/colleagueThreads.fork";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ColleagueThreadReads from "./ColleagueThreadReads.fork.ts";
import * as Colleagues from "./Colleagues.fork.ts";

const encodeGrant = Schema.encodeSync(ColleagueGrantFork);

const json = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: { "cache-control": "no-store" } });

/**
 * The calling colleague machine's session. Only a refused credential answers 401; a fault here
 * answers 500. Untraced: EnvironmentAuth owns the authentication span.
 */
const authFailure = (refused: string) => (error: unknown) =>
  EnvironmentAuth.isServerAuthCredentialError(error)
    ? json({ error: refused }, 401)
    : json({ error: "Authentication failed." }, 500);
const authenticate = Effect.fnUntraced(function* (request: HttpServerRequest.HttpServerRequest) {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  return yield* auth
    .authenticateHttpRequest(request)
    .pipe(Effect.mapError(authFailure("Authentication required.")), Effect.result);
});

type RouteErrorFork = ColleagueErrorFork | Colleagues.ColleagueProbeFailedErrorFork;

/** Refusals answer 403; a fault here or at a colleague's server answers 500. */
const failureStatus: Record<RouteErrorFork["_tag"], 403 | 500> = {
  // A vouched machine that does not answer its probe is refused, as one that answers wrongly.
  ColleagueProbeFailedErrorFork: 403,
  ColleagueMissingErrorFork: 403,
  ColleagueSelfErrorFork: 403,
  ColleagueOwnGrantErrorFork: 403,
  ColleagueNotCollaboratorErrorFork: 403,
  ColleagueNotInvitedErrorFork: 403,
  ColleagueRemovedErrorFork: 403,
  ColleagueNoScopeErrorFork: 403,
  ColleagueSavedAsAnotherErrorFork: 403,
  ColleagueNotHttpErrorFork: 403,
  ColleaguePublicHttpErrorFork: 403,
  ColleagueMessageSendingErrorFork: 403,
  ColleagueStorageErrorFork: 500,
  ColleagueSilentErrorFork: 500,
  ColleagueRevokedErrorFork: 500,
  ColleagueRemoteErrorFork: 500,
  ColleagueOutdatedErrorFork: 500,
  ColleagueUnknownShapeErrorFork: 500,
};
const colleagueFailure = (error: RouteErrorFork) =>
  Effect.succeed(json({ error: error.message }, failureStatus[error._tag]));

const route = <A>(
  path: `/${string}`,
  answer: (
    colleagues: Colleagues.ColleaguesFork["Service"],
    session: EnvironmentAuth.AuthenticatedSession,
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<A, RouteErrorFork>,
  refused?: (
    colleagues: Colleagues.ColleaguesFork["Service"],
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<Record<string, string>>,
) =>
  HttpRouter.add(
    "POST",
    path,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const colleagues = yield* Colleagues.ColleaguesFork;
      const session = yield* authenticate(request);
      if (Result.isFailure(session)) {
        const { failure } = session;
        return failure.status !== 401 || refused === undefined
          ? failure
          : HttpServerResponse.setHeaders(failure, yield* refused(colleagues, request));
      }
      return yield* answer(colleagues, session.success, request).pipe(
        Effect.map((body) => json(body ?? {})),
        Effect.catch(colleagueFailure),
      );
    }),
  );

/** A read for the calling colleague's subject; the one read check inside decides every thread. */
const readRoute = <I, A>(
  path: `/${string}`,
  input: Schema.Codec<I, unknown>,
  answer: (
    reads: ColleagueThreadReads.ColleagueThreadReadsFork["Service"],
    session: { readonly subject: string; readonly scopes: ReadonlyArray<string> },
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
      return yield* answer(reads, session.success, body.value).pipe(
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
  route(COLLEAGUE_PAIR_CLIENT_ROUTE_FORK, (colleagues, session) =>
    colleagues.issueClientPairing(session),
  ),
  // A refused probe says whether this server's user removed the machine it names.
  route(
    COLLEAGUE_PROBE_ROUTE_FORK,
    (colleagues, session) => colleagues.probe(session),
    (colleagues, request) =>
      request.json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(ColleagueProbeInputFork)),
        Effect.flatMap(({ environmentId }) => colleagues.removedHere(environmentId)),
        Effect.orElseSucceed(() => false),
        Effect.map((removed): Record<string, string> =>
          removed ? { [COLLEAGUE_REFUSED_HEADER_FORK]: "removed" } : {},
        ),
      ),
  ),
  route(COLLEAGUE_ADD_MACHINE_ROUTE_FORK, (colleagues, session, request) =>
    request.json.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(ColleagueAddMachineInputFork)),
      Effect.tapError((error) =>
        Effect.logDebug("Invalid add-machine request", { tag: error._tag }),
      ),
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
  readRoute(COLLEAGUE_THREADS_ROUTE_FORK, ColleagueThreadsInputFork, (reads, { subject }, input) =>
    reads.list(subject, input),
  ),
  // A grant that only reads sends nothing, whatever the share allows.
  readRoute(COLLEAGUE_THREAD_ROUTE_FORK, ColleagueThreadInputFork, (reads, session, input) =>
    reads.read(session.subject, input, session.scopes.includes(AuthOrchestrationOperateScope)),
  ),
);
