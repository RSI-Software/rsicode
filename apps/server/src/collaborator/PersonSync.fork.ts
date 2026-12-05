// Fork-only (colleague-collab): my machines share one person id, and each colleague of one reaches
// all. Two machines join only over full-access peer links both ways, Labs on at both ends, each
// marked "this is my machine" on the other. Each pulls from the other, only adding, and asks it to
// pull back once unless this is a pull back, so a change arrives within seconds.
import {
  type ColleagueErrorFork,
  ColleagueGrantFork,
  type ColleagueMarkMineInputFork,
  ColleagueStorageErrorFork,
  EnvironmentId,
  PERSON_SYNC_ROUTE_FORK,
  PERSON_VOUCH_ROUTE_FORK,
  PersonSyncAnswerFork,
  type PersonSyncInputFork,
  type PersonVouchInputFork,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as Colleagues from "./Colleagues.fork.ts";

/** `PeerLinks` has no change stream, so new links show up on this slow re-list. */
const RELIST_INTERVAL = Duration.minutes(10);
const REMOTE_TIMEOUT = Duration.seconds(10);

export class PersonSyncRefusedErrorFork extends Schema.TaggedError<PersonSyncRefusedErrorFork>()(
  "PersonSyncRefusedErrorFork",
  { environmentId: EnvironmentId },
) {
  override get message(): string {
    return "Only a machine marked as mine, linked full-access both ways, syncs here.";
  }
}

const encodeGrant = Schema.encodeSync(ColleagueGrantFork);

export class PersonSyncFork extends Context.Service<
  PersonSyncFork,
  {
    /** Marks a linked environment as mine, or takes it back; marking syncs at once. */
    readonly markMine: (
      input: ColleagueMarkMineInputFork,
    ) => Effect.Effect<void, ColleagueStorageErrorFork>;
    /** The linked environments marked as mine here. */
    readonly myMachines: Effect.Effect<ReadonlyArray<EnvironmentId>, ColleagueStorageErrorFork>;
    /** Asks for a sync with each of my proven machines and waits for the pass that runs it. */
    readonly syncNow: Effect.Effect<void>;
    /** For one of my machines: this one's person and colleague machines. */
    readonly answer: (
      caller: EnvironmentAuth.McpClientSession,
      input: typeof PersonSyncInputFork.Type,
    ) => Effect.Effect<
      typeof PersonSyncAnswerFork.Type,
      PersonSyncRefusedErrorFork | ColleagueErrorFork
    >;
    /** For one of my machines: carries its grant to a colleague machine saved here. */
    readonly carry: (
      caller: EnvironmentAuth.McpClientSession,
      input: typeof PersonVouchInputFork.Type,
    ) => Effect.Effect<ColleagueGrantFork, PersonSyncRefusedErrorFork | ColleagueErrorFork>;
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

  const marked = Effect.fn("PersonSyncFork.marked")(function* (environmentId: string) {
    const rows =
      yield* sql`SELECT 1 FROM fork_my_machines WHERE environment_id = ${environmentId}`.pipe(
        Effect.mapError((cause) => new ColleagueStorageErrorFork({ environmentId, cause })),
      );
    return rows.length > 0;
  });

  /** Labs on here, my mark on that machine, and my own full-access link to it, if all hold. */
  const provenHere = Effect.fn("PersonSyncFork.provenHere")(function* (
    environmentId: EnvironmentId,
  ) {
    if (!(yield* peerLinks.enabled) || !(yield* marked(environmentId))) return Option.none();
    const link = yield* peerLinks
      .get(environmentId)
      .pipe(Effect.mapError((cause) => new ColleagueStorageErrorFork({ environmentId, cause })));
    return Option.filter(link, (proven) => proven.access === "full-access");
  });

  // A full-access link already runs as this user, so trusting the id its body names adds no power;
  // the link back and the mark on that id are what make it mine.
  const refuseUnlessMine = Effect.fn("PersonSyncFork.refuseUnlessMine")(function* (
    caller: EnvironmentAuth.McpClientSession,
    environmentId: EnvironmentId,
  ) {
    const link =
      caller.peerLink && caller.access === "full-access"
        ? yield* provenHere(environmentId)
        : Option.none();
    if (Option.isNone(link)) return yield* new PersonSyncRefusedErrorFork({ environmentId });
    return link.value;
  });

  const carry: PersonSyncFork["Service"]["carry"] = Effect.fn("PersonSyncFork.carry")(
    function* (caller, input) {
      yield* refuseUnlessMine(caller, input.environmentId);
      return yield* colleagues.vouch(input.colleague, input.grant);
    },
  );

  const post = Effect.fn("PersonSyncFork.post")(function* <A>(
    url: string,
    token: string,
    body: object,
    schema: Schema.Codec<A, unknown>,
  ) {
    return yield* httpClient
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
  });

  const syncWith = Effect.fn("PersonSyncFork.syncWith")(
    function* (environmentId: EnvironmentId, pullBack: boolean) {
      if (Option.isNone(yield* provenHere(environmentId))) return;
      const self = yield* selfId;
      const { url, token } = yield* peerLinks.resolve(environmentId);
      const theirs = yield* post(
        `${url}${PERSON_SYNC_ROUTE_FORK}`,
        token,
        { environmentId: self, pullBack },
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
              Effect.catch((error) =>
                Effect.logWarning("Could not join a colleague machine of mine").pipe(
                  Effect.annotateLogs({ environmentId: seen.environmentId, error: error._tag }),
                ),
              ),
            ),
        { discard: true },
      );
    },
    (effect, environmentId) =>
      effect.pipe(
        Effect.catch((error) =>
          Effect.logWarning("Person sync with a machine of mine failed").pipe(
            Effect.annotateLogs({ environmentId, error: error._tag }),
          ),
        ),
      ),
  );

  // A refresh pulls from every machine of mine and asks each to pull back; a pull back pulls only
  // from those that asked, and asks for none, so two machines never ping-pong.
  const syncSome = Effect.fn("PersonSyncFork.syncNow")(
    function* (refresh: boolean, pullBacks: ReadonlySet<EnvironmentId>) {
      if (!(yield* peerLinks.enabled)) return;
      const ids = refresh
        ? (yield* peerLinks.names).map(({ environmentId }) => environmentId)
        : pullBacks;
      yield* Effect.forEach(ids, (id) => syncWith(id, refresh), { discard: true });
    },
    Effect.catch((error) =>
      Effect.logWarning("Could not list machines to sync").pipe(
        Effect.annotateLogs({ error: error._tag }),
      ),
    ),
  );

  // One worker runs every sync. What is asked while one runs merges into the next: one refresh
  // flag, one set of machines asking for a pull back, its waiters, one wake.
  const idle = {
    refresh: false,
    pullBacks: new Set<EnvironmentId>(),
    waiters: [] as ReadonlyArray<Deferred.Deferred<void>>,
  };
  const wanted = yield* Ref.make(idle);
  const wake = yield* Queue.dropping<void>(1);
  const ask = (refresh: boolean, pullBack?: EnvironmentId, waiter?: Deferred.Deferred<void>) =>
    Ref.update(wanted, (was) => ({
      refresh: was.refresh || refresh,
      pullBacks: pullBack === undefined ? was.pullBacks : new Set(was.pullBacks).add(pullBack),
      waiters: waiter === undefined ? was.waiters : [...was.waiters, waiter],
    })).pipe(Effect.andThen(Queue.offer(wake, undefined)));
  // Waiters get the exit of the pass that took them, or of the worker if it stops first.
  const settle = (waiters: ReadonlyArray<Deferred.Deferred<void>>, exit: Exit.Exit<void>) =>
    Effect.forEach(waiters, (waiter) => Deferred.done(waiter, exit), { discard: true });
  yield* Queue.take(wake).pipe(
    Effect.andThen(
      Effect.uninterruptibleMask((restore) =>
        Ref.getAndSet(wanted, idle).pipe(
          Effect.flatMap(({ refresh, pullBacks, waiters }) =>
            restore(syncSome(refresh, pullBacks)).pipe(
              Effect.onExit((exit) => settle(waiters, exit)),
            ),
          ),
        ),
      ),
    ),
    Effect.forever,
    Effect.onExit((exit) =>
      Ref.get(wanted).pipe(Effect.flatMap(({ waiters }) => settle(waiters, exit))),
    ),
    Effect.forkScoped,
  );
  const syncNow = Deferred.make<void>().pipe(
    Effect.tap((waiter) => ask(true, undefined, waiter)),
    Effect.flatMap(Deferred.await),
  );

  const answer: PersonSyncFork["Service"]["answer"] = Effect.fn("PersonSyncFork.answer")(
    function* (caller, input) {
      const link = yield* refuseUnlessMine(caller, input.environmentId);
      // An address that answers as the caller now, so a colleague probes one that works.
      const url = yield* peerLinks.resolve(input.environmentId).pipe(
        Effect.map((resolved) => resolved.url),
        Effect.orElseSucceed(() => link.urls[0] ?? null),
      );
      if (input.pullBack) yield* ask(false, input.environmentId);
      return {
        environmentId: yield* selfId,
        person: yield* colleagues.person,
        machines: yield* colleagues.machines,
        url,
      };
    },
  );

  const markMine: PersonSyncFork["Service"]["markMine"] = Effect.fn("PersonSyncFork.markMine")(
    function* ({ environmentId, mine }) {
      yield* (
        mine
          ? sql`INSERT OR IGNORE INTO fork_my_machines (environment_id) VALUES (${environmentId})`
          : sql`DELETE FROM fork_my_machines WHERE environment_id = ${environmentId}`
      ).pipe(Effect.mapError((cause) => new ColleagueStorageErrorFork({ environmentId, cause })));
      if (mine) yield* ask(true);
    },
  );

  const myMachines = sql<{ readonly environment_id: string }>`
    SELECT environment_id FROM fork_my_machines ORDER BY environment_id
  `.pipe(
    Effect.map((rows) => rows.map((row) => EnvironmentId.make(row.environment_id))),
    Effect.mapError((cause) => new ColleagueStorageErrorFork({ cause })),
    Effect.withSpan("PersonSyncFork.myMachines"),
  );

  // On start, on each slow re-list, whenever a colleague machine is saved or moves here, and when
  // one speaks here: a save here syncs before their side keeps this machine and takes a vouch.
  yield* Stream.merge(
    Stream.merge(Stream.tick(RELIST_INTERVAL), colleagues.heard),
    colleagues.changes.pipe(
      Stream.map((list) => list.map((c) => `${c.environmentId}:${c.subject}`).join()),
      Stream.changes,
    ),
  ).pipe(
    Stream.runForEach(() => ask(true)),
    Effect.forkScoped({ startImmediately: true }),
  );

  return PersonSyncFork.of({ markMine, myMachines, syncNow, answer, carry });
});

export const layer = Layer.effect(PersonSyncFork, make);

/** For the server: layers memoize by reference, so both services are the server's own. */
export const layerFork = layer.pipe(Layer.provide(Layer.merge(Colleagues.layer, PeerLinks.layer)));
