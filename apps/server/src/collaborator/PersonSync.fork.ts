// Fork-only (colleague-collab): my machines share one person id, and each colleague of one reaches
// all. Two machines join only over full-access peer links both ways, Labs on at both ends, each
// marked "this is my machine" on the other. Each side pulls from the other; a sync only adds.
import {
  ColleagueGrantFork,
  type ColleagueMarkMineInputFork,
  ColleagueStorageErrorFork,
  EnvironmentId,
  PERSON_SYNC_ROUTE_FORK,
  PERSON_VOUCH_ROUTE_FORK,
  PersonSyncAnswerFork,
  PersonSyncInputFork,
  PersonVouchInputFork,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as Colleagues from "./Colleagues.fork.ts";

/** `PeerLinks` has no change stream, so new links show up on this slow re-list. */
const RELIST_INTERVAL = Duration.minutes(10);
const REMOTE_TIMEOUT = Duration.seconds(10);

export class PersonSyncRefusedErrorFork extends Schema.TaggedError<PersonSyncRefusedErrorFork>()(
  "PersonSyncRefusedErrorFork",
  { reason: Schema.String },
) {}

const encodeGrant = Schema.encodeSync(ColleagueGrantFork);
const encodeAnswer = Schema.encodeSync(PersonSyncAnswerFork);

export class PersonSyncFork extends Context.Service<
  PersonSyncFork,
  {
    /** Marks a linked environment as mine, or takes it back; marking syncs at once. */
    readonly markMine: (
      input: ColleagueMarkMineInputFork,
    ) => Effect.Effect<void, ColleagueStorageErrorFork>;
    /** The linked environments marked as mine here. */
    readonly myMachines: Effect.Effect<ReadonlyArray<EnvironmentId>>;
    /** Pulls from each of my proven machines, one at a time. */
    readonly syncNow: Effect.Effect<void>;
    /** For one of my machines: this one's person and colleague machines. */
    readonly answer: (
      caller: EnvironmentAuth.McpClientSession,
      input: typeof PersonSyncInputFork.Type,
    ) => Effect.Effect<typeof PersonSyncAnswerFork.Type, PersonSyncRefusedErrorFork>;
    /** For one of my machines: carries its grant to a colleague machine saved here. */
    readonly carry: (
      caller: EnvironmentAuth.McpClientSession,
      input: typeof PersonVouchInputFork.Type,
    ) => Effect.Effect<ColleagueGrantFork, PersonSyncRefusedErrorFork>;
  }
>()("t3/collaborator/PersonSync.fork/PersonSyncFork") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const peerLinks = yield* PeerLinks.PeerLinks;
  const colleagues = yield* Colleagues.ColleaguesFork;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  // Only the origin resolved may receive the link's token: a redirect could forward it anywhere.
  const httpClient = HttpClient.transform(yield* HttpClient.HttpClient, (response) =>
    Effect.provideService(response, FetchHttpClient.RequestInit, { redirect: "manual" }),
  );
  const selfId = environment.getDescriptor.pipe(Effect.map((self) => self.environmentId));
  const serviceScope = yield* Effect.scope;

  const marked = (environmentId: string) =>
    sql`SELECT 1 FROM fork_my_machines WHERE environment_id = ${environmentId}`.pipe(
      Effect.map((rows) => rows.length > 0),
      Effect.orElseSucceed(() => false),
    );

  /** Labs on here, my mark on that machine, and my own full-access link to it. */
  const provenHere = Effect.fn("PersonSyncFork.provenHere")(function* (
    environmentId: EnvironmentId,
  ) {
    if (!(yield* peerLinks.enabled)) return false;
    if (!(yield* marked(environmentId))) return false;
    const link = yield* peerLinks.get(environmentId).pipe(Effect.orElseSucceed(Option.none));
    return Option.isSome(link) && link.value.access === "full-access";
  });

  // A full-access link already runs as this user, so trusting the id its body names adds no power;
  // the link back and the mark on that id are what make it mine.
  const refuseUnlessMine = Effect.fn("PersonSyncFork.refuseUnlessMine")(function* (
    caller: EnvironmentAuth.McpClientSession,
    environmentId: EnvironmentId,
  ) {
    if (
      !caller.peerLink ||
      caller.access !== "full-access" ||
      !(yield* provenHere(environmentId))
    ) {
      return yield* new PersonSyncRefusedErrorFork({
        reason: "Only a machine marked as mine, linked full-access both ways, syncs here.",
      });
    }
  });

  const answer: PersonSyncFork["Service"]["answer"] = Effect.fn("PersonSyncFork.answer")(
    function* (caller, input) {
      yield* refuseUnlessMine(caller, input.environmentId);
      const link = yield* peerLinks
        .get(input.environmentId)
        .pipe(Effect.orElseSucceed(Option.none));
      return {
        environmentId: yield* selfId,
        person: yield* colleagues.person,
        machines: yield* colleagues.machines,
        url: Option.isSome(link) ? (link.value.urls[0] ?? null) : null,
      };
    },
  );

  const carry: PersonSyncFork["Service"]["carry"] = Effect.fn("PersonSyncFork.carry")(
    function* (caller, input) {
      yield* refuseUnlessMine(caller, input.environmentId);
      return yield* colleagues
        .vouch(input.colleague, input.grant)
        .pipe(
          Effect.mapError((error) => new PersonSyncRefusedErrorFork({ reason: error.message })),
        );
    },
  );

  const post = <A>(url: string, token: string, body: object, schema: Schema.Codec<A, unknown>) =>
    httpClient
      .execute(
        HttpClientRequest.post(url).pipe(
          HttpClientRequest.bearerToken(token),
          HttpClientRequest.bodyJsonUnsafe(body),
        ),
      )
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
        Effect.timeout(REMOTE_TIMEOUT),
      );

  const syncWith = Effect.fn("PersonSyncFork.syncWith")(function* (environmentId: EnvironmentId) {
    if (!(yield* provenHere(environmentId))) return;
    const self = yield* selfId;
    const { url, token } = yield* peerLinks.resolve(environmentId);
    const theirs = yield* post(
      `${url}${PERSON_SYNC_ROUTE_FORK}`,
      token,
      { environmentId: self },
      PersonSyncAnswerFork,
    );
    if (theirs.environmentId !== environmentId) return;
    yield* colleagues.adoptPerson(theirs.person);
    // Each colleague machine it holds and this one lacks, or holds under a larger subject.
    yield* Effect.forEach(
      theirs.machines,
      (seen) =>
        colleagues
          .join(
            seen,
            theirs.machines,
            (grant) =>
              post(
                `${url}${PERSON_VOUCH_ROUTE_FORK}`,
                token,
                { environmentId: self, colleague: seen.environmentId, grant: encodeGrant(grant) },
                ColleagueGrantFork,
              ),
            theirs.url ?? undefined,
          )
          .pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Could not join a colleague machine of mine", cause).pipe(
                Effect.annotateLogs({ environmentId: seen.environmentId }),
              ),
            ),
          ),
      { discard: true },
    );
  });

  const one = (yield* Semaphore.make(1)).withPermits(1);
  const syncNow = one(
    Effect.gen(function* () {
      if (!(yield* peerLinks.enabled)) return;
      const names = yield* peerLinks.names.pipe(Effect.orElseSucceed(() => []));
      yield* Effect.forEach(
        names,
        ({ environmentId }) =>
          syncWith(environmentId).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Person sync with a machine of mine failed", cause).pipe(
                Effect.annotateLogs({ environmentId }),
              ),
            ),
          ),
        { discard: true },
      );
    }),
  ).pipe(Effect.withSpan("PersonSyncFork.syncNow"));

  const markMine: PersonSyncFork["Service"]["markMine"] = Effect.fn("PersonSyncFork.markMine")(
    function* ({ environmentId, mine }) {
      const markedAt = DateTime.formatIso(yield* DateTime.now);
      yield* (
        mine
          ? sql`INSERT OR IGNORE INTO fork_my_machines (environment_id, marked_at)
              VALUES (${environmentId}, ${markedAt})`
          : sql`DELETE FROM fork_my_machines WHERE environment_id = ${environmentId}`
      ).pipe(Effect.mapError((cause) => new ColleagueStorageErrorFork({ cause })));
      if (mine) yield* Effect.forkIn(syncNow, serviceScope);
    },
  );

  const myMachines = sql<{ readonly environment_id: string }>`
    SELECT environment_id FROM fork_my_machines ORDER BY environment_id
  `.pipe(
    Effect.map((rows) => rows.map((row) => EnvironmentId.make(row.environment_id))),
    Effect.orElseSucceed(() => []),
  );

  // On start, on each slow re-list, and whenever a colleague machine is saved or moves here.
  yield* Stream.merge(
    Stream.tick(RELIST_INTERVAL),
    colleagues.changes.pipe(
      Stream.map((list) => list.map((c) => `${c.environmentId}:${c.subject}`).join()),
      Stream.changes,
    ),
  ).pipe(
    Stream.runForEach(() => syncNow),
    Effect.forkScoped({ startImmediately: true }),
  );

  return PersonSyncFork.of({ markMine, myMachines, syncNow, answer, carry });
});

export const layer = Layer.effect(PersonSyncFork, make);

/** For the server: layers memoize by reference, so both services are the server's own. */
export const layerFork = layer.pipe(Layer.provide(Layer.merge(Colleagues.layer, PeerLinks.layer)));

const json = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: { "cache-control": "no-store" } });

const route = <I, A>(
  path: `/${string}`,
  input: Schema.Codec<I, unknown>,
  answer: (
    sync: PersonSyncFork["Service"],
    caller: EnvironmentAuth.McpClientSession,
    input: I,
  ) => Effect.Effect<A, PersonSyncRefusedErrorFork>,
) =>
  HttpRouter.add(
    "POST",
    path,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      // A browser never holds a link's token, as on upstream's link routes.
      if (request.headers.origin !== undefined) return json({ error: "No browser requests." }, 403);
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const sync = yield* PersonSyncFork;
      const caller = yield* auth.authenticateMcpClient(request).pipe(Effect.option);
      if (caller._tag === "None")
        return json({ error: "Only a linked environment's session." }, 401);
      const body = yield* request.json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(input)),
        Effect.option,
      );
      if (body._tag === "None") return json({ error: "Unknown request shape." }, 400);
      return yield* answer(sync, caller.value, body.value).pipe(
        Effect.map((result) => json(result)),
        Effect.catchTags({
          PersonSyncRefusedErrorFork: (error) => Effect.succeed(json({ error: error.reason }, 403)),
        }),
      );
    }),
  );

export const routeLayerFork = Layer.mergeAll(
  route(PERSON_SYNC_ROUTE_FORK, PersonSyncInputFork, (sync, caller, input) =>
    sync.answer(caller, input).pipe(Effect.map(encodeAnswer)),
  ),
  route(PERSON_VOUCH_ROUTE_FORK, PersonVouchInputFork, (sync, caller, input) =>
    sync.carry(caller, input).pipe(Effect.map(encodeGrant)),
  ),
);
