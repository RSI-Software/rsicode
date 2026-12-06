// Fork-only (colleague-collab): saved colleagues. Accepting a colleague invite, which a link carries
// only when the host opts in, leaves each server holding the other's collaborator grant (a bearer
// token in the secret store), so either side shares a thread with no link. `CollaboratorSession`
// fences it to the threads shared with its subject, plus read access to every team project thread.
import {
  COLLABORATOR_SCOPES,
  COLLEAGUE_ADD_MACHINE_ROUTE_FORK,
  COLLEAGUE_FORGET_ROUTE_FORK,
  COLLEAGUE_NAME_ROUTE_FORK,
  COLLEAGUE_PAIR_CLIENT_ROUTE_FORK,
  COLLEAGUE_PROBE_ROUTE_FORK,
  COLLEAGUE_REFUSED_HEADER_FORK,
  COLLEAGUE_THREAD_ROUTE_FORK,
  COLLEAGUE_THREADS_ROUTE_FORK,
  type ColleagueThreadOfInputFork,
  type ColleagueThreadSendInputFork,
  ColleagueNameFork,
  type ColleagueMachineInputFork,
  ColleagueThreadResultFork,
  type ColleagueMachineFork,
  type ColleaguesThreadsInputFork,
  type ColleaguesThreadsResultFork,
  ColleagueThreadsResultFork,
  type AuthClientSession,
  type AuthEnvironmentScope,
  CollaboratorNameFork,
  type CollaboratorShareErrorFork,
  type CollaboratorSharesFeedFork,
  type CollaboratorThreadSharesResultFork,
  type CollaboratorThreadMissingErrorFork,
  ColleagueNotInvitedErrorFork,
  ColleagueNoScopeErrorFork,
  ColleagueNotHttpErrorFork,
  ColleagueOwnGrantErrorFork,
  ColleaguePublicHttpErrorFork,
  type ColleagueClientPairingFork,
  type ColleagueConnectInputFork,
  type ColleagueErrorFork,
  type ColleagueAddMachineInputFork,
  type ColleagueFork,
  ColleagueGrantFork,
  ColleagueProbeAnswerFork,
  type ColleagueInviteInputFork,
  type ColleagueQueuedMessageFork,
  type ColleagueQueueMessageInputFork,
  ColleagueMissingErrorFork,
  ColleagueNotCollaboratorErrorFork,
  ColleagueRemoteErrorFork,
  ColleagueOutdatedErrorFork,
  ColleagueRevokedErrorFork,
  ColleagueSavedAsAnotherErrorFork,
  ColleagueSelfErrorFork,
  ColleagueSilentErrorFork,
  type ColleagueSaveInputFork,
  type ColleagueSaveResultFork,
  type ColleagueShareThreadInputFork,
  ColleagueStorageErrorFork,
  type ColleagueClaimMessageInputFork,
  type ColleagueUnqueueMessageInputFork,
  ColleagueUnknownShapeErrorFork,
  AuthSessionId,
  EnvironmentId,
  IsoDateTime,
  type ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import {
  isLocalLoopbackHost,
  isPrivateNetworkHost,
  isTailnetHost,
} from "@t3tools/shared/hostClassification";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Fiber from "effect/Fiber";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SqlClient from "effect/sql/SqlClient";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as ColleagueThreadReads from "./ColleagueThreadReads.fork.ts";
import * as CollaboratorShares from "./CollaboratorShares.fork.ts";
import { makeColleagueOutbox } from "./ColleagueOutbox.fork.ts";
import { makeOwnGitHubLoginFork } from "./ownName.fork.ts";
import {
  collaboratorSessionLifetimeFork,
  collaboratorSubject,
  isCollaboratorSubject,
} from "./collaboratorSubject.fork.ts";

const CLIENT_PAIRING_TTL = Duration.minutes(5);
const REMOTE_TIMEOUT = Duration.seconds(10);
/** Past this, a grant no machine saved came from an abandoned accept. */
const ACCEPT_WINDOW = Duration.hours(1);
/** How often an idle server sweeps, so a failed sweep retries and abandoned grants still lapse. */
const SWEEP_INTERVAL = Duration.minutes(5);
/** A grant's look: the only sign for a row saved before grants were recorded, so legacy only. */
const isServerGrant = ({ client }: AuthClientSession) =>
  client.deviceType === "bot" && /^Colleague .*'s server$/su.test(client.label ?? "");

// Untraced: `request` runs it inside the `callRemote` span, which then covers the body read.
const answered = Effect.fnUntraced(function* (
  colleague: string,
  response: HttpClientResponse.HttpClientResponse,
) {
  if (response.status < 300) return response;
  if (response.status === 401 || response.status === 403) {
    return yield* new ColleagueRevokedErrorFork({ colleague });
  }
  if (response.status !== 404) {
    return yield* new ColleagueRemoteErrorFork({ colleague, status: response.status });
  }
  // Every colleague route explains its 404; an empty one is a server without the route.
  const body = yield* response.text.pipe(
    Effect.timeout(REMOTE_TIMEOUT),
    Effect.mapError((cause) => new ColleagueSilentErrorFork({ colleague, cause })),
  );
  return yield* body === ""
    ? new ColleagueOutdatedErrorFork({ colleague })
    : new ColleagueRemoteErrorFork({ colleague, status: 404 });
});

/** One machine of a colleague; a subject repeats for each machine of one person. */
interface ColleagueRow {
  readonly subject: string;
  readonly person_id: string | null;
  readonly name: string;
  readonly environment_id: string;
  readonly url: string;
  readonly secret_name: string;
  readonly saved_at: string;
  /**
   * The session this server issued as the colleague's grant here, the row's one credential: its
   * revocation drops the row. Null only on rows saved before it was recorded.
   */
  readonly grant_session_id: string | null;
  /** The GitHub login they linked, for their picture; null when they linked none. */
  readonly github_login: string | null;
  /** The subject their server holds this side under; null for rows saved before it was kept. */
  readonly their_subject: string | null;
  /** When their last app session here closed; null until one has. */
  readonly last_seen_at: string | null;
}

const toColleague = (
  row: ColleagueRow,
  threadIds: ReadonlyMap<string, ReadonlyArray<ThreadId>>,
): ColleagueFork => ({
  subject: row.subject,
  name: row.name,
  environmentId: EnvironmentId.make(row.environment_id),
  url: row.url,
  savedAt: IsoDateTime.make(row.saved_at),
  threadIds: threadIds.get(row.subject) ?? [],
  ...(row.github_login === null ? {} : { githubLogin: row.github_login }),
  ...(row.person_id === null ? {} : { personId: row.person_id }),
  ...(row.their_subject === null ? {} : { theirSubject: row.their_subject }),
  ...(row.last_seen_at === null ? {} : { lastSeenAt: IsoDateTime.make(row.last_seen_at) }),
});

const EnvironmentAnswer = Schema.Struct({ environmentId: EnvironmentId });

const ClientPairingResponse = Schema.Struct({
  credential: TrimmedNonEmptyString,
  expiresAt: IsoDateTime,
});
export type ColleagueClientPairingResponseFork = typeof ClientPairingResponse.Type;

/**
 * Only an http(s) origin receives a grant; plain http only where a share link already goes:
 * loopback, Tailscale, or the private network.
 */
const grantOrigin = (url: string) => {
  const parsed = URL.parse(url);
  if (parsed === null || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) {
    return Effect.fail(new ColleagueNotHttpErrorFork());
  }
  const { hostname } = parsed;
  if (
    parsed.protocol === "http:" &&
    !isLocalLoopbackHost(hostname) &&
    !isTailnetHost(hostname) &&
    !isPrivateNetworkHost(hostname)
  ) {
    return Effect.fail(new ColleaguePublicHttpErrorFork({ origin: parsed.origin }));
  }
  return Effect.succeed(parsed.origin);
};

/** Their server refused a read: the thread is not one they let this side read. */
export class ColleagueThreadRefusedErrorFork extends Schema.TaggedError<ColleagueThreadRefusedErrorFork>()(
  "ColleagueThreadRefusedErrorFork",
  { colleague: Schema.String, threadId: Schema.String },
) {
  override get message() {
    return `${this.colleague}'s server refused: that thread is not in a team project there, and nobody shared it with you.`;
  }
}

export class ColleagueThreadReadOnlyErrorFork extends Schema.TaggedError<ColleagueThreadReadOnlyErrorFork>()(
  "ColleagueThreadReadOnlyErrorFork",
  { colleague: Schema.String },
) {
  override get message() {
    return `The user may only read ${this.colleague}'s thread, so you may only read it too.`;
  }
}

export class ColleagueNoneSavedErrorFork extends Schema.TaggedError<ColleagueNoneSavedErrorFork>()(
  "ColleagueNoneSavedErrorFork",
  {},
) {
  override get message() {
    return "The user has no saved colleagues. They save one by accepting a colleague invite.";
  }
}

export class ColleagueUnknownNameErrorFork extends Schema.TaggedError<ColleagueUnknownNameErrorFork>()(
  "ColleagueUnknownNameErrorFork",
  { asked: Schema.String, saved: Schema.Array(Schema.String) },
) {
  override get message() {
    return `No saved colleague is named "${this.asked}". Saved: ${this.saved.join(", ")}.`;
  }
}

/** A vouched machine's probe got no readable answer; its caller hears only "not invited". */
export class ColleagueProbeFailedErrorFork extends Schema.TaggedError<ColleagueProbeFailedErrorFork>()(
  "ColleagueProbeFailedErrorFork",
  { environmentId: Schema.String, cause: Schema.Defect() },
) {
  override get message() {
    return new ColleagueNotInvitedErrorFork().message;
  }
}

const isCollaboratorName = Schema.is(CollaboratorNameFork);
const fold = (name: string) => name.normalize("NFKC").toLocaleLowerCase();

/** A colleague machine calling with the grant this server gave it. */
export interface ColleagueCaller {
  readonly subject: string;
  readonly sessionId: string;
}

const encodeGrant = Schema.encodeSync(ColleagueGrantFork);
const isStorageError = Schema.is(ColleagueStorageErrorFork);
const isNotInvited = Schema.is(ColleagueNotInvitedErrorFork);

export class ColleaguesFork extends Context.Service<
  ColleaguesFork,
  {
    /** Accept step 1, owner: this server's grant for the sharer, under a subject of its own. */
    readonly invite: (
      input: ColleagueInviteInputFork,
    ) => Effect.Effect<ColleagueGrantFork, ColleagueErrorFork>;
    /**
     * Accept step 2, called by a collaborator's session holding a colleague invite, which binds to
     * the first machine it saves: keeps their grant, answers with ours, never wider than the
     * caller's session, and says whether their grant's address answers here.
     */
    readonly save: (
      caller: {
        readonly subject: string;
        readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
      },
      input: ColleagueSaveInputFork,
    ) => Effect.Effect<ColleagueSaveResultFork, ColleagueErrorFork>;
    /** Accept step 3, owner: keeps the sharer's grant under step 1's live grant, by its id. */
    readonly connect: (
      input: ColleagueConnectInputFork,
    ) => Effect.Effect<ColleagueFork, ColleagueErrorFork>;
    readonly list: Effect.Effect<ReadonlyArray<ColleagueFork>>;
    readonly changes: Stream.Stream<ReadonlyArray<ColleagueFork>>;
    /** Who has my threads by guest link, not as a saved colleague, now and on every change. */
    readonly guestShares: Stream.Stream<CollaboratorSharesFeedFork>;
    /** `CollaboratorSharesFork.threadShares`, marking the saved colleagues. */
    readonly threadShares: (
      threadId: string,
      viewer: string,
    ) => Stream.Stream<CollaboratorThreadSharesResultFork>;
    /** Shares a thread with a saved colleague; their attached app shows it live. */
    readonly shareThread: (
      input: ColleagueShareThreadInputFork,
    ) => Effect.Effect<
      void,
      ColleagueErrorFork | CollaboratorShareErrorFork | CollaboratorThreadMissingErrorFork
    >;
    /** A one-time code for one of this owner's clients to attach one colleague machine. */
    readonly pairClient: (
      input: ColleagueMachineInputFork,
    ) => Effect.Effect<ColleagueClientPairingFork, ColleagueErrorFork>;
    /** Forgets the person here, every machine of theirs, and asks each to drop this side. */
    readonly remove: (
      subject: string,
    ) => Effect.Effect<{ readonly endedThere: boolean }, ColleagueErrorFork>;
    /**
     * For a saved colleague machine, calling with its row's grant: a one-time code for one of their
     * clients, as their subject.
     */
    readonly issueClientPairing: (
      caller: ColleagueCaller & { readonly scopes: ReadonlyArray<AuthEnvironmentScope> },
    ) => Effect.Effect<ColleagueClientPairingResponseFork, ColleagueErrorFork>;
    /**
     * For a colleague machine that removed this side: forgets that person here too, and asks
     * their other machines to do the same.
     */
    readonly forget: (caller: ColleagueCaller) => Effect.Effect<void, ColleagueErrorFork>;
    /** For a colleague's server: keeps the name they now go by, and answers with this side's. */
    readonly exchangeName: (
      caller: ColleagueCaller,
      input: ColleagueNameFork,
    ) => Effect.Effect<ColleagueNameFork, ColleagueErrorFork>;
    /**
     * Each name a saved machine tells here with its grant. Its first follows its save there, the
     * last accept step, so only then does it take a machine another of mine vouches for.
     */
    readonly heard: Stream.Stream<void>;
    /** The person this server belongs to: a grouping key only, never proof. */
    readonly person: Effect.Effect<string>;
    /** Keeps the smaller of the two ids, as each of my proven machines does. */
    readonly adoptPerson: (other: string) => Effect.Effect<void, ColleagueErrorFork>;
    /** Each colleague machine saved here, for another of my machines to join. */
    readonly machines: Effect.Effect<ReadonlyArray<ColleagueMachineFork>>;
    /** For a colleague's server: who its grant here is, so a vouched grant can be checked. */
    readonly probe: (
      caller: ColleagueCaller,
    ) => Effect.Effect<typeof ColleagueProbeAnswerFork.Type, ColleagueErrorFork>;
    /** Whether this server's user removed that machine, by removal or revoke, since its last save. */
    readonly removedHere: (environmentId: string) => Effect.Effect<boolean, ColleagueErrorFork>;
    /**
     * For a saved colleague machine vouching for another machine of its person: probes that
     * machine's grant at its address, then files it under the caller's subject, merging a
     * duplicate subject it was saved under, and answers with this server's grant for it.
     */
    readonly addMachine: (
      caller: ColleagueCaller & { readonly scopes: ReadonlyArray<AuthEnvironmentScope> },
      input: ColleagueAddMachineInputFork,
    ) => Effect.Effect<ColleagueGrantFork, ColleagueErrorFork | ColleagueProbeFailedErrorFork>;
    /** For another of my machines, proven mine: carries its grant to a colleague machine saved here. */
    readonly vouch: (
      environmentId: string,
      grant: ColleagueGrantFork,
    ) => Effect.Effect<ColleagueGrantFork, ColleagueErrorFork>;
    /**
     * Joins a colleague machine another of my machines holds: mints this server's grant for it,
     * has `ask` carry it there through that machine, and keeps the grant that comes back.
     */
    readonly join: <E>(
      seen: ColleagueMachineFork,
      peers: ReadonlyArray<ColleagueMachineFork>,
      ask: (grant: ColleagueGrantFork) => Effect.Effect<ColleagueGrantFork, E>,
      linkBaseUrl: string | undefined,
    ) => Effect.Effect<void, ColleagueErrorFork | E>;
    /** Messages waiting here for colleagues' threads, in send order. */
    readonly outbox: Stream.Stream<ReadonlyArray<ColleagueQueuedMessageFork>>;
    /** Keeps a message for a saved colleague's thread until a client delivers it. */
    readonly queueMessage: (
      input: ColleagueQueueMessageInputFork,
      agent?: boolean,
    ) => Effect.Effect<void, ColleagueErrorFork>;
    /** Removes a queued message: delivered, withdrawn, or taken back to edit. */
    readonly unqueueMessage: (
      input: ColleagueUnqueueMessageInputFork,
    ) => Effect.Effect<void, ColleagueErrorFork>;
    /** Hands a queued message to one sender at a time; true when the caller sends it. */
    readonly claimMessage: (
      input: ColleagueClaimMessageInputFork,
    ) => Effect.Effect<boolean, ColleagueErrorFork>;
    /**
     * The threads each named or saved colleague's server lets this one read, as their grant here.
     * Read-only. One colleague failing leaves the others readable.
     */
    readonly threadsOf: (
      input: ColleaguesThreadsInputFork,
    ) => Effect.Effect<
      ColleaguesThreadsResultFork,
      ColleagueNoneSavedErrorFork | ColleagueUnknownNameErrorFork
    >;
    /** One of those threads; a thread outside them is refused. */
    readonly threadOf: (
      input: ColleagueThreadOfInputFork,
    ) => Effect.Effect<
      ColleagueThreadResultFork,
      | ColleagueErrorFork
      | ColleagueNoneSavedErrorFork
      | ColleagueUnknownNameErrorFork
      | ColleagueThreadRefusedErrorFork
    >;
    /**
     * Queues the user's agent's message for one of those threads; a thread outside them is
     * refused. The user's app delivers it as it would the user's own.
     */
    readonly queueFromAgent: (
      input: ColleagueThreadSendInputFork,
    ) => Effect.Effect<
      { readonly colleague: string },
      | ColleagueErrorFork
      | ColleagueNoneSavedErrorFork
      | ColleagueUnknownNameErrorFork
      | ColleagueThreadRefusedErrorFork
      | ColleagueThreadReadOnlyErrorFork
    >;
  }
>()("t3/collaborator/Colleagues.fork/ColleaguesFork") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const random = yield* SecureRandom.SecureRandom;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const shares = yield* CollaboratorShares.CollaboratorSharesFork;
  const sessionChanges = (yield* SessionStore.SessionStore).streamChanges;
  const outbox = yield* makeColleagueOutbox;
  const scope = yield* Effect.scope;
  const ownLogin = yield* makeOwnGitHubLoginFork;
  // Only the origin checked may receive a grant: a redirect could forward it anywhere.
  const httpClient = HttpClient.transform(yield* HttpClient.HttpClient, (response) =>
    Effect.provideService(response, FetchHttpClient.RequestInit, { redirect: "manual" }),
  );

  const readRows = sql<ColleagueRow>`
    SELECT subject, person_id, name, environment_id, url, secret_name, saved_at,
      grant_session_id, github_login, their_subject, last_seen_at
    FROM fork_colleagues
    ORDER BY saved_at, subject
  `;
  const ref = yield* SubscriptionRef.make<ReadonlyArray<ColleagueRow>>(
    yield* readRows.pipe(Effect.orDie),
  );
  const publish = Effect.fnUntraced(function* (rows: ReadonlyArray<ColleagueRow>) {
    yield* SubscriptionRef.set(ref, rows);
    yield* shares.colleaguesChanged;
  });
  const reload = Effect.fn("ColleaguesFork.reload")(function* (
    stage: Pick<ColleagueStorageErrorFork, "operation" | "subject"> = {},
  ) {
    yield* publish(
      yield* readRows.pipe(
        Effect.mapError((cause) => new ColleagueStorageErrorFork({ ...stage, cause })),
      ),
    );
  });
  const storage = (
    context: Pick<ColleagueStorageErrorFork, "operation" | "subject" | "environmentId">,
  ) => Effect.mapError((cause) => new ColleagueStorageErrorFork({ ...context, cause }));
  // Untraced: in-memory reads, inside each caller's span.
  const rowsOf = Effect.fnUntraced(function* (subject: string) {
    const [first, ...rest] = (yield* SubscriptionRef.get(ref)).filter(
      (row) => row.subject === subject,
    );
    if (first === undefined) return yield* new ColleagueMissingErrorFork({ subject });
    return [first, ...rest] as const;
  });
  /** One machine; without `environmentId` only while the subject has just one. */
  const machineOf = Effect.fnUntraced(function* ({
    subject,
    environmentId,
  }: ColleagueMachineInputFork) {
    const rows = yield* rowsOf(subject);
    const row =
      environmentId === undefined
        ? rows.length === 1
          ? rows[0]
          : undefined
        : rows.find((row) => row.environment_id === environmentId);
    return row ?? (yield* new ColleagueMissingErrorFork({ subject }));
  });
  const removedSubject = Effect.fn("ColleaguesFork.removedSubject")(function* (subject: string) {
    const rows = yield* sql`SELECT 1 FROM fork_colleague_removals WHERE subject = ${subject}`.pipe(
      storage({ subject }),
    );
    return rows.length > 0;
  });

  /** When that machine was removed here; a save of it clears the record. */
  const removedAt = Effect.fn("ColleaguesFork.removedMachine")(function* (environmentId: string) {
    const rows = yield* sql<{ readonly removed_at: string }>`
      SELECT removed_at FROM fork_colleague_removed_machines
      WHERE environment_id = ${environmentId}`.pipe(storage({ environmentId }));
    return rows[0]?.removed_at;
  });
  /** Removed here after `savedAt`: a save on another of my machines since then invites them back. */
  const removedMachine = (environmentId: string, savedAt: string) =>
    removedAt(environmentId).pipe(Effect.map((at) => at !== undefined && at >= savedAt));
  const removedHere: ColleaguesFork["Service"]["removedHere"] = (environmentId) =>
    removedAt(environmentId).pipe(Effect.map((at) => at !== undefined));

  // Saves, removals and the lapse sweep take turns, so a sweep never judges a half-saved row.
  const exclusive = (yield* Semaphore.make(1)).withPermits(1);
  // Saved colleagues with what is shared with each; either side changing re-emits.
  const changes = Stream.zipLatest(SubscriptionRef.changes(ref), shares.liveThreadIds).pipe(
    Stream.map(([rows, threadIds]) => rows.map((row) => toColleague(row, threadIds))),
  );
  const list = Stream.runHead(changes).pipe(Effect.map(Option.getOrElse(() => [])));
  // Who is saved, re-emitted only when that changes, never on a name or address edit.
  const savedSubjects = SubscriptionRef.changes(ref).pipe(
    Stream.map((rows): ReadonlySet<string> => new Set(rows.map((row) => row.subject))),
    Stream.changes,
  );
  const threadShares: ColleaguesFork["Service"]["threadShares"] = (threadId, viewer) =>
    shares.threadShares(threadId, viewer, savedSubjects);
  const guestShares = Stream.zipLatest(savedSubjects, shares.liveThreadIds).pipe(
    Stream.map(([saved, live]) => ({
      guests: [...live].flatMap(([subject, threadIds]) => {
        const name = shares.nameOf(subject);
        return saved.has(subject) || threadIds.length === 0 || name === undefined
          ? []
          : [{ subject, name, threadIds }];
      }),
    })),
    Stream.changesWith((a, b) => JSON.stringify(a) === JSON.stringify(b)),
    Stream.withSpan("ColleaguesFork.guestShares"),
  );

  const selfId = environment.getDescriptor.pipe(Effect.map((self) => self.environmentId));
  const personRef = yield* SubscriptionRef.make(
    yield* sql<{ readonly person_id: string }>`SELECT person_id FROM fork_person`.pipe(
      Effect.flatMap(([row]) =>
        row !== undefined
          ? Effect.succeed(row.person_id)
          : random.randomBytes(16).pipe(
              Effect.map(Hex.encode),
              Effect.tap((id) => sql`INSERT INTO fork_person (id, person_id) VALUES (1, ${id})`),
            ),
      ),
      Effect.orDie,
    ),
  );
  const person = SubscriptionRef.get(personRef);
  const revoke = Effect.fn("ColleaguesFork.revoke")(function* (
    sessionId: string | null | undefined,
  ) {
    if (sessionId) yield* auth.revokeSession(AuthSessionId.make(sessionId)).pipe(Effect.ignore);
  });

  /** A grant for `subject`, reaching this server at `base` from `shares.publicBaseUrl`. */
  const issueGrant = Effect.fn("ColleaguesFork.issueGrant")(function* (
    subject: string,
    name: string,
    base: string,
    scopes: ReadonlyArray<AuthEnvironmentScope> = COLLABORATOR_SCOPES,
  ) {
    const issued = yield* auth
      .issueSession({
        subject,
        scopes,
        label: `Colleague ${name}'s server`,
        ...collaboratorSessionLifetimeFork(subject),
      })
      .pipe(Effect.mapError((cause) => new ColleagueStorageErrorFork({ cause })));
    const owner = yield* shares.hostName;
    const grant: ColleagueGrantFork = {
      environmentId: yield* selfId,
      url: base,
      subject,
      token: Redacted.make(issued.token),
      ...(owner !== undefined && isCollaboratorName(owner) ? { name: owner } : {}),
      person: yield* person,
    };
    return { grant, sessionId: issued.sessionId };
  });

  /**
   * Keeps one machine's grant under a fresh secret; a replaced row loses its secret and our grant.
   * A removed person never saves again. `alongside` commits with the row, or neither does. A `join`
   * may move the machine off a duplicate subject, whose last machine takes its shares and messages.
   */
  const store = Effect.fn("ColleaguesFork.store")(function* (
    subject: string,
    name: string,
    grant: ColleagueGrantFork,
    grantSessionId: string,
    {
      alongside = Effect.void,
      join,
    }: {
      readonly alongside?: Effect.Effect<void, ColleagueStorageErrorFork>;
      // A join keeps the save time it came from, so it never reads as a re-invite past a removal.
      readonly join?: { readonly savedAt: string | undefined; readonly voucher?: string };
    } = {},
  ) {
    if (grant.environmentId === (yield* selfId)) {
      return yield* new ColleagueOwnGrantErrorFork();
    }
    const rows = yield* SubscriptionRef.get(ref);
    if (
      join === undefined &&
      rows.some((row) => row.environment_id === grant.environmentId && row.subject !== subject)
    ) {
      return yield* new ColleagueSavedAsAnotherErrorFork();
    }
    if (yield* removedSubject(subject)) return yield* new ColleagueNotInvitedErrorFork();
    const url = yield* grantOrigin(grant.url);
    const secretName = `colleague-${Hex.encode(yield* random.randomBytes(16).pipe(Effect.orDie))}`;
    yield* secrets
      .set(secretName, new TextEncoder().encode(Redacted.value(grant.token)))
      .pipe(Effect.mapError((cause) => new ColleagueStorageErrorFork({ cause })));
    const savedAt = join?.savedAt ?? DateTime.formatIso(yield* DateTime.now);
    const githubLogin =
      rows.find((row) => row.environment_id === grant.environmentId)?.github_login ?? null;
    const { replaced, merged } = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          // Each caller saw a save since the removal: an invite, or a later one on another machine.
          yield* sql`DELETE FROM fork_colleague_removed_machines
            WHERE environment_id = ${grant.environmentId}`;
          const replaced = yield* sql<
            Pick<ColleagueRow, "subject" | "secret_name" | "grant_session_id" | "last_seen_at">
          >`
            DELETE FROM fork_colleagues
            WHERE environment_id = ${grant.environmentId}
            RETURNING subject, secret_name, grant_session_id, last_seen_at
          `;
          if (join !== undefined) {
            // Read in this write transaction, which any Revoke (app, CLI, or a drop) commits before
            // or after: one before refuses the join, so it never undoes a revoke or saves a dead
            // grant the sweep would read as one.
            const live = new Set<string>(
              (yield* auth.listSessions().pipe(storage({ subject }))).map(
                (session) => session.sessionId,
              ),
            );
            const rests = [
              grantSessionId,
              join.voucher,
              ...replaced.map((row) => row.grant_session_id),
            ];
            if (!rests.every((id) => id == null || live.has(id))) {
              return yield* new ColleagueNotInvitedErrorFork();
            }
          }
          // Replaced rows are this person's: the same subject, or a duplicate a join merges.
          const lastSeenAt = replaced.reduce<string | null>(
            (latest, row) =>
              row.last_seen_at !== null && (latest === null || row.last_seen_at > latest)
                ? row.last_seen_at
                : latest,
            null,
          );
          yield* sql`
            INSERT INTO fork_colleagues
              (subject, person_id, name, environment_id, url, secret_name, saved_at,
                grant_session_id, github_login, their_subject, last_seen_at)
            VALUES (${subject}, ${grant.person ?? null}, ${name}, ${grant.environmentId}, ${url},
              ${secretName}, ${savedAt}, ${grantSessionId}, ${githubLogin}, ${grant.subject},
              ${lastSeenAt})
          `;
          yield* alongside;
          const merged: Array<string> = [];
          for (const { subject: duplicate } of replaced) {
            if (duplicate === subject) continue;
            const left = yield* sql`SELECT 1 FROM fork_colleagues WHERE subject = ${duplicate}`;
            if (left.length > 0) continue;
            yield* shares.mergeSubject(duplicate, subject, shares.nameOf(subject) ?? name);
            merged.push(duplicate);
          }
          return { replaced, merged };
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          isStorageError(cause) || isNotInvited(cause)
            ? cause
            : new ColleagueStorageErrorFork({ environmentId: grant.environmentId, cause }),
        ),
        Effect.onError(() => secrets.remove(secretName).pipe(Effect.ignore)),
      );
    yield* Effect.forEach(replaced, (row) =>
      Effect.andThen(
        secrets.remove(row.secret_name).pipe(Effect.ignore),
        row.grant_session_id === grantSessionId ? Effect.void : revoke(row.grant_session_id),
      ),
    );
    yield* reload();
    yield* Effect.forEach(merged, endSubject);
    const saved = (yield* list).find(
      (colleague) => colleague.environmentId === grant.environmentId,
    );
    return saved ?? (yield* new ColleagueMissingErrorFork({ subject }));
  });

  const invite: ColleaguesFork["Service"]["invite"] = Effect.fn("ColleaguesFork.invite")(function* (
    input,
  ) {
    if (input.environmentId === (yield* selfId)) {
      return yield* new ColleagueSelfErrorFork();
    }
    const saved = (yield* SubscriptionRef.get(ref)).find(
      (row) => row.environment_id === input.environmentId,
    );
    const subject = saved?.subject ?? (yield* freshSubject(input.name, input.environmentId));
    // The accepting client hands the grant id back to `connect`. A grant it abandons binds to no
    // row, so it pairs and forgets nothing; the sweep ends it from this record, not its label.
    const { base } = yield* shares.publicBaseUrl(input.linkBaseUrl);
    const { grant, sessionId } = yield* issueGrant(subject, input.name, base);
    yield* sql`INSERT INTO fork_colleague_grants (session_id, environment_id, issued_at)
      VALUES (${sessionId}, ${input.environmentId}, ${DateTime.formatIso(yield* DateTime.now)})`.pipe(
      storage({ subject }),
      Effect.onError(() => revoke(sessionId)),
    );
    return { ...grant, grantId: sessionId };
  }, exclusive);

  /**
   * A new colleague takes their name's subject only while nothing here uses it: a one-time guest
   * or another colleague of that name keeps their shares, and this one gets a suffix nobody holds.
   * Runs under `exclusive`, so two invites never pick the same subject.
   */
  const freshSubject = Effect.fn("ColleaguesFork.freshSubject")(function* (
    name: string,
    environmentId: string,
    preferred?: string,
  ) {
    const named = collaboratorSubject(name);
    const rows = yield* SubscriptionRef.get(ref);
    const sessions = yield* auth
      .listSessions()
      .pipe(Effect.mapError((cause) => new ColleagueStorageErrorFork({ cause })));
    const links = yield* auth
      .listPairingLinks()
      .pipe(Effect.mapError((cause) => new ColleagueStorageErrorFork({ cause })));
    const removed = yield* sql<{ readonly subject: string }>`
      SELECT subject FROM fork_colleague_removals
    `.pipe(Effect.mapError((cause) => new ColleagueStorageErrorFork({ cause })));
    const taken = new Set([
      ...rows.map((row) => row.subject),
      ...removed.map((row) => row.subject),
      ...sessions.map((session) => session.subject),
      ...links.map((link) => link.subject),
    ]);
    if (
      preferred !== undefined &&
      !taken.has(preferred) &&
      shares.nameOf(preferred) === undefined
    ) {
      return preferred;
    }
    const suffixed = `${named}-${environmentId.slice(0, 8).toLowerCase()}`;
    for (let n = 1; ; n++) {
      const candidate = n === 1 ? named : n === 2 ? suffixed : `${suffixed}-${n - 1}`;
      if (!taken.has(candidate) && shares.nameOf(candidate) === undefined) return candidate;
    }
  });

  /** Whether the colleague's address answers here as their environment, as attaching them needs. */
  const answersAs = Effect.fn("ColleaguesFork.answersAs")(
    function* (url: string, environmentId: string) {
      const response = yield* httpClient
        .get(`${url}/.well-known/t3/environment`, { acceptJson: true })
        .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
      const answer = yield* HttpClientResponse.schemaBodyJson(EnvironmentAnswer)(response);
      return answer.environmentId === environmentId;
    },
    Effect.timeoutOption(REMOTE_TIMEOUT),
    Effect.map(Option.getOrElse(() => false)),
    Effect.orElseSucceed(() => false),
  );

  const keepSaved = Effect.fn("ColleaguesFork.keepSaved")(function* (
    { subject, scopes: held }: Parameters<ColleaguesFork["Service"]["save"]>[0],
    input: ColleagueSaveInputFork,
  ) {
    if (!isCollaboratorSubject(subject) || input.invite === undefined) {
      return yield* new ColleagueNotInvitedErrorFork();
    }
    // Every save needs the invite; a retry of the same machine reuses it, another machine cannot.
    const environmentId = input.grant.environmentId;
    const name = yield* shares.colleagueInvite(subject, input.invite, environmentId);
    if (name === undefined) return yield* new ColleagueNotInvitedErrorFork();
    const scopes = COLLABORATOR_SCOPES.filter((scope) => held.includes(scope));
    if (scopes.length === 0) return yield* new ColleagueNoScopeErrorFork();
    const { base } = yield* shares.publicBaseUrl(input.linkBaseUrl);
    const { grant, sessionId } = yield* issueGrant(subject, name, base, scopes);
    const bind = shares.bindColleagueInvite(input.invite, environmentId);
    // Whole, as in `join`: no cut revokes the grant of a row already saved.
    const saved = yield* Effect.uninterruptible(
      store(subject, name, input.grant, sessionId, { alongside: bind }).pipe(
        Effect.onError(() => revoke(sessionId)),
      ),
    );
    return { grant, saved };
  }, exclusive);
  // Outside `exclusive`: a silent address holds no other save or removal.
  const save: ColleaguesFork["Service"]["save"] = Effect.fn("ColleaguesFork.save")(
    function* (caller, input) {
      const { grant, saved } = yield* keepSaved(caller, input);
      return { ...grant, returnReachable: yield* answersAs(saved.url, saved.environmentId) };
    },
  );

  const connect: ColleaguesFork["Service"]["connect"] = Effect.fn("ColleaguesFork.connect")(
    function* (input) {
      if (!isCollaboratorSubject(input.subject)) {
        return yield* new ColleagueNotCollaboratorErrorFork();
      }
      // Step 1's grant: still live, under this subject, and recorded by step 1 for this machine or
      // already kept by its row; another live session of the subject is no grant.
      const { grantId } = input;
      if (grantId === undefined) return yield* new ColleagueNotInvitedErrorFork();
      const context = { subject: input.subject, environmentId: input.grant.environmentId };
      const sessions = yield* auth.listSessions().pipe(storage(context));
      const live = sessions.some(
        (session) => session.sessionId === grantId && session.subject === input.subject,
      );
      const holder = (yield* SubscriptionRef.get(ref)).find(
        (row) => row.grant_session_id === grantId,
      );
      const issued =
        holder !== undefined ||
        (yield* sql`SELECT 1 FROM fork_colleague_grants
          WHERE session_id = ${grantId} AND environment_id = ${input.grant.environmentId}`.pipe(
          storage(context),
        )).length > 0;
      if (!live || !issued || (holder && holder.environment_id !== input.grant.environmentId)) {
        return yield* new ColleagueNotInvitedErrorFork();
      }
      const colleague = yield* store(input.subject, input.name, input.grant, grantId);
      // Their app may have connected before this row existed; one exchange brings both logins.
      yield* Effect.forkIn(tellOwnName(input.subject), scope);
      return colleague;
    },
    exclusive,
  );

  const tokenOf = Effect.fn("ColleaguesFork.tokenOf")(function* (row: ColleagueRow) {
    const stored = yield* secrets
      .get(row.secret_name)
      .pipe(Effect.mapError((cause) => new ColleagueStorageErrorFork({ cause })));
    if (Option.isNone(stored)) {
      return yield* new ColleagueStorageErrorFork({ cause: `missing secret ${row.secret_name}` });
    }
    return new TextDecoder().decode(stored.value);
  });

  const decodeFrom =
    <A>(row: ColleagueRow, schema: Schema.Codec<A, unknown>) =>
    (response: HttpClientResponse.HttpClientResponse) =>
      HttpClientResponse.schemaBodyJson(schema)(response).pipe(
        Effect.mapError(
          (cause) => new ColleagueUnknownShapeErrorFork({ colleague: row.name, cause }),
        ),
      );

  /**
   * Posts to the colleague's server with its grant, and `read` takes the answer in the same span;
   * only silence fails here. Requests and probes share it.
   */
  const send = Effect.fn("ColleaguesFork.callRemote")(function* <A, E>(
    row: ColleagueRow,
    route: string,
    read: (response: HttpClientResponse.HttpClientResponse) => Effect.Effect<A, E>,
    body?: object,
    readToken?: string,
  ) {
    const token = readToken ?? (yield* tokenOf(row));
    const request = HttpClientRequest.post(`${row.url}${route}`).pipe(
      HttpClientRequest.bearerToken(token),
    );
    const response = yield* httpClient
      .execute(body === undefined ? request : HttpClientRequest.bodyJsonUnsafe(request, body))
      .pipe(
        Effect.timeout(REMOTE_TIMEOUT),
        Effect.mapError((cause) => new ColleagueSilentErrorFork({ colleague: row.name, cause })),
      );
    return yield* read(response);
  });

  /** `send`; their refusal and silence fail apart. */
  const request = (row: ColleagueRow, route: string, body?: object, readToken?: string) =>
    send(row, route, (response) => answered(row.name, response), body, readToken);
  /**
   * `request`, and a refusal checks whether to drop the machine. Never call under `exclusive`.
   * Untraced: `send` already opens the `ColleaguesFork.callRemote` span.
   */
  const callRemote = Effect.fnUntraced(function* (row: ColleagueRow, route: string, body?: object) {
    return yield* request(row, route, body).pipe(
      Effect.tapErrorTag("ColleagueRevokedErrorFork", () =>
        dropIfRefused(row).pipe(Effect.ignore({ log: true })),
      ),
    );
  });

  const pairClient: ColleaguesFork["Service"]["pairClient"] = Effect.fn(
    "ColleaguesFork.pairClient",
  )(function* (input) {
    const row = yield* machineOf(input);
    const response = yield* callRemote(row, COLLEAGUE_PAIR_CLIENT_ROUTE_FORK);
    const pairing = yield* HttpClientResponse.schemaBodyJson(ClientPairingResponse)(response).pipe(
      Effect.mapError(
        (cause) => new ColleagueUnknownShapeErrorFork({ colleague: row.name, cause }),
      ),
    );
    return { environmentId: EnvironmentId.make(row.environment_id), url: row.url, ...pairing };
  });

  /** Ends everything the subject holds here: live shares, sessions, and links. */
  const endSubject = Effect.fn("ColleaguesFork.endSubject")(function* (subject: string) {
    const failed = storage({ subject });
    yield* shares.unshareAll(subject).pipe(failed);
    const sessions = yield* auth.listSessions().pipe(failed);
    yield* Effect.forEach(
      sessions.filter((session) => session.subject === subject),
      (session) => auth.revokeSession(session.sessionId).pipe(failed),
    );
    const links = yield* auth.listPairingLinks().pipe(failed);
    yield* Effect.forEach(
      links.filter((link) => link.subject === subject),
      (link) => auth.revokePairingLink(link.id).pipe(failed),
    );
  });

  /**
   * Deletes one machine's row and secret, once its grant is gone; false when a save replaced the row
   * since it was read, which already cleaned up after it. Callers drop its queued messages after
   * reloading, so an outbox fault never leaves the grant live.
   */
  const deleteMachine = Effect.fn("ColleaguesFork.deleteMachine")(function* (row: ColleagueRow) {
    const failed = storage({ environmentId: row.environment_id });
    const deleted = yield* sql`DELETE FROM fork_colleagues
        WHERE environment_id = ${row.environment_id} AND secret_name = ${row.secret_name}
        RETURNING environment_id`.pipe(failed);
    if (deleted.length === 0) return false;
    yield* secrets.remove(row.secret_name).pipe(Effect.ignore);
    return true;
  });

  /**
   * A lapse: the grant this server gave one machine is gone, so its row goes. Only that grant ends:
   * the person's app sessions and shares stay while another machine of theirs does. The last one
   * ends their subject, but records no removal. Callers hold `exclusive`.
   */
  const dropMachine = Effect.fn("ColleaguesFork.dropMachine")(function* (row: ColleagueRow) {
    const last = !(yield* SubscriptionRef.get(ref)).some(
      (other) => other.subject === row.subject && other.environment_id !== row.environment_id,
    );
    // The subject ends before its last row goes, so a drop cut short keeps a lapsed row for the
    // next sweep to finish.
    if (last) yield* endSubject(row.subject);
    if (!(yield* deleteMachine(row))) return;
    yield* reload();
    yield* outbox.drop();
  });

  /**
   * How that colleague's server answers this machine's probe there: `removed` when its user removed
   * this machine, `refused` for any other 401 or 403 (a stale grant, a proxy, an older server).
   * Its I/O and reading run inside `send`'s one `ColleaguesFork.callRemote` span.
   */
  const refusalThere = Effect.fnUntraced(function* (row: ColleagueRow) {
    const self = yield* selfId;
    return yield* send(
      row,
      COLLEAGUE_PROBE_ROUTE_FORK,
      (response) =>
        Effect.succeed(
          response.status !== 401 && response.status !== 403
            ? undefined
            : response.headers[COLLEAGUE_REFUSED_HEADER_FORK] === "removed"
              ? ("removed" as const)
              : ("refused" as const),
        ),
      { environmentId: self },
    ).pipe(Effect.orElseSucceed(() => undefined));
  });

  /**
   * That colleague's server, at that machine's own address, says its user removed this machine:
   * a removal, or a revoke of its grant there. Only a reply marked `removed` drops the row; a stale
   * grant's plain refusal waits for the next sync to replace it.
   */
  const dropIfRefused = Effect.fn("ColleaguesFork.dropIfRefused")(function* (row: ColleagueRow) {
    if (
      (yield* refusalThere(row)) !== "removed" ||
      !(yield* answersAs(row.url, row.environment_id))
    ) {
      return;
    }
    yield* exclusive(
      Effect.gen(function* () {
        const held = (yield* SubscriptionRef.get(ref)).find(
          (saved) => saved.secret_name === row.secret_name,
        );
        // Asked again under the lock: a rejoin their record no longer refuses keeps the row.
        if (held === undefined || (yield* refusalThere(held)) !== "removed") return;
        // Whole, so no interrupt leaves a row whose grant is gone for the sweep to read as a revoke.
        yield* Effect.uninterruptible(
          revoke(held.grant_session_id).pipe(Effect.andThen(dropMachine(held))),
        );
      }),
    );
  });

  /**
   * Keeps any machine of the person from saving them again; true only once, so a forget that comes
   * back round asks no one. Under `exclusive` with the machines' tokens: a save committed first is
   * asked too, a later one refused, and a sweep finishing the removal leaves each ask its token.
   */
  const recordRemoval = Effect.fn("ColleaguesFork.recordRemoval")(function* (
    subject: string,
    rows: ReadonlyArray<ColleagueRow>,
  ) {
    const removedAt = DateTime.formatIso(yield* DateTime.now);
    const recorded = yield* sql`
      INSERT OR IGNORE INTO fork_colleague_removals (subject, removed_at)
      VALUES (${subject}, ${removedAt})
      RETURNING subject
    `.pipe(storage({ subject }));
    yield* sql`
      INSERT OR IGNORE INTO fork_colleague_removed_machines (environment_id, removed_at)
      SELECT environment_id, ${removedAt} FROM fork_colleagues WHERE subject = ${subject}
    `.pipe(storage({ subject }));
    const machines = yield* Effect.forEach(rows, (row) =>
      tokenOf(row).pipe(
        Effect.option,
        Effect.map((token) => ({ row, token })),
      ),
    );
    return { recorded: recorded.length > 0, machines };
  });

  /**
   * A removal: every machine of the person goes, and any grant issued to them but never saved.
   * Callers hold `exclusive`.
   */
  const forgetPerson = Effect.fn("ColleaguesFork.forgetPerson")(function* (subject: string) {
    yield* endSubject(subject);
    const rows = (yield* SubscriptionRef.get(ref)).filter((row) => row.subject === subject);
    // endSubject already revoked each machine's grant.
    yield* Effect.forEach(rows, deleteMachine);
    yield* reload();
    yield* outbox.drop();
  });

  /** Asks each machine to forget this side, while this side's grants there still work. */
  const askToForget = Effect.fn("ColleaguesFork.askToForget")(function* (
    machines: Effect.Success<ReturnType<typeof recordRemoval>>["machines"],
  ) {
    return yield* Effect.forEach(
      machines,
      ({ row, token }) =>
        Option.isNone(token)
          ? Effect.succeed(false)
          : request(row, COLLEAGUE_FORGET_ROUTE_FORK, undefined, token.value).pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            ),
      { concurrency: "unbounded" },
    );
  });

  /**
   * Forked into the service's scope: once begun, a caller gone mid-wait still ends the person's
   * access here.
   */
  const outlivingCaller = <A>(work: Effect.Effect<A, ColleagueErrorFork>) =>
    Effect.forkIn(work, scope).pipe(Effect.flatMap(Fiber.join));

  const remove: ColleaguesFork["Service"]["remove"] = Effect.fn("ColleaguesFork.remove")(
    function* (subject) {
      return yield* outlivingCaller(
        Effect.gen(function* () {
          const { machines } = yield* exclusive(
            Effect.flatMap(rowsOf(subject), (rows) => recordRemoval(subject, rows)),
          );
          const asked = yield* askToForget(machines);
          yield* exclusive(forgetPerson(subject));
          return { endedThere: asked.includes(true) };
        }),
      );
    },
  );

  /**
   * A grant gone here is the user's revoke: recorded, so that machine's probe hears it was removed
   * and a sibling's vouch cannot bring it back until a newer save. Callers hold `exclusive`.
   */
  const dropRevoked = Effect.fn("ColleaguesFork.dropRevoked")(function* (
    rows: ReadonlyArray<ColleagueRow>,
  ) {
    const sessions = yield* auth.listSessions().pipe(storage({}));
    const live = new Set<string>(sessions.map((session) => session.sessionId));
    const lapsedAt = DateTime.formatIso(yield* DateTime.now);
    yield* Effect.forEach(
      rows.filter((row) => row.grant_session_id !== null && !live.has(row.grant_session_id)),
      (row) =>
        sql`INSERT INTO fork_colleague_removed_machines (environment_id, removed_at)
          VALUES (${row.environment_id}, ${lapsedAt})
          ON CONFLICT (environment_id) DO UPDATE SET removed_at = excluded.removed_at`.pipe(
          storage({ environmentId: row.environment_id }),
          Effect.andThen(dropMachine(row)),
        ),
    );
  });
  /**
   * Only local facts drop a machine: the grant given to it is gone here. Callers hold `exclusive`.
   */
  const forgetLapsed = Effect.fn("ColleaguesFork.forgetLapsed")(function* () {
    const rows = yield* readRows.pipe(storage({}));
    // A reload or outbox drop that failed after its delete left them behind the table; the table wins.
    if (!Equal.equals(rows, yield* SubscriptionRef.get(ref))) yield* publish(rows);
    yield* outbox.drop();
    yield* dropRevoked(rows);
    // A grant step 1 gave, once its accept is surely over, ends unless a row keeps it.
    const kept = new Set(rows.map((row) => row.grant_session_id));
    const cutoff = DateTime.subtractDuration(yield* DateTime.now, ACCEPT_WINDOW);
    const settled = yield* sql<{ readonly session_id: string }>`
      SELECT session_id FROM fork_colleague_grants
      WHERE issued_at <= ${DateTime.formatIso(cutoff)}`.pipe(
      storage({ operation: "read-step-one-grants" }),
    );
    yield* Effect.forEach(settled, ({ session_id }) =>
      Effect.andThen(
        kept.has(session_id)
          ? Effect.void
          : auth
              .revokeSession(AuthSessionId.make(session_id))
              .pipe(storage({ operation: "end-step-one-grant" })),
        sql`DELETE FROM fork_colleague_grants WHERE session_id = ${session_id}`.pipe(
          storage({ operation: "clear-step-one-grant" }),
        ),
      ),
    );
  });
  /**
   * The saved machine whose grant the caller holds: one step 1 issued, not yet saved, has none, nor
   * does a thread-share session of the subject. A row saved before grants were recorded binds to
   * the first server grant of its subject that calls. Callers hold `exclusive`.
   */
  const machineOfGrant = Effect.fn("ColleaguesFork.machineOfGrant")(function* ({
    subject,
    sessionId,
  }: ColleagueCaller) {
    const rows = yield* rowsOf(subject);
    const row = rows.find((row) => row.grant_session_id === sessionId);
    if (row !== undefined) return row;
    const [unbound, ...more] = rows.filter((row) => row.grant_session_id === null);
    if (unbound === undefined || more.length > 0) {
      return yield* new ColleagueMissingErrorFork({ subject });
    }
    const context = { subject, environmentId: unbound.environment_id };
    const sessions = yield* auth.listSessions().pipe(storage(context));
    const grant = sessions.find((session) => session.sessionId === sessionId);
    if (grant?.subject !== subject || !isServerGrant(grant)) {
      return yield* new ColleagueMissingErrorFork({ subject });
    }
    yield* sql`UPDATE fork_colleagues SET grant_session_id = ${sessionId}
      WHERE environment_id = ${unbound.environment_id} AND grant_session_id IS NULL`.pipe(
      storage(context),
    );
    yield* reload({ subject });
    return { ...unbound, grant_session_id: sessionId };
  });

  /** Whether step 1 issued this grant and no machine saved it yet. Callers hold `exclusive`. */
  const pendingGrant = Effect.fn("ColleaguesFork.pendingGrant")(function* (sessionId: string) {
    if ((yield* SubscriptionRef.get(ref)).some((row) => row.grant_session_id === sessionId)) {
      return false;
    }
    const recorded =
      yield* sql`SELECT 1 FROM fork_colleague_grants WHERE session_id = ${sessionId}`.pipe(
        storage({ operation: "read-step-one-grants" }),
      );
    return recorded.length > 0;
  });

  // Under `exclusive`, so a removal never lands between the eligibility check and the new code.
  const issueClientPairing: ColleaguesFork["Service"]["issueClientPairing"] = Effect.fn(
    "ColleaguesFork.issueClientPairing",
  )(function* ({ scopes: held, ...caller }) {
    const { subject } = caller;
    const { name } = yield* machineOfGrant(caller);
    // Never wider than the grant the colleague's server called with.
    const scopes = COLLABORATOR_SCOPES.filter((scope) => held.includes(scope));
    if (scopes.length === 0) return yield* new ColleagueNoScopeErrorFork();
    const issued = yield* auth
      .createPairingLink({ subject, label: `Colleague ${name}`, scopes, ttl: CLIENT_PAIRING_TTL })
      .pipe(Effect.mapError((cause) => new ColleagueStorageErrorFork({ cause })));
    return {
      credential: TrimmedNonEmptyString.make(issued.credential),
      expiresAt: IsoDateTime.make(DateTime.formatIso(issued.expiresAt)),
    };
  }, exclusive);

  const forget: ColleaguesFork["Service"]["forget"] = Effect.fn("ColleaguesFork.forget")(
    function* (caller) {
      const { subject } = caller;
      yield* outlivingCaller(
        Effect.gen(function* () {
          const { recorded, machines } = yield* exclusive(
            Effect.gen(function* () {
              // Only a saved machine's grant ends the person, or step 1's grant while its accept
              // is unfinished: a removal then reaches the link before connect saves it.
              const asking = yield* machineOfGrant(caller).pipe(
                Effect.catchTags({
                  ColleagueMissingErrorFork: (missing) =>
                    Effect.flatMap(pendingGrant(caller.sessionId), (pending) =>
                      pending ? Effect.undefined : Effect.fail(missing),
                    ),
                }),
              );
              const rows = (yield* SubscriptionRef.get(ref)).filter(
                (row) => row.subject === subject,
              );
              return yield* recordRemoval(
                subject,
                rows.filter((row) => row.environment_id !== asking?.environment_id),
              );
            }),
          );
          if (recorded) yield* askToForget(machines);
          yield* exclusive(forgetPerson(subject));
        }),
      );
    },
  );

  /**
   * Keeps the name a colleague goes by, and the person the answering machine says it belongs to.
   * Callers hold `exclusive`.
   */
  const applyName = Effect.fn("ColleaguesFork.applyName")(function* (
    subject: string,
    { name, person, subject: theirSubject }: ColleagueNameFork,
    answering: ColleagueRow | undefined,
    // Only a reply to this server's own call says which subject that machine holds it under.
    told: boolean,
  ) {
    const rows = yield* rowsOf(subject);
    const renamed = name !== undefined && rows.some((row) => row.name !== name);
    const machine = person === undefined || answering?.person_id === person ? undefined : answering;
    if (renamed) {
      yield* sql`UPDATE fork_colleagues SET name = ${name} WHERE subject = ${subject}`.pipe(
        Effect.mapError(
          (cause) =>
            new ColleagueStorageErrorFork({ operation: "rename-colleague", subject, cause }),
        ),
      );
      yield* shares.rename(subject, name);
    }
    if (machine !== undefined) {
      // Only while that machine's row still holds the same grant: a save since replaced it.
      yield* sql`UPDATE fork_colleagues SET person_id = ${person}
        WHERE environment_id = ${machine.environment_id} AND secret_name = ${machine.secret_name}`.pipe(
        storage({ environmentId: machine.environment_id }),
      );
    }
    // Rows saved before `their_subject` was kept learn it here.
    const learned =
      told &&
      answering !== undefined &&
      theirSubject !== undefined &&
      answering.their_subject !== theirSubject;
    if (learned) {
      yield* sql`UPDATE fork_colleagues SET their_subject = ${theirSubject}
        WHERE environment_id = ${answering.environment_id}
          AND secret_name = ${answering.secret_name}`.pipe(
        storage({ environmentId: answering.environment_id }),
      );
    }
    if (renamed || machine !== undefined || learned) {
      yield* reload({ operation: "rename-colleague", subject });
    }
  });

  /** Only the answering machine's row: its siblings keep theirs. An absent login unlinks it. */
  const applyLogin = Effect.fn("ColleaguesFork.applyLogin")(function* (
    machine: ColleagueRow,
    login: string | undefined,
  ) {
    const githubLogin = login ?? null;
    if (machine.github_login === githubLogin) return;
    const { subject, environment_id: environmentId } = machine;
    yield* sql`UPDATE fork_colleagues SET github_login = ${githubLogin}
      WHERE environment_id = ${environmentId}`.pipe(
      Effect.mapError(
        (cause) =>
          new ColleagueStorageErrorFork({
            operation: "link-colleague-github",
            subject,
            environmentId,
            cause,
          }),
      ),
    );
    yield* reload({ operation: "link-colleague-github", subject });
  });
  /** `isAnswering` picks the machine that answered among the subject's rows; it returns that row. */
  const applyAnswer = Effect.fn("ColleaguesFork.applyAnswer")(function* (
    subject: string,
    answer: ColleagueNameFork,
    isAnswering: (row: ColleagueRow) => boolean,
    told = false,
  ) {
    const answering = (yield* rowsOf(subject)).find(isAnswering);
    yield* applyName(subject, answer, answering, told);
    const machine = (yield* rowsOf(subject)).find(isAnswering);
    if (machine !== undefined) yield* applyLogin(machine, answer.githubLogin);
    return machine;
  }, exclusive);

  const ownName = Effect.all([shares.hostName, ownLogin.current]).pipe(
    Effect.mapError(
      (cause) => new ColleagueStorageErrorFork({ operation: "read-own-github", cause }),
    ),
    Effect.zip(person),
    Effect.map(([[name, githubLogin], person]): ColleagueNameFork => ({
      ...(name === undefined ? {} : { name }),
      ...(githubLogin === undefined ? {} : { githubLogin }),
      person,
    })),
  );
  const heard = yield* PubSub.unbounded<void>();
  const exchangeName: ColleaguesFork["Service"]["exchangeName"] = Effect.fn(
    "ColleaguesFork.exchangeName",
  )(function* ({ subject, sessionId }, input) {
    const caller = yield* applyAnswer(subject, input, (row) => row.grant_session_id === sessionId);
    if (caller !== undefined) yield* PubSub.publish(heard, undefined);
    return { ...(yield* ownName), subject };
  });

  // Each start and each change of this owner's name tells every saved colleague, whose answer
  // brings their current name back. One offline then hears it when either side starts again, or
  // when their app next connects here.
  const tellName = Effect.fn("ColleaguesFork.tellName")(function* (subject?: string) {
    const name = yield* ownName;
    const rows = yield* SubscriptionRef.get(ref);
    yield* Effect.forEach(
      subject === undefined ? rows : rows.filter((row) => row.subject === subject),
      (row) =>
        callRemote(row, COLLEAGUE_NAME_ROUTE_FORK, name).pipe(
          Effect.flatMap(decodeFrom(row, ColleagueNameFork)),
          // The reply too, so a stalled body never holds the tell lock.
          Effect.timeout(REMOTE_TIMEOUT),
          Effect.flatMap((answer) =>
            applyAnswer(
              row.subject,
              answer,
              (saved) => saved.environment_id === row.environment_id,
              true,
            ),
          ),
          Effect.ignore,
        ),
      { concurrency: "unbounded", discard: true },
    );
  });
  // One tell at a time, each reading the name as it starts, so an older name never lands last.
  const telling = (yield* Semaphore.make(1)).withPermits(1);
  const tellOwnName = (subject?: string) =>
    telling(tellName(subject)).pipe(
      // Telling nothing beats telling no login, which unlinks their picture of this owner.
      Effect.ignore({ log: true }),
    );
  // A colleague fault never stops the server: it logs, and the next sweep retries.
  const logged = (stage: string) => (work: Effect.Effect<void, ColleagueStorageErrorFork>) =>
    work.pipe(
      Effect.catchTags({
        ColleagueStorageErrorFork: (error) =>
          Effect.logError(`Colleagues could not ${stage}`, Cause.fail(error)).pipe(
            Effect.annotateLogs({ errorTag: error._tag }),
          ),
      }),
    );
  /** A removal recorded, or a drop begun, that a restart or a fault cut short. */
  const finishRemovals = Effect.fn("ColleaguesFork.finishRemovals")(function* () {
    const unfinished = yield* sql<{ readonly subject: string }>`
      SELECT DISTINCT subject FROM fork_colleagues
      WHERE subject IN (SELECT subject FROM fork_colleague_removals)
    `.pipe(storage({}));
    // Recorded again first: a restart between the person's record and their machines' keeps those
    // machines from coming back through another of mine.
    yield* Effect.forEach(unfinished, ({ subject }) =>
      recordRemoval(subject, []).pipe(
        Effect.andThen(forgetPerson(subject)),
        logged("finish a removal"),
      ),
    );
  });
  // Only local facts delete. Runs before anyone is served, on each session removal, and on a timer,
  // so a failed run retries and an idle server still ends abandoned grants. The timer also probes
  // each machine, so one revoked there, or back from offline, drops though nothing here calls it.
  const sweep = exclusive(
    Effect.andThen(
      finishRemovals().pipe(logged("finish removals")),
      forgetLapsed().pipe(logged("drop lapsed machines")),
    ),
  );
  yield* sweep;
  const probeAll = SubscriptionRef.get(ref).pipe(
    Effect.flatMap((rows) =>
      Effect.forEach(rows, (row) => dropIfRefused(row).pipe(Effect.ignore({ log: true })), {
        concurrency: "unbounded",
        discard: true,
      }),
    ),
  );
  yield* Effect.sleep(SWEEP_INTERVAL).pipe(
    Effect.andThen(sweep),
    Effect.andThen(probeAll),
    Effect.forever,
    Effect.forkScoped,
  );
  const ownChanges = Stream.merge(
    Stream.merge(yield* shares.hostNameChanges, yield* ownLogin.changes),
    Stream.drop(SubscriptionRef.changes(personRef), 1),
  );
  yield* Stream.concat(Stream.make(undefined), ownChanges).pipe(
    Stream.runForEach(() => tellOwnName()),
    Effect.forkScoped({ startImmediately: true }),
  );
  const stampLastSeen = Effect.fn("ColleaguesFork.stampLastSeen")(function* (subject: string) {
    const lastSeenAt = DateTime.formatIso(yield* DateTime.now);
    const stamped = yield* sql`
      UPDATE fork_colleagues SET last_seen_at = ${lastSeenAt} WHERE subject = ${subject}
      RETURNING subject
    `.pipe(storage({ subject }));
    if (stamped.length === 0) return;
    // A time alone changes no team access, so only the rows publish.
    yield* SubscriptionRef.set(ref, yield* readRows.pipe(storage({ subject })));
  }, exclusive);
  // Other upserts also carry `connected: false`; only a connected session closing is a last seen.
  const connectedSessions = new Set<string>();
  // A removed session can lapse a colleague. This side keeps no live link to a colleague, so their
  // app connecting is the sign they are back.
  yield* sessionChanges.pipe(
    Stream.runForEach((change) => {
      if (change.type === "clientRemoved") {
        connectedSessions.delete(change.sessionId);
        return sweep;
      }
      const { sessionId, subject, connected } = change.clientSession;
      if (!isCollaboratorSubject(subject)) return Effect.void;
      if (connected) {
        connectedSessions.add(sessionId);
        // Forked, so a slow colleague never holds up the lapse check.
        return Effect.forkChild(tellOwnName(subject));
      }
      if (!connectedSessions.delete(sessionId)) return Effect.void;
      return stampLastSeen(subject).pipe(Effect.ignore({ log: true }));
    }),
    Effect.forkScoped({ startImmediately: true }),
  );

  const saved = SubscriptionRef.get(ref).pipe(
    Effect.filterOrFail(
      (rows) => rows.length > 0,
      () => new ColleagueNoneSavedErrorFork(),
    ),
  );
  /** Every saved colleague with that name: two people can share one. */
  const named = Effect.fn("ColleaguesFork.named")(function* (name: string) {
    const rows = yield* saved;
    const found = rows.filter((row) => fold(row.name) === fold(name));
    if (found.length > 0) return found;
    return yield* new ColleagueUnknownNameErrorFork({
      asked: name,
      saved: rows.map((row) => row.name),
    });
  });

  const threadsOf: ColleaguesFork["Service"]["threadsOf"] = Effect.fn("ColleaguesFork.threadsOf")(
    function* ({ colleague, query }) {
      const remote = (row: ColleagueRow) =>
        callRemote(row, COLLEAGUE_THREADS_ROUTE_FORK, query === undefined ? {} : { query }).pipe(
          Effect.flatMap(decodeFrom(row, ColleagueThreadsResultFork)),
          Effect.map(({ threads }) => ({ name: row.name, threads })),
          // One machine offline leaves the others readable.
          Effect.catch((error) => Effect.succeed({ name: row.name, error: error.message })),
        );
      const rows = colleague === undefined ? yield* saved : yield* named(colleague);
      return { colleagues: yield* Effect.forEach(rows, remote, { concurrency: "unbounded" }) };
    },
  );

  /** The thread and the saved colleague whose server lets this side read it. */
  // Untraced: only threadOf and queueFromAgent call it, and their spans cover it.
  const holderOf = Effect.fnUntraced(function* ({
    colleague,
    ...input
  }: ColleagueThreadOfInputFork) {
    const { threadId } = input;
    // Their server answers 404 for any thread it will not let this side read.
    const read = (row: ColleagueRow) =>
      callRemote(row, COLLEAGUE_THREAD_ROUTE_FORK, input).pipe(
        Effect.catchTags({
          ColleagueRemoteErrorFork: (error) =>
            Effect.fail(
              error.status === 404
                ? new ColleagueThreadRefusedErrorFork({ colleague: row.name, threadId })
                : error,
            ),
        }),
        Effect.flatMap(decodeFrom(row, ColleagueThreadResultFork)),
      );
    // Thread ids are unique, so of two colleagues with one name only the holder answers.
    let failure: Effect.Error<ReturnType<typeof read>> = new ColleagueThreadRefusedErrorFork({
      colleague,
      threadId,
    });
    for (const row of yield* named(colleague)) {
      const answer = yield* Effect.result(read(row));
      if (Result.isSuccess(answer)) return { row, thread: answer.success };
      // An offline or revoked namesake may hold the thread, so its reason beats a refusal.
      if (failure._tag === "ColleagueThreadRefusedErrorFork") failure = answer.failure;
    }
    return yield* failure;
  });

  const threadOf: ColleaguesFork["Service"]["threadOf"] = Effect.fn("ColleaguesFork.threadOf")(
    function* (input) {
      return (yield* holderOf(input)).thread;
    },
  );

  const queueMessage: ColleaguesFork["Service"]["queueMessage"] = Effect.fn(
    "ColleaguesFork.queueMessage",
  )(function* (input, agent = false) {
    const rows = yield* SubscriptionRef.get(ref);
    if (!rows.some((row) => row.environment_id === input.environmentId)) {
      return yield* new ColleagueMissingErrorFork({ subject: input.environmentId });
    }
    yield* outbox.queue(input, agent);
  }, exclusive);

  // Their server reports the user's own send access; the user's app sends only with it.
  const queueFromAgent: ColleaguesFork["Service"]["queueFromAgent"] = Effect.fn(
    "ColleaguesFork.queueFromAgent",
  )(function* ({ colleague, threadId, text }) {
    const { row, thread } = yield* holderOf({ colleague, threadId });
    if (thread.access === undefined) {
      return yield* new ColleagueOutdatedErrorFork({ colleague: row.name });
    }
    if (thread.access === null) {
      return yield* new ColleagueThreadReadOnlyErrorFork({ colleague: row.name });
    }
    yield* queueMessage(
      { environmentId: EnvironmentId.make(row.environment_id), threadId, text },
      true,
    );
    return { colleague: row.name };
  });

  const shareThread: ColleaguesFork["Service"]["shareThread"] = Effect.fn(
    "ColleaguesFork.shareThread",
  )(function* (input) {
    const [row] = yield* rowsOf(input.subject);
    yield* shares.shareWith({
      threadId: input.threadId,
      subject: row.subject,
      name: shares.nameOf(row.subject) ?? row.name,
      access: input.access,
    });
  });

  const adoptPerson: ColleaguesFork["Service"]["adoptPerson"] = Effect.fn(
    "ColleaguesFork.adoptPerson",
  )(function* (other) {
    if (other >= (yield* person)) return;
    yield* sql`UPDATE fork_person SET person_id = ${other} WHERE id = 1`.pipe(storage({}));
    yield* SubscriptionRef.set(personRef, other);
  });

  const machines = SubscriptionRef.get(ref).pipe(
    Effect.map((rows) =>
      rows.map((row): ColleagueMachineFork => ({
        subject: row.subject,
        name: row.name,
        environmentId: EnvironmentId.make(row.environment_id),
        savedAt: IsoDateTime.make(row.saved_at),
        ...(row.their_subject === null ? {} : { theirSubject: row.their_subject }),
      })),
    ),
  );

  const probe: ColleaguesFork["Service"]["probe"] = Effect.fn("ColleaguesFork.probe")(function* ({
    subject,
    sessionId,
  }) {
    if (!isCollaboratorSubject(subject)) return yield* new ColleagueNotInvitedErrorFork();
    return { environmentId: yield* selfId, subject, recipient: joining.get(sessionId) ?? null };
  });

  /** Whether the grant's token answers at its address as that machine, under that subject. */
  const probeGrant = Effect.fn("ColleaguesFork.probeGrant")(function* (grant: ColleagueGrantFork) {
    const url = yield* grantOrigin(grant.url);
    const answer = yield* httpClient
      .execute(
        HttpClientRequest.post(`${url}${COLLEAGUE_PROBE_ROUTE_FORK}`).pipe(
          HttpClientRequest.bearerToken(Redacted.value(grant.token)),
        ),
      )
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(ColleagueProbeAnswerFork)),
        Effect.timeout(REMOTE_TIMEOUT),
        Effect.mapError(
          (cause) =>
            new ColleagueProbeFailedErrorFork({ environmentId: grant.environmentId, cause }),
        ),
      );
    if (
      answer.environmentId !== grant.environmentId ||
      answer.subject !== grant.subject ||
      // Else a token that machine gave anyone else, as another of its colleagues, would pass.
      answer.recipient !== (yield* selfId)
    ) {
      yield* Effect.logWarning("A vouched colleague machine failed its probe").pipe(
        Effect.annotateLogs({ environmentId: grant.environmentId }),
      );
      return yield* new ColleagueNotInvitedErrorFork();
    }
  });

  const addMachine: ColleaguesFork["Service"]["addMachine"] = Effect.fn(
    "ColleaguesFork.addMachine",
  )(function* (caller, { grant }) {
    // Only a saved machine's own grant vouches, never a client's session of the same subject.
    const voucher = (yield* SubscriptionRef.get(ref)).find(
      (row) => row.subject === caller.subject && row.grant_session_id === caller.sessionId,
    );
    if (voucher === undefined) return yield* new ColleagueNotInvitedErrorFork();
    const scopes = COLLABORATOR_SCOPES.filter((scope) => caller.scopes.includes(scope));
    if (scopes.length === 0) return yield* new ColleagueNoScopeErrorFork();
    // Any server can answer the probe with any id, so a machine saved here is probed, and kept,
    // only at the address saved for it; else a vouch could take another person's machine.
    const savedUrl = (rows: ReadonlyArray<ColleagueRow>) =>
      rows.find((row) => row.environment_id === grant.environmentId)?.url;
    const url = savedUrl(yield* SubscriptionRef.get(ref)) ?? grant.url;
    const vouched = { ...grant, url };
    yield* probeGrant(vouched);
    const { base } = yield* shares.publicBaseUrl(undefined);
    return yield* exclusive(
      Effect.gen(function* () {
        const rows = yield* SubscriptionRef.get(ref);
        // The voucher replaced since it was looked up no longer vouches.
        if (!rows.some((row) => row.secret_name === voucher.secret_name)) {
          return yield* new ColleagueNotInvitedErrorFork();
        }
        const held = rows.find((row) => row.environment_id === grant.environmentId);
        if ((savedUrl(rows) ?? grant.url) !== url) return yield* new ColleagueNotInvitedErrorFork();
        // A machine removed here comes back only through a machine invited again since.
        if (yield* removedMachine(grant.environmentId, voucher.saved_at)) {
          return yield* new ColleagueNotInvitedErrorFork();
        }
        const issued = yield* issueGrant(voucher.subject, voucher.name, base, scopes);
        // Whole, as in `join`: no cut revokes the grant of a row already saved.
        yield* Effect.uninterruptible(
          store(voucher.subject, voucher.name, vouched, issued.sessionId, {
            join: { savedAt: held?.saved_at, voucher: caller.sessionId },
          }).pipe(Effect.onError(() => revoke(issued.sessionId))),
        );
        return issued.grant;
      }),
    );
  });

  const vouch: ColleaguesFork["Service"]["vouch"] = Effect.fn("ColleaguesFork.vouch")(
    function* (environmentId, grant) {
      const row = (yield* SubscriptionRef.get(ref)).find(
        (candidate) => candidate.environment_id === environmentId,
      );
      if (row === undefined)
        return yield* new ColleagueMissingErrorFork({ subject: environmentId });
      const response = yield* callRemote(row, COLLEAGUE_ADD_MACHINE_ROUTE_FORK, {
        grant: encodeGrant(grant),
      });
      const theirs = yield* decodeFrom(row, ColleagueGrantFork)(response);
      if (theirs.environmentId !== row.environment_id) {
        return yield* new ColleagueUnknownShapeErrorFork({
          colleague: row.name,
          cause: "grant for another machine",
        });
      }
      // Their server may sit behind a proxy and guess its address; this one already reaches it.
      return { ...theirs, url: row.url };
    },
  );

  // The grant each running join minted, by session, for the machine it goes to.
  const joining = new Map<string, EnvironmentId>();

  /**
   * The subject a joined machine goes under here: my other machine's, while nothing here holds it
   * for anyone that machine does not. A machine saved here already moves only to a smaller
   * subject, so two of my machines never swap it back and forth.
   */
  const subjectFor = Effect.fn("ColleaguesFork.subjectFor")(function* (
    seen: ColleagueMachineFork,
    peers: ReadonlyArray<ColleagueMachineFork>,
  ) {
    const rows = yield* SubscriptionRef.get(ref);
    const here = rows.find((row) => row.environment_id === seen.environmentId);
    if (here !== undefined && here.subject <= seen.subject) return here.subject;
    // A machine removed here never comes back through another of mine, under any subject. Another
    // machine's label names no one here: a removed one only makes `freshSubject` pick another.
    if (yield* removedMachine(seen.environmentId, seen.savedAt)) {
      if (here !== undefined) return here.subject;
      return yield* new ColleagueNotInvitedErrorFork();
    }
    const proven = new Set(
      peers
        .filter((peer) => peer.subject === seen.subject)
        .map((peer): string => peer.environmentId),
    );
    const holders = rows.filter((row) => row.subject === seen.subject);
    if (holders.length > 0 && holders.every((row) => proven.has(row.environment_id))) {
      return seen.subject;
    }
    const fresh = yield* freshSubject(seen.name, seen.environmentId, seen.subject);
    return here === undefined || fresh === seen.subject ? fresh : here.subject;
  });

  const join = Effect.fn("ColleaguesFork.join")(function* <E>(
    seen: ColleagueMachineFork,
    peers: ReadonlyArray<ColleagueMachineFork>,
    ask: (grant: ColleagueGrantFork) => Effect.Effect<ColleagueGrantFork, E>,
    linkBaseUrl: string | undefined,
  ) {
    // The subjects that colleague holds this machine and my other one under.
    const other = seen.theirSubject ?? null;
    const placed = (rows: ReadonlyArray<ColleagueRow>) => {
      const here = rows.find((row) => row.environment_id === seen.environmentId);
      const there = here?.their_subject ?? null;
      const known = there !== null && other !== null;
      // That colleague saved this machine and mine apart: the larger subject there joins the
      // smaller. A vouch moves this machine there to mine's subject, so a relabel here never takes
      // the larger one: it waits until my other machine joins the smaller subject there.
      return { here, apartThere: known && other < there, largerThere: known && other > there };
    };
    // Unless that colleague ended the subject this machine's grant names, as a removal while it was
    // offline does: a fresh invite on my other machine then carries it back. Any refusal counts, as
    // this only rejoins; probed before the lock, which no call holds.
    const before = placed(yield* SubscriptionRef.get(ref));
    const ended =
      before.largerThere &&
      before.here !== undefined &&
      (yield* refusalThere(before.here)) !== undefined;
    // The subject to join under, or none when this machine already stands as it should.
    const pick = Effect.gen(function* () {
      const subject = yield* subjectFor(seen, peers);
      const { here, apartThere, largerThere } = placed(yield* SubscriptionRef.get(ref));
      const same = (here?.subject === subject && !apartThere) || largerThere;
      return same && !(ended && here?.secret_name === before.here?.secret_name)
        ? undefined
        : subject;
    });
    // A look before the lock, so finding the address (which may ask cloudflared) never holds it.
    if ((yield* pick) === undefined) return;
    const { base } = yield* shares.publicBaseUrl(linkBaseUrl);
    // Picked again under the lock. `joining` lists the grant for their probe until this scope
    // closes; the listing and its finalizer come together, so no interrupt leaves it listed.
    yield* Effect.scoped(
      Effect.gen(function* () {
        const picked = yield* exclusive(
          Effect.gen(function* () {
            const subject = yield* pick;
            if (subject === undefined) return undefined;
            const issued = yield* issueGrant(subject, seen.name, base);
            yield* Effect.acquireRelease(
              Effect.sync(() => joining.set(issued.sessionId, seen.environmentId)),
              () => Effect.sync(() => joining.delete(issued.sessionId)),
            );
            return { subject, issued };
          }),
        );
        if (picked === undefined) return;
        const { subject, issued } = picked;
        // The ask and the wait for the lock can be cut; the save cannot, and a saved row keeps its
        // grant, or the sweep would read it as a revoke.
        let saved = false;
        yield* ask(issued.grant).pipe(
          Effect.filterOrFail(
            (grant) => grant.environmentId === seen.environmentId,
            () => new ColleagueOwnGrantErrorFork(),
          ),
          Effect.flatMap((theirs) =>
            exclusive(
              Effect.uninterruptible(
                store(subject, seen.name, theirs, issued.sessionId, {
                  join: { savedAt: seen.savedAt },
                }).pipe(Effect.andThen(Effect.sync(() => (saved = true)))),
              ),
            ),
          ),
          Effect.onError(() => (saved ? Effect.void : revoke(issued.sessionId))),
        );
      }),
    );
  });

  return ColleaguesFork.of({
    person,
    adoptPerson,
    machines,
    probe,
    removedHere,
    addMachine,
    vouch,
    join,
    outbox: outbox.changes,
    queueMessage,
    unqueueMessage: outbox.unqueue,
    claimMessage: outbox.claim,
    invite,
    save,
    connect,
    list,
    changes,
    guestShares,
    threadShares,
    shareThread,
    pairClient,
    remove,
    issueClientPairing,
    forget,
    exchangeName,
    heard: Stream.fromPubSub(heard),
    threadsOf,
    threadOf,
    queueFromAgent,
  });
});

/** Carries the share service and the host's thread reads, so the server provides all from one place. */
export const layer = Layer.merge(
  Layer.effect(ColleaguesFork, make),
  ColleagueThreadReads.layer,
).pipe(
  Layer.provideMerge(
    CollaboratorShares.layer.pipe(
      Layer.provide(Layer.merge(CommandReceiptStore.layer, RuntimeLayer.layerEventSink)),
    ),
  ),
);
