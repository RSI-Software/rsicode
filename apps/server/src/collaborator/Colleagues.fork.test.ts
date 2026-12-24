import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  AuthOrchestrationReadScope,
  type AuthEnvironmentScope,
  AuthOrchestrationOperateScope,
} from "@t3tools/contracts/auth";
import { AuthSessionId, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ChatAttachment, ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import {
  COLLABORATOR_SCOPES,
  COLLEAGUE_ADD_MACHINE_ROUTE_FORK,
  COLLEAGUE_FORGET_ROUTE_FORK,
  COLLEAGUE_INVITE_LINK_PARAM,
  COLLEAGUE_NAME_ROUTE_FORK,
  COLLEAGUE_PAIR_CLIENT_ROUTE_FORK,
  COLLEAGUE_PROBE_ROUTE_FORK,
  COLLEAGUE_REFUSED_HEADER_FORK,
  ColleagueAddMachineInputFork,
  type ColleagueErrorFork,
  ColleagueGrantFork,
} from "@t3tools/contracts/collaborator.fork";
import { COLLEAGUE_THREAD_ROUTE_FORK } from "@t3tools/contracts/colleagueThreads.fork";
import type {
  OrchestrationV2ShellStreamItem,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Cause from "effect/Cause";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { createPendingAttachmentId, resolveAttachmentPath } from "../attachmentStore.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadSearch from "../orchestration-v2/ThreadSearch.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as CollaboratorShares from "./CollaboratorShares.fork.ts";
import * as Colleagues from "./Colleagues.fork.ts";

const now = DateTime.makeUnsafe("2026-11-25T00:00:00.000Z");
const instanceId = ProviderInstanceId.make("codex");
const threadShell = (id: string): OrchestrationV2ThreadShell => ({
  id: ThreadId.make(id),
  projectId: ProjectId.make(`p-${id}`),
  title: `Thread ${id}`,
  providerInstanceId: instanceId,
  modelSelection: { instanceId, model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: { rootThreadId: ThreadId.make(id), parentThreadId: null, relationshipToParent: null },
  forkedFrom: null,
  createdBy: "user",
  creationSource: "web",
  latestRunId: null,
  activeRunId: null,
  status: "idle",
  pendingRuntimeRequest: null,
  latestVisibleMessage: null,
  latestUserMessageAt: null,
  hasActionableProposedPlan: false,
  itemCount: 0,
  visibleItemCount: 0,
  createdAt: now,
  updatedAt: now,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
});

/** One in-process T3 server: its auth state, and the services under test. */
interface Server {
  readonly origin: string;
  readonly environmentId: EnvironmentId;
  readonly sessions: Map<
    string,
    {
      readonly sessionId: string;
      readonly subject: string;
      readonly scopes?: ReadonlyArray<AuthEnvironmentScope> | undefined;
      readonly label?: string | undefined;
      readonly issuedAt?: DateTime.Utc | undefined;
    }
  >;
  readonly links: Array<{
    readonly id: string;
    readonly subject: string;
    readonly label: string | undefined;
    readonly scopes: unknown;
  }>;
  readonly secrets: Map<string, Uint8Array>;
  /** Runs before each pairing code is recorded; a test holds it to interleave another call. */
  pairingGate: Effect.Effect<void>;
  /**
   * Runs before each secret write or removal; a test holds it to stop a save just before it
   * commits, or breaks a drop between its delete and its reload.
   */
  secretGate: Effect.Effect<void>;
  /** Runs before each session revoke; a test fails it to break the auth store. */
  revokeGate: Effect.Effect<void, EnvironmentAuth.ServerAuthSessionRevocationError>;
  /** Runs before each session list, on every build too; a test fails it to break the auth store. */
  readonly listGate: { current: Effect.Effect<void, EnvironmentAuth.ServerAuthSessionsListError> };
  /** Revokes a session as Settings → Connections does, announcing it. */
  readonly revoke: (sessionId: string) => Effect.Effect<void>;
  /** Announces an app of this subject connecting, as its websocket opening does. */
  readonly appConnects: (subject: string) => Effect.Effect<void>;
  /** Saves a display name in Settings → Sharing & access. */
  readonly goBy: (name: string) => Effect.Effect<void>;
  /** Links a GitHub login in Settings → Sharing & access; an empty one unlinks it. */
  readonly linkGitHub: (login: string) => Effect.Effect<void>;
  /** Takes one per colleague's name this server has heard and answered. */
  readonly heardNames: Queue.Queue<void>;
  /** Takes one per vouched machine this server has answered, kept or refused. */
  readonly vouchesAnswered: Queue.Queue<void>;
  /** The service answering this server's routes; a test swaps in a restarted one. */
  colleagues: Colleagues.ColleaguesFork["Service"];
  readonly shares: CollaboratorShares.CollaboratorSharesFork["Service"];
  /** Where uploads and waiting messages' files land; a restart keeps it. */
  readonly attachmentsDir: string;
  /** This server's database, for a test that breaks a statement. */
  readonly sql: SqlClient.SqlClient;
  /** The colleague service as a restarted server builds it, over the same database. */
  readonly restarted: Effect.Effect<Colleagues.ColleaguesFork["Service"], never, Scope.Scope>;
}

const decodeAddMachine = Schema.decodeUnknownSync(ColleagueAddMachineInputFork);
const encodeGrant = Schema.encodeSync(ColleagueGrantFork);

/** The servers that answer, by origin; deleting one takes it off the network. */
const network = new Map<string, Server>();
/** Each colleague call made, as `origin path`. */
const calls: Array<string> = [];
/** Origins whose thread-read route answers no reason: an empty 404, or a body cut off. */
const threadReadsMissing = new Map<string, () => Response>();
const routeMissing = () => new Response(null, { status: 404 });
/** Origins behind a proxy that denies every colleague call, probe too, with this bare status. */
const proxyRefuses = new Map<string, number>();
/** Origins on a server from before the removal marker: its 401 carries none. */
const olderServers = new Set<string>();
const bodyCutOff = () =>
  new Response(new ReadableStream({ start: (stream) => stream.error(new Error("reset")) }), {
    status: 404,
  });
/** Takes each colleague call that found no server, as `origin path`; each `servers` makes it anew. */
let unanswered: Queue.Queue<string>;

const json = (request: Parameters<typeof HttpClientResponse.fromWeb>[0], response: Response) =>
  Effect.succeed(HttpClientResponse.fromWeb(request, response));

// Delivers a colleague call to the server at its origin, as its HTTP route would.
const networkClient = HttpClient.make((request) => {
  const url = new URL(request.url);
  calls.push(`${url.origin} ${url.pathname}`);
  const server = network.get(url.origin);
  if (server === undefined) {
    // A new link's tunnel probe lands here too, and is no colleague's call. A proxy answers 502.
    return Queue.offer(unanswered, `${url.origin} ${url.pathname}`).pipe(
      Effect.when(Effect.succeed(url.pathname.startsWith("/api/fork/colleague/"))),
      Effect.andThen(json(request, new Response(null, { status: 502 }))),
    );
  }
  if (url.pathname === "/.well-known/t3/environment") {
    return json(request, Response.json({ environmentId: server.environmentId }));
  }
  const denied = proxyRefuses.get(url.origin);
  if (denied !== undefined) return json(request, new Response(null, { status: denied }));
  const token = request.headers.authorization?.replace(/^Bearer /, "") ?? "";
  const session = server.sessions.get(token);
  if (session === undefined) {
    const named: string | undefined = bodyOf(request).environmentId;
    const removed =
      url.pathname === COLLEAGUE_PROBE_ROUTE_FORK &&
      named !== undefined &&
      !olderServers.has(url.origin)
        ? server.colleagues.removedHere(named)
        : Effect.succeed(false);
    return removed.pipe(
      Effect.orElseSucceed(() => false),
      Effect.map(
        (yes) =>
          new Response(null, {
            status: 401,
            headers: yes ? { [COLLEAGUE_REFUSED_HEADER_FORK]: "removed" } : {},
          }),
      ),
      Effect.flatMap((response) => json(request, response)),
    );
  }
  // Their read route refuses with a reason; this harness shares no thread to read.
  if (url.pathname === COLLEAGUE_THREAD_ROUTE_FORK) {
    const answer = threadReadsMissing.get(url.origin);
    if (answer !== undefined) return json(request, answer());
    return json(request, Response.json({ error: "Not shared." }, { status: 404 }));
  }
  const answer: Effect.Effect<
    object | undefined,
    ColleagueErrorFork | Colleagues.ColleagueProbeFailedErrorFork
  > =
    url.pathname === COLLEAGUE_PAIR_CLIENT_ROUTE_FORK
      ? server.colleagues.issueClientPairing({
          ...session,
          scopes: session.scopes ?? COLLABORATOR_SCOPES,
        })
      : url.pathname === COLLEAGUE_FORGET_ROUTE_FORK
        ? server.colleagues.forget(session).pipe(Effect.as({}))
        : url.pathname === COLLEAGUE_NAME_ROUTE_FORK
          ? server.colleagues
              .exchangeName(session, bodyOf(request))
              .pipe(Effect.tap(() => Queue.offer(server.heardNames, undefined)))
          : url.pathname === COLLEAGUE_PROBE_ROUTE_FORK
            ? server.colleagues.probe(session)
            : url.pathname === COLLEAGUE_ADD_MACHINE_ROUTE_FORK
              ? server.colleagues
                  .addMachine(
                    { ...session, scopes: session.scopes ?? COLLABORATOR_SCOPES },
                    decodeAddMachine(bodyOf(request)),
                  )
                  .pipe(
                    Effect.map(encodeGrant),
                    Effect.ensuring(Queue.offer(server.vouchesAnswered, undefined)),
                  )
              : Effect.undefined;
  return answer.pipe(
    Effect.map((body) =>
      body === undefined ? new Response(null, { status: 404 }) : Response.json(body),
    ),
    Effect.orElseSucceed(() => new Response(null, { status: 403 })),
    Effect.flatMap((response) => json(request, response)),
  );
});

const bodyOf = (request: Parameters<typeof HttpClientResponse.fromWeb>[0]) =>
  request.body._tag === "Uint8Array" ? JSON.parse(new TextDecoder().decode(request.body.body)) : {};

const makeServer = Effect.fn("makeServer")(function* (name: string, port: number) {
  const environmentId = EnvironmentId.make(`env-${name}`);
  const sessions: Server["sessions"] = new Map();
  const links: Server["links"] = [];
  const secrets: Server["secrets"] = new Map();
  let issued = 0;
  const listGate: Server["listGate"] = { current: Effect.void };
  const sessionChanges = yield* Queue.unbounded<SessionStore.SessionCredentialChange>();
  const dropSession = (sessionId: string) =>
    Effect.sync(() => {
      for (const [token, session] of sessions) {
        if (session.sessionId === sessionId) sessions.delete(token);
      }
    }).pipe(
      Effect.andThen(
        Queue.offer(sessionChanges, {
          type: "clientRemoved",
          sessionId: AuthSessionId.make(sessionId),
        }),
      ),
    );
  const auth = Layer.mock(EnvironmentAuth.EnvironmentAuth)({
    issueSession: (input) =>
      Effect.map(DateTime.now, (issuedAt) => {
        const token = `${name}-token-${++issued}`;
        const sessionId = `${name}-session-${issued}`;
        sessions.set(token, {
          sessionId,
          subject: input!.subject!,
          scopes: input!.scopes,
          label: input!.label,
          issuedAt,
        });
        return { token, sessionId } as never;
      }),
    listSessions: () =>
      Effect.suspend(() => listGate.current).pipe(
        Effect.andThen(
          Effect.sync(
            () =>
              [...sessions.values()].map(({ label, issuedAt, ...session }) => ({
                ...session,
                client: { label, deviceType: label === undefined ? "unknown" : "bot" },
                issuedAt: issuedAt ?? now,
              })) as never,
          ),
        ),
      ),
    revokeSession: (sessionId) =>
      Effect.suspend(() => server.revokeGate).pipe(
        Effect.andThen(dropSession(sessionId)),
        Effect.as(true),
      ),
    createPairingLink: (input) =>
      Effect.suspend(() => server.pairingGate).pipe(
        Effect.map(() => {
          links.push({
            id: `${name}-link-${++issued}`,
            subject: input!.subject!,
            label: input!.label,
            scopes: input!.scopes,
          });
          return { credential: `${name}-pairing-${issued}`, expiresAt: now } as never;
        }),
      ),
    listPairingLinks: () => Effect.succeed(links as never),
    revokePairingLink: (id) =>
      Effect.sync(() => {
        links.splice(
          links.findIndex((link) => link.id === id),
          1,
        );
        return true;
      }),
  });
  const sessionStore = Layer.mock(SessionStore.SessionStore)({
    cookieName: "unused",
    legacyCookieName: undefined,
    streamChanges: Stream.fromQueue(sessionChanges),
  });
  const secretStore = Layer.mock(ServerSecretStore.ServerSecretStore)({
    get: (key) => Effect.succeed(Option.fromNullishOr(secrets.get(key))),
    set: (key, value) =>
      Effect.suspend(() => server.secretGate).pipe(
        Effect.andThen(Effect.sync(() => void secrets.set(key, value))),
      ),
    remove: (key) =>
      Effect.suspend(() => server.secretGate).pipe(
        Effect.andThen(Effect.sync(() => void secrets.delete(key))),
      ),
  });
  const environment = Layer.mock(ServerEnvironment.ServerEnvironment)({
    getDescriptor: Effect.succeed({ environmentId, label: name } as never),
  });
  const attachmentsDir = yield* Effect.flatMap(FileSystem.FileSystem, (fs) =>
    fs.makeTempDirectoryScoped({ prefix: "t3-colleagues-" }),
  ).pipe(Effect.provide(NodeServices.layer));
  const config = Layer.succeed(ServerConfig.ServerConfig, {
    attachmentsDir,
    host: "127.0.0.1",
    port,
    privateNetworkOnly: false,
    devUrl: undefined,
  } as never as ServerConfig.ServerConfig["Service"]);
  const threads = Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadShell: (threadId) => Effect.succeed(threadShell(threadId)),
  });
  const displayName = yield* Ref.make<string | undefined>(undefined);
  const githubLogin = yield* Ref.make<string | undefined>(undefined);
  const settingsChanged = yield* PubSub.unbounded<ServerSettings>();
  const currentSettings = Effect.all([Ref.get(displayName), Ref.get(githubLogin)]).pipe(
    Effect.map(
      ([name, login]) => ({ displayNameFork: name, githubLoginFork: login }) as ServerSettings,
    ),
  );
  const publishSettings = currentSettings.pipe(
    Effect.flatMap((value) => PubSub.publish(settingsChanged, value)),
  );
  const settings = Layer.mock(ServerSettingsService)({
    getSettings: currentSettings,
    subscribeChanges: PubSub.subscribe(settingsChanged).pipe(Effect.map(Stream.fromSubscription)),
  });
  const database = yield* Layer.build(NodeSqliteClient.layer({ filename: ":memory:" }));
  yield* runMigrations().pipe(Effect.provide(database));
  const build = Layer.build(
    Colleagues.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeedContext(database),
          NodeCrypto.layer,
          auth,
          sessionStore,
          secretStore,
          environment,
          config,
          threads,
          Layer.mock(ProjectStore.ProjectStoreV2)({ getShell: () => Effect.succeedNone }),
          Layer.mock(ThreadSearch.ThreadSearch)({}),
          Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({}),
          DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer)),
          Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({
            eventLogId: "event-log",
            holdsCursor: () => true,
            latestApplicationSequence: Effect.succeed(0),
            streamApplicationEvents: () => Stream.never,
          }),
          // Every owner but Sam, on any machine, gave git the name Jo.
          Layer.mock(GitVcsDriver.GitVcsDriver)({
            execute: () =>
              Effect.succeed({ stdout: name.startsWith("sam") ? "" : "Jo\n" } as never),
          }),
          Layer.succeed(HttpClient.HttpClient, networkClient),
          settings,
        ),
      ),
    ),
  );
  const context = yield* build;
  const server: Server = {
    origin: `http://127.0.0.1:${port}`,
    environmentId,
    sessions,
    links,
    secrets,
    pairingGate: Effect.void,
    secretGate: Effect.void,
    revokeGate: Effect.void,
    listGate,
    revoke: (sessionId) => dropSession(sessionId),
    appConnects: (subject) =>
      Queue.offer(sessionChanges, {
        type: "clientUpserted",
        clientSession: { subject, connected: true } as never,
      }),
    goBy: (name) => Ref.set(displayName, name).pipe(Effect.andThen(publishSettings)),
    linkGitHub: (login) => Ref.set(githubLogin, login).pipe(Effect.andThen(publishSettings)),
    heardNames: yield* Queue.unbounded<void>(),
    vouchesAnswered: yield* Queue.unbounded<void>(),
    colleagues: Context.get(context, Colleagues.ColleaguesFork),
    shares: Context.get(context, CollaboratorShares.CollaboratorSharesFork),
    attachmentsDir,
    sql: Context.get(database, SqlClient.SqlClient),
    restarted: build.pipe(Effect.map((next) => Context.get(next, Colleagues.ColleaguesFork))),
  };
  network.set(server.origin, server);
  return server;
});

/** Sam's app, paired with the host's link: the session its accept steps call the host with. */
const samApp = {
  subject: "colleague:sam",
  sessionId: AuthSessionId.make("sam-app"),
  scopes: COLLABORATOR_SCOPES,
};

/** The colleague invite a link carries; undefined for a plain thread link. */
const inviteOf = (pairingUrl: string) =>
  new URL(pairingUrl).searchParams.get(COLLEAGUE_INVITE_LINK_PARAM) ?? undefined;

const subjectsOf = (server: Server) => [...server.sessions.values()].map(({ subject }) => subject);
/** The grant `server` gave the colleague saved under `subject`, as their server calls with it. */
const grantOf = (server: Server, subject: string) => ({
  subject,
  sessionId: [...server.sessions.values()].find((session) => session.subject === subject)!
    .sessionId,
  scopes: COLLABORATOR_SCOPES,
});
/** The grant `server` gave one saved machine, by the row that keeps it. */
const grantIdOf = (server: Server, environmentId: EnvironmentId) =>
  server.sql<{ readonly id: string }>`
    SELECT grant_session_id AS id FROM fork_colleagues WHERE environment_id = ${environmentId}
  `.pipe(Effect.map((rows) => rows[0]!.id));
/** Waits until `server` lists this many saved machines. */
const listsMachines = (server: Server, count: number) =>
  server.colleagues.changes.pipe(
    Stream.filter((rows) => rows.length === count),
    Stream.runHead,
  );

/**
 * The host shares a thread with Sam through a link; Sam accepts it in their own app, which runs the
 * three accept steps against their own server and the host's, and names the host as its grant does.
 */
const accept = Effect.fn("accept")(function* (
  host: Server,
  sam: Server,
  invite?: string,
  app = samApp,
) {
  const samGrant = yield* sam.colleagues.invite({ environmentId: host.environmentId, name: "Jo" });
  assert.isUndefined(samGrant.name);
  const hostGrant = yield* host.colleagues.save(app, {
    grant: samGrant,
    ...(invite && { invite }),
  });
  const name = hostGrant.name ?? "the host's machine";
  return yield* sam.colleagues.connect({
    subject: samGrant.subject,
    name,
    grant: hostGrant,
    grantId: samGrant.grantId,
  });
});

const servers = Effect.gen(function* () {
  network.clear();
  olderServers.clear();
  calls.length = 0;
  unanswered = yield* Queue.unbounded<string>();
  const host = yield* makeServer("host", 3801);
  const sam = yield* makeServer("sam", 3802);
  yield* host.shares.shareWith({ threadId: "host-thread", subject: samApp.subject, name: "Sam" });
  // The host picked Sam under "Shared before" and ticked "Also save as colleague".
  const { pairingUrl } = yield* host.shares.share({
    threadId: ThreadId.make("host-thread"),
    collaboratorName: "Sam",
    subject: samApp.subject,
    colleague: true,
  });
  // Sam's app paired with the link: a collaborator session on the host.
  host.sessions.set("sam-app", { sessionId: "sam-app", subject: "colleague:sam" });
  return { host, sam, invite: inviteOf(pairingUrl) };
});

const acceptedInvite = Effect.gen(function* () {
  const { host, sam, invite } = yield* servers;
  yield* accept(host, sam, invite);
  return { host, sam, invite };
});

const grantFrom = (server: Server) => ({
  environmentId: server.environmentId,
  url: server.origin,
  subject: "colleague:x",
  token: Redacted.make("unused"),
});

const shellThreads = (item: OrchestrationV2ShellStreamItem) =>
  item.kind === "snapshot" ? item.snapshot.threads.map((thread) => thread.id) : [];

it.effect("an accepted invite saves each side as the other's colleague, fenced per thread", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam, invite } = yield* servers;
      // The thread's share list, open across the save, marks Sam a colleague once saved.
      const samMarks = yield* Queue.unbounded<true | undefined>();
      yield* host.colleagues.threadShares("host-thread", "owner").pipe(
        Stream.map(({ sharedWith }) => sharedWith.find(({ name }) => name === "Sam")?.colleague),
        Stream.changes,
        Stream.runForEach((mark) => Queue.offer(samMarks, mark)),
        Effect.forkScoped,
      );
      assert.isUndefined(yield* Queue.take(samMarks));
      yield* accept(host, sam, invite);
      assert.isTrue(yield* Queue.take(samMarks));

      const [samOnHost] = yield* host.colleagues.list;
      assert.deepInclude(samOnHost, {
        subject: "colleague:sam",
        name: "Sam",
        environmentId: sam.environmentId,
        url: sam.origin,
      });
      const [hostOnSam] = yield* sam.colleagues.list;
      assert.deepInclude(hostOnSam, {
        subject: "colleague:jo",
        name: "Jo",
        environmentId: host.environmentId,
        url: host.origin,
      });
      // Each server holds a grant from the other, as the colleague's subject there.
      assert.include(subjectsOf(host), "colleague:sam");
      assert.include(subjectsOf(sam), "colleague:jo");

      // Sam shares back with no link: the host's grant on Sam's server sees nothing until then.
      const narrowed = sam.shares.wrapHandlers("colleague:jo", {
        "orchestration.dispatchCommand": () => Effect.void,
        "orchestration.launchThread": () => Effect.void,
        "orchestration.subscribeShell": () =>
          Stream.make({
            kind: "snapshot",
            snapshot: {
              threads: ["sam-1", "sam-2"].map(threadShell),
              archivedThreads: [],
              projects: [],
            },
          } as never as OrchestrationV2ShellStreamItem),
        "orchestration.subscribeThread": () => Stream.empty,
        "orchestration.subscribeCommandOutput": () => Stream.empty,
        "orchestration.getArchivedShellSnapshot": () => Effect.die("unused"),
      });
      const items = yield* Queue.unbounded<OrchestrationV2ShellStreamItem>();
      yield* narrowed["orchestration.subscribeShell"]({}, undefined as never).pipe(
        Stream.runForEach((item) => Queue.offer(items, item)),
        Effect.forkScoped,
      );
      assert.deepStrictEqual(shellThreads(yield* Queue.take(items)), []);
      yield* sam.colleagues.shareThread({
        threadId: ThreadId.make("sam-2"),
        subject: "colleague:jo",
      });
      assert.deepStrictEqual(shellThreads(yield* Queue.take(items)), ["sam-2"]);
      assert.deepStrictEqual(
        (yield* sam.colleagues.list).map((colleague) => colleague.threadIds),
        [[ThreadId.make("sam-2")]],
      );
      assert.isFalse(sam.links.some((link) => link.subject === "colleague:jo"));

      // The host's app attaches Sam's environment with a one-time code Sam's server mints.
      const pairing = yield* host.colleagues.pairClient({ subject: "colleague:sam" });
      assert.strictEqual(pairing.environmentId, sam.environmentId);
      assert.strictEqual(pairing.url, sam.origin);
      assert.deepStrictEqual(sam.links.at(-1), {
        id: sam.links.at(-1)!.id,
        subject: "colleague:jo",
        label: "Colleague Jo",
        scopes: COLLABORATOR_SCOPES,
      });

      // Only a collaborator the host shared with saves back; only a saved colleague gets codes.
      const owner = yield* Effect.exit(
        host.colleagues.save(
          {
            subject: "owner",
            scopes: COLLABORATOR_SCOPES,
          },
          { grant: grantFrom(sam) },
        ),
      );
      assert.isTrue(Exit.isFailure(owner));
      const stranger = yield* Effect.exit(
        sam.colleagues.issueClientPairing({
          subject: "colleague:eve",
          sessionId: "eve-app",
          scopes: COLLABORATOR_SCOPES,
        }),
      );
      assert.isTrue(Exit.isFailure(stranger));
    }),
  ),
);

it.effect("a save says whether the saving colleague's address answers the host", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam, invite } = yield* servers;
      const samGrant = yield* sam.colleagues.invite({
        environmentId: host.environmentId,
        name: "Jo",
      });
      network.delete(sam.origin);
      const unreachable = yield* host.colleagues.save(samApp, { grant: samGrant, invite });
      assert.isFalse(unreachable.returnReachable);

      network.set(sam.origin, sam);
      const reachable = yield* host.colleagues.save(samApp, { grant: samGrant, invite });
      assert.isTrue(reachable.returnReachable);
    }),
  ),
);

it.effect("a plain thread link saves no colleague, even when its holder asks", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam } = yield* servers;
      const plain = yield* host.shares.share({
        threadId: ThreadId.make("plain-thread"),
        collaboratorName: "Sam",
        subject: samApp.subject,
      });
      assert.isUndefined(inviteOf(plain.pairingUrl));

      for (const invite of [undefined, "forged"]) {
        const refused = yield* Effect.flip(accept(host, sam, invite));
        assert.strictEqual(refused._tag, "ColleagueNotInvitedErrorFork");
      }
      assert.deepStrictEqual(yield* host.colleagues.list, []);
      // Only the session Sam's app paired with: no grant for Sam's server.
      assert.deepStrictEqual(subjectsOf(host), ["colleague:sam"]);
      assert.isTrue(host.shares.isShared("colleague:sam", "plain-thread"));
    }),
  ),
);

it.effect("every save needs an invite, which saves only the first machine it saved", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam, invite } = yield* servers;
      // Another collaborator's session cannot spend Sam's invite.
      host.sessions.set("eve-app", { sessionId: "eve-app", subject: "colleague:eve" });
      const stolen = yield* Effect.flip(
        host.colleagues.save(
          {
            subject: "colleague:eve",
            scopes: COLLABORATOR_SCOPES,
          },
          { grant: grantFrom(sam), invite },
        ),
      );
      assert.strictEqual(stolen._tag, "ColleagueNotInvitedErrorFork");

      // A bind that fails keeps no machine either, so the invite stays unspent.
      yield* host.sql`CREATE TRIGGER fail_bind BEFORE UPDATE ON fork_colleague_invites
        BEGIN SELECT RAISE(ABORT, 'bind'); END`;
      assert.deepInclude(yield* Effect.flip(accept(host, sam, invite)), {
        _tag: "ColleagueStorageErrorFork",
        environmentId: sam.environmentId,
      });
      assert.deepStrictEqual(yield* host.colleagues.list, []);
      yield* host.sql`DROP TRIGGER fail_bind`;

      yield* accept(host, sam, invite);
      const uninvited = yield* Effect.flip(accept(host, sam));
      assert.strictEqual(uninvited._tag, "ColleagueNotInvitedErrorFork");
      const elsewhere = yield* Effect.flip(
        host.colleagues.save(samApp, {
          grant: { ...grantFrom(sam), environmentId: EnvironmentId.make("env-other") },
          invite,
        }),
      );
      assert.strictEqual(elsewhere._tag, "ColleagueNotInvitedErrorFork");
      yield* host.colleagues.remove("colleague:sam");
      const spent = yield* Effect.flip(accept(host, sam, invite));
      assert.strictEqual(spent._tag, "ColleagueRemovedErrorFork");
    }),
  ),
);

it.effect("Settings' invite link saves a colleague and shares no thread", () =>
  Effect.scoped(
    Effect.gen(function* () {
      network.clear();
      const host = yield* makeServer("host", 3801);
      const sam = yield* makeServer("sam", 3802);
      const { pairingUrl } = yield* host.shares.inviteColleague({ name: "Sam" });
      assert.isFalse(new URL(pairingUrl).searchParams.has("thread"));
      const { subject } = host.links.at(-1)!;
      host.sessions.set("sam-app", { sessionId: "sam-app", subject });

      const hostOnSam = yield* accept(host, sam, inviteOf(pairingUrl), { ...samApp, subject });
      assert.strictEqual(hostOnSam.name, "Jo");
      const [samOnHost] = yield* host.colleagues.list;
      assert.deepInclude(samOnHost, { subject, name: "Sam", threadIds: [] });

      // A typed name is always a new person: two "Alex" invites give two subjects.
      yield* host.shares.inviteColleague({ name: "Alex" });
      yield* host.shares.inviteColleague({ name: "Alex" });
      const [first, second] = host.links.slice(-2).map((link) => link.subject);
      assert.notStrictEqual(first, second);
    }),
  ),
);

it.effect("saving a colleague never grants wider than the calling session holds", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam, invite } = yield* servers;
      const operateOnly = { ...samApp, scopes: [AuthOrchestrationOperateScope] };
      yield* host.colleagues.save(operateOnly, { grant: grantFrom(sam), invite });
      const grant = [...host.sessions.values()].find(
        (session) => session.subject === "colleague:sam" && session.sessionId !== "sam-app",
      );
      assert.deepStrictEqual(grant?.scopes, [AuthOrchestrationOperateScope]);
    }),
  ),
);

it.effect("removing a colleague ends their access on both sides", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam } = yield* acceptedInvite;
      yield* sam.colleagues.shareThread({
        threadId: ThreadId.make("sam-1"),
        subject: "colleague:jo",
      });

      assert.deepStrictEqual(yield* host.colleagues.remove("colleague:sam"), { endedThere: true });
      // Every session Sam held on the host, app and server, and every share, ends.
      assert.notInclude(subjectsOf(host), "colleague:sam");
      assert.isFalse(host.shares.isShared("colleague:sam", "host-thread"));
      assert.deepStrictEqual(yield* host.colleagues.list, []);
      assert.strictEqual(host.secrets.size, 0);
      // Sam's server dropped the host the same way.
      assert.notInclude(subjectsOf(sam), "colleague:jo");
      assert.isFalse(sam.shares.isShared("colleague:jo", "sam-1"));
      assert.deepStrictEqual(yield* sam.colleagues.list, []);
      assert.strictEqual(sam.secrets.size, 0);

      // Sharing again with the removed Sam invites a new person, who saves as a colleague.
      const { pairingUrl } = yield* host.shares.share({
        threadId: ThreadId.make("host-thread"),
        collaboratorName: "Sam",
        subject: samApp.subject,
        colleague: true,
      });
      const subject = host.links.at(-1)!.subject;
      assert.notStrictEqual(subject, samApp.subject);
      host.sessions.set("sam-app-2", { sessionId: "sam-app-2", subject });
      const app = { ...samApp, subject, sessionId: AuthSessionId.make("sam-app-2") };
      yield* accept(host, sam, inviteOf(pairingUrl), app);
      assert.deepStrictEqual(
        (yield* host.colleagues.list).map((colleague) => colleague.subject),
        [subject],
      );
    }),
  ),
);

it.effect("the guest feed lists link guests, not saved colleagues, and drops an unshare", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host } = yield* acceptedInvite;
      const quinn = "collaborator:quinn";
      yield* host.shares.shareWith({ threadId: "host-thread", subject: quinn, name: "Quinn" });
      const feed = yield* Queue.unbounded<unknown>();
      yield* host.colleagues.guestShares.pipe(
        Stream.runForEach((item) => Queue.offer(feed, item)),
        Effect.forkScoped,
      );
      assert.deepStrictEqual(yield* Queue.take(feed), {
        guests: [{ subject: quinn, name: "Quinn", threadIds: [ThreadId.make("host-thread")] }],
      });
      yield* host.shares.unshare({ threadId: ThreadId.make("host-thread"), subject: quinn });
      assert.deepStrictEqual(yield* Queue.take(feed), { guests: [] });
    }),
  ),
);

/** Waits until the server's one saved colleague shows that GitHub login; none means unlinked. */
const showsLogin = (server: Server, login?: string) =>
  server.colleagues.changes.pipe(
    Stream.filter((rows) => rows[0]?.githubLogin === login),
    Stream.runHead,
  );

it.effect("a name and GitHub login reach each side, even one missed offline", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam, invite } = yield* servers;
      const missedBySam = Effect.fnUntraced(function* (change: Effect.Effect<void>) {
        yield* change;
        assert.strictEqual(
          yield* Queue.take(unanswered),
          `${sam.origin} ${COLLEAGUE_NAME_ROUTE_FORK}`,
        );
      });

      yield* sam.linkGitHub("sam-lee");
      yield* accept(host, sam, invite);
      yield* Queue.take(host.heardNames);
      assert.strictEqual((yield* host.colleagues.list)[0]?.githubLogin, "sam-lee");

      // Sam stays offline throughout, so the host's link and unlink reach Sam only in its answers.
      network.delete(sam.origin);
      yield* missedBySam(host.linkGitHub("jo-lee"));
      yield* sam.goBy("Sam Lee");
      yield* Queue.take(host.heardNames);
      assert.strictEqual((yield* host.colleagues.list)[0]?.name, "Sam Lee");
      assert.strictEqual(host.shares.nameOf("colleague:sam"), "Sam Lee");
      yield* showsLogin(sam, "jo-lee");

      yield* missedBySam(host.linkGitHub(""));
      yield* sam.linkGitHub("");
      yield* Queue.take(host.heardNames);
      assert.isUndefined((yield* host.colleagues.list)[0]?.githubLogin);
      yield* showsLogin(sam, undefined);

      yield* missedBySam(host.goBy("Jo Lee"));
      network.set(sam.origin, sam);
      yield* host.appConnects("colleague:sam");
      yield* Queue.take(sam.heardNames);
      assert.strictEqual((yield* sam.colleagues.list)[0]?.name, "Jo Lee");

      // A machine saved before the subject Sam holds it by was kept learns it on the next start.
      yield* host.sql`UPDATE fork_colleagues SET their_subject = NULL`;
      const restarted = yield* host.restarted;
      const learned = yield* restarted.changes.pipe(
        Stream.map((list) => list.map(({ theirSubject }) => theirSubject)),
        Stream.filter((subjects) => subjects.every((subject) => subject !== undefined)),
        Stream.runHead,
      );
      assert.deepStrictEqual(Option.getOrThrow(learned), ["colleague:jo"]);
    }),
  ),
);

it.effect("an unreachable colleague stays saved, is still removed here, and says so", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam } = yield* acceptedInvite;
      network.delete(sam.origin);

      // Sam's machine may only be off: neither a failed call nor a probe drops it.
      const pairing = yield* Effect.flip(host.colleagues.pairClient({ subject: "colleague:sam" }));
      assert.strictEqual(pairing._tag, "ColleagueRemoteErrorFork");
      yield* TestClock.adjust("5 minutes");
      assert.lengthOf(yield* host.colleagues.list, 1);
      assert.deepStrictEqual(yield* host.colleagues.remove("colleague:sam"), { endedThere: false });
      assert.deepStrictEqual(yield* host.colleagues.list, []);
      assert.notInclude(subjectsOf(host), "colleague:sam");
    }),
  ),
);

it.effect("an agent reads a colleague it names, refused plainly where their server says no", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam } = yield* acceptedInvite;
      const threadId = ThreadId.make("host-private");

      const unknown = yield* Effect.flip(sam.colleagues.threadOf({ colleague: "Pat", threadId }));
      assert.strictEqual(unknown.message, 'No saved colleague is named "Pat". Saved: Jo.');
      const refused = yield* Effect.flip(sam.colleagues.threadOf({ colleague: "jo", threadId }));
      assert.strictEqual(refused._tag, "ColleagueThreadRefusedErrorFork");
      // A server too old to read threads is no refusal: the user can ask Jo to update.
      threadReadsMissing.set(host.origin, routeMissing);
      const outdated = yield* Effect.flip(
        sam.colleagues.queueFromAgent({ colleague: "jo", threadId, text: "hello" }),
      );
      assert.strictEqual(outdated._tag, "ColleagueOutdatedErrorFork");
      // A 404 whose reason never arrived is their server failing, not refusing.
      threadReadsMissing.set(host.origin, bodyCutOff);
      const cutOff = yield* Effect.flip(sam.colleagues.threadOf({ colleague: "jo", threadId }));
      assert.strictEqual(cutOff._tag, "ColleagueSilentErrorFork");
      // A refused call drops nothing while the probe there still passes.
      threadReadsMissing.set(host.origin, () => new Response(null, { status: 401 }));
      const refusedCall = yield* Effect.flip(
        sam.colleagues.threadOf({ colleague: "jo", threadId }),
      );
      threadReadsMissing.delete(host.origin);
      assert.strictEqual(refusedCall._tag, "ColleagueRevokedErrorFork");
      assert.lengthOf(yield* sam.colleagues.list, 1);
      // Nor does a proxy before their server that denies the probe too: only their server refuses.
      for (const status of [401, 403]) {
        proxyRefuses.set(host.origin, status);
        const proxied = yield* Effect.flip(sam.colleagues.threadOf({ colleague: "jo", threadId }));
        proxyRefuses.delete(host.origin);
        assert.strictEqual(proxied._tag, "ColleagueRevokedErrorFork");
        assert.lengthOf(yield* sam.colleagues.list, 1);
      }
      // Where the user may not read, their agent may not send: nothing waits to go.
      yield* Effect.flip(
        sam.colleagues.queueFromAgent({ colleague: "jo", threadId, text: "hello" }),
      );
      assert.deepStrictEqual(
        yield* sam.colleagues.outbox.pipe(Stream.runHead, Effect.map(Option.getOrThrow)),
        [],
      );

      // Jo revoked Sam, and a second Jo refuses: both are tried, and the revoke is the reason.
      const kim = yield* makeServer("kim", 3803);
      yield* kim.shares.shareWith({ threadId: "kim-thread", subject: samApp.subject, name: "Sam" });
      const kimLink = yield* kim.shares.share({
        threadId: ThreadId.make("kim-thread"),
        collaboratorName: "Sam",
        subject: samApp.subject,
        colleague: true,
      });
      kim.sessions.set("sam-app", { sessionId: "sam-app", subject: "colleague:sam" });
      yield* accept(kim, sam, inviteOf(kimLink.pairingUrl));
      yield* host.revoke(yield* grantIdOf(host, sam.environmentId));
      yield* listsMachines(host, 0);
      // Nor while its address answers as another machine.
      network.set(host.origin, { ...host, environmentId: EnvironmentId.make("env-elsewhere") });
      yield* Effect.flip(sam.colleagues.threadOf({ colleague: "Jo", threadId }));
      assert.lengthOf(yield* sam.colleagues.list, 2);
      network.set(host.origin, host);
      calls.length = 0;
      const revoked = yield* Effect.flip(sam.colleagues.threadOf({ colleague: "Jo", threadId }));
      assert.strictEqual(revoked._tag, "ColleagueRevokedErrorFork");
      assert.sameMembers(
        calls
          .filter((call) => call.endsWith(COLLEAGUE_THREAD_ROUTE_FORK))
          .map((call) => call.split(" ")[0]),
        [host.origin, kim.origin],
      );

      // The refusing machine goes here, grant and all; the other Jo stays.
      assert.deepStrictEqual(
        (yield* sam.colleagues.list).map(({ environmentId }) => environmentId),
        [kim.environmentId],
      );
      assert.notInclude(subjectsOf(sam), "colleague:jo");
      network.delete(kim.origin);
      const { colleagues } = yield* sam.colleagues.threadsOf({});
      assert.deepStrictEqual(
        colleagues.map(({ name, threads, error }) => [name, threads, error !== undefined]),
        [["Jo", undefined, true]],
      );
    }),
  ),
);

it.effect("a colleague removed mid re-accept saves again under a fresh subject", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam, invite } = yield* acceptedInvite;
      const [hostOnSam] = yield* sam.colleagues.list;
      // Sam's app started accepting again, then Sam removed the host, who was offline.
      yield* sam.colleagues.invite({ environmentId: host.environmentId, name: "Jo" });
      network.delete(host.origin);
      yield* sam.colleagues.remove(hostOnSam!.subject);

      network.set(host.origin, host);
      const again = yield* accept(host, sam, invite);
      assert.notStrictEqual(again.subject, hostOnSam!.subject);
    }),
  ),
);

it.effect("the saving app's session going keeps a machine; its grant here going drops it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam } = yield* acceptedInvite;
      // The app session that saved Sam is the person's, not the machine's credential.
      yield* host.revoke("sam-app");
      yield* host.colleagues.pairClient({ subject: samApp.subject });
      assert.lengthOf(yield* host.colleagues.list, 1);

      // The grant the host gave Sam's machine going drops it; the last one ends Sam here. The
      // drop's reload fails after its delete, then the outbox cleanup fails once; later sweeps
      // serve the table and clear what waited for Sam's machine.
      yield* host.colleagues.queueMessage({
        environmentId: sam.environmentId,
        threadId: ThreadId.make("host-thread"),
        text: "waiting",
      });
      const waiting = host.colleagues.outbox.pipe(
        Stream.runHead,
        Effect.map((queued) => Option.getOrThrow(queued).length),
      );
      const grantId = yield* grantIdOf(host, sam.environmentId);
      for (const [token, { sessionId }] of host.sessions) {
        if (sessionId === grantId) host.sessions.delete(token);
      }
      host.secretGate =
        host.sql`ALTER TABLE fork_colleagues RENAME COLUMN github_login TO away`.pipe(
          Effect.andThen(host.sql`ALTER TABLE fork_colleague_outbox RENAME TO outbox_away`),
          Effect.orDie,
        );
      yield* TestClock.adjust("5 minutes");
      host.secretGate = Effect.void;
      yield* host.sql`ALTER TABLE fork_colleagues RENAME COLUMN away TO github_login`;
      assert.lengthOf(yield* host.colleagues.list, 1);
      yield* TestClock.adjust("5 minutes");
      assert.deepStrictEqual(yield* host.colleagues.list, []);
      assert.strictEqual(yield* waiting, 1);
      yield* host.sql`ALTER TABLE outbox_away RENAME TO fork_colleague_outbox`;
      yield* TestClock.adjust("5 minutes");
      assert.strictEqual(yield* waiting, 0);
      assert.notInclude(subjectsOf(host), samApp.subject);
      assert.isFalse(host.shares.isShared(samApp.subject, "host-thread"));
      assert.isFalse(host.links.some((link) => link.subject === samApp.subject));
    }),
  ),
);

it.effect("a removal whose caller leaves mid-wait still ends access here", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam } = yield* acceptedInvite;
      const [hostOnSam] = yield* sam.colleagues.list;
      // The host holds Sam's ask open, and Sam's app disconnects meanwhile.
      const [reached, release] = [yield* Deferred.make<void>(), yield* Deferred.make<void>()];
      host.revokeGate = Deferred.succeed(reached, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
      );
      const removing = yield* Effect.forkChild(sam.colleagues.remove(hostOnSam!.subject));
      yield* Deferred.await(reached);
      yield* Fiber.interrupt(removing);
      yield* Deferred.succeed(release, undefined);

      yield* listsMachines(sam, 0);
      assert.notInclude(subjectsOf(sam), hostOnSam!.subject);
    }),
  ),
);

it.effect("a link saved before grants were recorded pairs, binding the grant it called with", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam } = yield* acceptedInvite;
      const grantId = yield* grantIdOf(sam, host.environmentId);
      yield* sam.sql`UPDATE fork_colleagues SET grant_session_id = NULL`;
      // An ordinary app session of the subject is no server grant: it binds nothing.
      sam.sessions.set("jo-app", {
        sessionId: "jo-app",
        subject: "colleague:jo",
        issuedAt: yield* DateTime.now,
      });
      const restarted = yield* sam.restarted;
      const app = yield* Effect.flip(
        restarted.issueClientPairing({
          subject: "colleague:jo",
          sessionId: "jo-app",
          scopes: COLLABORATOR_SCOPES,
        }),
      );
      assert.strictEqual(app._tag, "ColleagueMissingErrorFork");

      yield* restarted.issueClientPairing({
        subject: "colleague:jo",
        sessionId: grantId,
        scopes: COLLABORATOR_SCOPES,
      });
      assert.strictEqual(yield* grantIdOf(sam, host.environmentId), grantId);
    }),
  ),
);

it.effect("a link saved before grants were recorded is removed by its server's grant alone", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam } = yield* acceptedInvite;
      yield* host.sql`UPDATE fork_colleagues SET grant_session_id = NULL`;
      host.colleagues = yield* host.restarted;

      // Sam's app holds Sam's subject too, but no grant of Sam's server.
      const app = yield* Effect.flip(host.colleagues.forget(samApp));
      assert.strictEqual(app._tag, "ColleagueMissingErrorFork");
      const [hostOnSam] = yield* sam.colleagues.list;
      assert.deepStrictEqual(yield* sam.colleagues.remove(hostOnSam!.subject), {
        endedThere: true,
      });
      assert.deepStrictEqual(yield* host.colleagues.list, []);
    }),
  ),
);

it.effect("a removal asks a machine whose save it waited for", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host } = yield* acceptedInvite;
      const sam2 = yield* makeServer("sam2", 3804);
      const sam2App = { ...samApp, sessionId: AuthSessionId.make("sam2-app") };
      host.sessions.set("sam2-app", { sessionId: "sam2-app", subject: samApp.subject });
      const { pairingUrl } = yield* host.shares.share({
        threadId: ThreadId.make("host-thread"),
        collaboratorName: "Sam",
        subject: samApp.subject,
        colleague: true,
      });
      const grant = yield* sam2.colleagues.invite({
        environmentId: host.environmentId,
        name: "Jo",
      });

      // The host's save of Sam's second machine stops just before it commits; Sam is removed then.
      const [reached, release] = [yield* Deferred.make<void>(), yield* Deferred.make<void>()];
      host.secretGate = Deferred.succeed(reached, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
      );
      const saving = yield* Effect.forkChild(
        host.colleagues.save(sam2App, { grant, invite: inviteOf(pairingUrl) }),
      );
      yield* Deferred.await(reached);
      host.secretGate = Effect.void;
      const removing = yield* Effect.forkChild(host.colleagues.remove(samApp.subject), {
        startImmediately: true,
      });
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(saving);
      yield* Fiber.join(removing);
      assert.include(calls, `${sam2.origin} ${COLLEAGUE_FORGET_ROUTE_FORK}`);
    }),
  ),
);

it.effect("a login that fails to save names the machine that answered", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam } = yield* acceptedInvite;
      yield* host.sql`CREATE TRIGGER fail_login BEFORE UPDATE OF github_login ON fork_colleagues
        BEGIN SELECT RAISE(ABORT, 'login'); END`;
      const caller = {
        subject: samApp.subject,
        sessionId: yield* grantIdOf(host, sam.environmentId),
      };
      assert.deepInclude(
        yield* Effect.flip(host.colleagues.exchangeName(caller, { githubLogin: "sam-gh" })),
        {
          _tag: "ColleagueStorageErrorFork",
          operation: "link-colleague-github",
          subject: samApp.subject,
          environmentId: sam.environmentId,
        },
      );
    }),
  ),
);

it.effect("an idle server ends an abandoned accept's grant once the accept is surely over", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam } = yield* servers;
      yield* sam.colleagues.invite({ environmentId: host.environmentId, name: "Jo" });
      yield* TestClock.adjust("65 minutes");
      assert.deepStrictEqual(subjectsOf(sam), []);
    }),
  ),
);

it.effect("each machine's GitHub login stays its own", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam } = yield* acceptedInvite;
      const sam2 = yield* makeServer("sam2", 3804);
      const sam2App = { ...samApp, sessionId: AuthSessionId.make("sam2-app") };
      host.sessions.set("sam2-app", { sessionId: "sam2-app", subject: samApp.subject });
      const { pairingUrl } = yield* host.shares.share({
        threadId: ThreadId.make("host-thread"),
        collaboratorName: "Sam",
        subject: samApp.subject,
        colleague: true,
      });
      yield* accept(host, sam2, inviteOf(pairingUrl), sam2App);
      // Each machine's first tell, with no login yet.
      yield* Queue.takeN(host.heardNames, 2);

      for (const [server, githubLogin] of [
        [sam, "sam-gh"],
        [sam2, "sam2-gh"],
      ] as const) {
        const sessionId = yield* grantIdOf(host, server.environmentId);
        yield* host.colleagues.exchangeName(
          { subject: samApp.subject, sessionId },
          { githubLogin },
        );
      }
      const rows = yield* host.colleagues.list;
      assert.deepStrictEqual(
        rows.map(({ environmentId, githubLogin }) => [environmentId, githubLogin]),
        [
          [sam.environmentId, "sam-gh"],
          [sam2.environmentId, "sam2-gh"],
        ],
      );
    }),
  ),
);

it.effect("an abandoned accept's grant lapses once the accept is surely over; clients stay", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam } = yield* servers;
      // Sam's app stopped a first accept after step 1.
      const abandoned = yield* sam.colleagues.invite({
        environmentId: host.environmentId,
        name: "Jo",
      });
      // An ordinary client of that subject, as old, is no grant: the sweep keeps it.
      sam.sessions.set("jo-browser", {
        sessionId: "jo-browser",
        subject: abandoned.subject,
        issuedAt: yield* DateTime.now,
      });
      // A client may name itself like a grant; only the server's record of grants counts.
      sam.sessions.set("jo-lookalike", {
        sessionId: "jo-lookalike",
        subject: abandoned.subject,
        label: "Colleague Jo's server",
        issuedAt: yield* DateTime.now,
      });
      const sessionIds = () => [...sam.sessions.values()].map(({ sessionId }) => sessionId);
      yield* sam.restarted;
      assert.deepStrictEqual(sessionIds(), [abandoned.grantId, "jo-browser", "jo-lookalike"]);

      yield* TestClock.adjust("61 minutes");
      yield* sam.restarted;
      assert.deepStrictEqual(sessionIds(), ["jo-browser", "jo-lookalike"]);
    }),
  ),
);

it.effect(
  "only a saved machine's grant forgets the person; a sweep finishes a removal cut short",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { host, sam } = yield* acceptedInvite;
        const refused = yield* Effect.flip(
          sam.colleagues.forget({ subject: "colleague:jo", sessionId: "jo-browser" }),
        );
        assert.strictEqual(refused._tag, "ColleagueMissingErrorFork");
        const [hostOnSam] = yield* sam.colleagues.list;

        // Sam's server stopped after recording a removal, before forgetting anyone.
        const removedAt = DateTime.formatIso(yield* DateTime.now);
        yield* sam.sql`INSERT INTO fork_colleague_removals (subject, removed_at)
        VALUES ('colleague:jo', ${removedAt})`;
        yield* TestClock.adjust("1 minute");
        const savedSince = DateTime.formatIso(yield* DateTime.now);
        // Its restart cannot read removals: it still starts, and the next sweep finishes the removal.
        yield* sam.sql`ALTER TABLE fork_colleague_removals RENAME TO removals_away`;
        const restarted = yield* sam.restarted;
        yield* sam.sql`ALTER TABLE removals_away RENAME TO fork_colleague_removals`;
        assert.include(subjectsOf(sam), "colleague:jo");
        yield* TestClock.adjust("5 minutes");
        assert.notInclude(subjectsOf(sam), "colleague:jo");
        assert.deepStrictEqual(yield* sam.sql`SELECT subject FROM fork_colleagues`, []);
        // Its machine stays removed: a late copy from another environment of Sam's that still holds
        // it, saved before the removal, never brings it back.
        const back = yield* Effect.flip(
          restarted.invite({
            environmentId: hostOnSam!.environmentId,
            name: hostOnSam!.name as never,
            subject: hostOnSam!.subject,
            savedAt: hostOnSam!.savedAt,
          }),
        );
        assert.strictEqual(back._tag, "ColleagueRemovedErrorFork");
        assert.strictEqual(host.environmentId, hostOnSam!.environmentId);
        // The finish keeps the removal's own time, not the restart's: a copy saved since still adds.
        yield* restarted.invite({
          environmentId: hostOnSam!.environmentId,
          name: hostOnSam!.name as never,
          savedAt: savedSince,
        });
      }),
    ),
);

it.effect("a removal between save and connect reaches the link before it is saved", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam, invite } = yield* servers;
      const samGrant = yield* sam.colleagues.invite({
        environmentId: host.environmentId,
        name: "Jo",
      });
      const hostGrant = yield* host.colleagues.save(samApp, { grant: samGrant, invite });
      // Sam's auth store fails to end the pending grant, so the forget stops short of it.
      sam.revokeGate = Effect.fail(
        new EnvironmentAuth.ServerAuthSessionRevocationError({ cause: "disk" }),
      );
      yield* host.colleagues.remove(samApp.subject);
      sam.revokeGate = Effect.void;
      const late = yield* Effect.flip(
        sam.colleagues.connect({
          subject: samGrant.subject,
          name: "Jo",
          grant: hostGrant,
          grantId: samGrant.grantId,
        }),
      );
      assert.strictEqual(late._tag, "ColleagueRemovedErrorFork");
      assert.deepStrictEqual(yield* sam.colleagues.list, []);
      // A restart finishes the removal: the pending grant ends, so it never pairs a client.
      yield* sam.restarted;
      assert.deepStrictEqual(subjectsOf(sam), []);
    }),
  ),
);

it.effect("accepting again replaces each side's grant instead of adding one", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam, invite } = yield* acceptedInvite;
      const lastSeenAt = "2026-01-02T03:04:05.000Z";
      yield* host.sql`UPDATE fork_colleagues SET last_seen_at = ${lastSeenAt}`;
      const samGrant = yield* sam.colleagues.invite({
        environmentId: host.environmentId,
        name: "Jo",
      });
      const hostGrant = yield* host.colleagues.save(samApp, { grant: samGrant, invite });
      // Replacing the grant keeps when Sam was last seen.
      assert.strictEqual((yield* host.colleagues.list)[0]?.lastSeenAt, lastSeenAt);
      // The host's save replaced the grant Sam calls with; until connect, step 1's grant holds the row.
      const refused = yield* Effect.flip(sam.colleagues.pairClient({ subject: samGrant.subject }));
      assert.strictEqual(refused._tag, "ColleagueRevokedErrorFork");
      assert.lengthOf(yield* sam.colleagues.list, 1);
      // The last step needs step 1's live grant, under step 1's subject.
      const connect = (grantId?: string, grant = hostGrant) =>
        sam.colleagues.connect({
          subject: samGrant.subject,
          name: "Jo",
          grant,
          ...(grantId === undefined ? {} : { grantId }),
        });
      // A live app session of the subject is no grant step 1 issued.
      sam.sessions.set("jo-app", { sessionId: "jo-app", subject: samGrant.subject });
      for (const grantId of [undefined, "sam-session-unknown", "jo-app"]) {
        assert.strictEqual(
          (yield* Effect.flip(connect(grantId)))._tag,
          "ColleagueNotInvitedErrorFork",
        );
      }
      sam.sessions.delete("jo-app");
      // Step 1 issued the grant for the host's machine, not another.
      const elsewhere = { ...hostGrant, environmentId: EnvironmentId.make("another-machine") };
      assert.strictEqual(
        (yield* Effect.flip(connect(samGrant.grantId, elsewhere)))._tag,
        "ColleagueNotInvitedErrorFork",
      );
      // A grant it cannot check says whose.
      sam.listGate.current = Effect.fail(
        new EnvironmentAuth.ServerAuthSessionsListError({ cause: "disk" }),
      );
      const unchecked = yield* Effect.flip(connect(samGrant.grantId));
      sam.listGate.current = Effect.void;
      assert.deepInclude(unchecked, {
        _tag: "ColleagueStorageErrorFork",
        subject: samGrant.subject,
        environmentId: host.environmentId,
      });
      yield* connect(samGrant.grantId);

      // The host keeps Sam's app session and one grant; Sam keeps one grant for the host.
      assert.deepStrictEqual(
        subjectsOf(host).filter((subject) => subject === "colleague:sam"),
        ["colleague:sam", "colleague:sam"],
      );
      assert.isTrue(host.sessions.has("sam-app"));
      assert.deepStrictEqual(subjectsOf(sam), ["colleague:jo"]);
      assert.strictEqual(host.secrets.size, 1);
      assert.strictEqual(sam.secrets.size, 1);
    }),
  ),
);

it.effect("a drop a restart cut short finishes at the next sweep, even after a failed start", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam } = yield* acceptedInvite;
      sam.sessions.set("jo-app", { sessionId: "jo-app", subject: "colleague:jo" });
      // Sam's server stops while ending the host's subject, after the host's grant went.
      const stopped = yield* Deferred.make<void>();
      sam.revokeGate = Deferred.succeed(stopped, undefined).pipe(Effect.andThen(Effect.never));
      yield* sam.revoke(yield* grantIdOf(sam, host.environmentId));
      yield* Deferred.await(stopped);

      sam.revokeGate = Effect.void;
      // A sweep that fails logs an error and leaves the server starting; the next timed one retries.
      sam.listGate.current = Effect.fail(
        new EnvironmentAuth.ServerAuthSessionsListError({ cause: "disk" }),
      );
      const logged: Array<string> = [];
      const degraded = yield* sam.restarted.pipe(
        Effect.provide(
          Logger.layer(
            [
              Logger.make(({ logLevel, cause }) => {
                const error = Option.getOrUndefined(Cause.findErrorOption(cause));
                if (Predicate.isTagged(error, "ColleagueStorageErrorFork")) logged.push(logLevel);
              }),
            ],
            { mergeWithExisting: false },
          ),
        ),
      );
      assert.deepStrictEqual(logged, ["Error"]);
      assert.lengthOf(yield* degraded.list, 1);
      sam.listGate.current = Effect.void;
      yield* TestClock.adjust("5 minutes");
      assert.deepStrictEqual(yield* degraded.list, []);
      assert.deepStrictEqual(subjectsOf(sam), []);
    }),
  ),
);

it.effect("a second machine keeps the first's grant; removal forgets every machine for good", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam } = yield* acceptedInvite;
      const sam2 = yield* makeServer("sam2", 3804);
      const sam2App = { ...samApp, sessionId: AuthSessionId.make("sam2-app") };
      host.sessions.set("sam2-app", { sessionId: "sam2-app", subject: samApp.subject });
      const reinvite = () =>
        host.shares
          .share({
            threadId: ThreadId.make("host-thread"),
            collaboratorName: "Sam",
            subject: samApp.subject,
            colleague: true,
          })
          .pipe(Effect.map(({ pairingUrl }) => inviteOf(pairingUrl)));

      // Only an invite adds a machine.
      const unasked = yield* Effect.flip(accept(host, sam2, undefined, sam2App));
      assert.strictEqual(unasked._tag, "ColleagueNotInvitedErrorFork");
      yield* accept(host, sam2, yield* reinvite(), sam2App);
      const machines = () =>
        host.colleagues.list.pipe(
          Effect.map((rows) => rows.map(({ subject, environmentId }) => [subject, environmentId])),
        );
      assert.sameDeepMembers(yield* machines(), [
        [samApp.subject, sam.environmentId],
        [samApp.subject, sam2.environmentId],
      ]);
      const ambiguous = yield* Effect.flip(host.colleagues.pairClient({ subject: samApp.subject }));
      assert.strictEqual(ambiguous._tag, "ColleagueMissingErrorFork");
      const second = yield* host.colleagues.pairClient({
        subject: samApp.subject,
        environmentId: sam2.environmentId,
      });
      assert.strictEqual(second.environmentId, sam2.environmentId);

      // Revoking the second's grant drops only it: the host still pairs into Sam's first machine.
      // Sam's app sessions are the person's, so they stay.
      yield* host.revoke(yield* grantIdOf(host, sam2.environmentId));
      yield* listsMachines(host, 1);
      assert.deepStrictEqual(yield* machines(), [[samApp.subject, sam.environmentId]]);
      assert.isTrue(host.sessions.has("sam2-app"));
      const first = yield* host.colleagues.pairClient({ subject: samApp.subject });
      assert.strictEqual(first.environmentId, sam.environmentId);

      // The second comes back by invite; Sam removes the host from the first while it is offline.
      yield* accept(host, sam2, yield* reinvite(), sam2App);
      assert.lengthOf(yield* machines(), 2);
      const unspent = yield* reinvite();
      network.delete(sam2.origin);
      const hostOnSam = (yield* sam.colleagues.list)[0]!;
      assert.deepStrictEqual(yield* sam.colleagues.remove(hostOnSam.subject), { endedThere: true });
      assert.deepStrictEqual(yield* host.colleagues.list, []);
      const back = yield* Effect.flip(accept(host, sam2, unspent, sam2App));
      assert.strictEqual(back._tag, "ColleagueRemovedErrorFork");
    }),
  ),
);

it.effect("a new colleague never takes over a one-time guest's shares under their name", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam, invite } = yield* servers;
      // Before accepting, Sam shared by an older link, whose subject came from the name, with a
      // guest also called Jo, and with one holding the suffixed subject a new colleague falls back to.
      yield* sam.shares.shareWith({ threadId: "sam-guest", subject: "colleague:jo", name: "Jo" });
      yield* sam.shares.shareWith({
        threadId: "sam-guest-2",
        subject: "colleague:jo-env-host",
        name: "Jo env-host",
      });

      const hostOnSam = yield* accept(host, sam, invite);
      assert.notInclude(["colleague:jo", "colleague:jo-env-host"], hostOnSam.subject);
      assert.isFalse(sam.shares.isShared(hostOnSam.subject, "sam-guest"));
      assert.isFalse(sam.shares.isShared(hostOnSam.subject, "sam-guest-2"));
      assert.isTrue(sam.shares.isShared("colleague:jo", "sam-guest"));
      assert.isTrue(sam.shares.isShared("colleague:jo-env-host", "sam-guest-2"));
    }),
  ),
);

it.effect("a grant pairs no client until the accept's last step saves it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam, invite } = yield* servers;
      const samGrant = yield* sam.colleagues.invite({
        environmentId: host.environmentId,
        name: "Jo",
      });
      const hostGrant = yield* host.colleagues.save(samApp, { grant: samGrant, invite });

      // The sharer's app retries until then.
      const early = yield* Effect.flip(host.colleagues.pairClient({ subject: "colleague:sam" }));
      assert.strictEqual(early._tag, "ColleagueRevokedErrorFork");
      yield* sam.colleagues.connect({
        subject: samGrant.subject,
        name: "Jo",
        grant: hostGrant,
        grantId: samGrant.grantId,
      });
      const pairing = yield* host.colleagues.pairClient({ subject: "colleague:sam" });
      assert.strictEqual(pairing.environmentId, sam.environmentId);
    }),
  ),
);

it.effect("a collaborator cannot save over another colleague's environment", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam } = yield* acceptedInvite;
      yield* host.shares.shareWith({
        threadId: "eve-thread",
        subject: "colleague:eve",
        name: "Eve",
      });
      const eveLink = yield* host.shares.share({
        threadId: ThreadId.make("eve-thread"),
        collaboratorName: "Eve",
        subject: "colleague:eve",
        colleague: true,
      });
      host.sessions.set("eve-app", { sessionId: "eve-app", subject: "colleague:eve" });

      const evicted = yield* Effect.flip(
        host.colleagues.save(
          {
            subject: "colleague:eve",
            scopes: COLLABORATOR_SCOPES,
          },
          {
            grant: { ...grantFrom(sam), url: "http://127.0.0.1:3899" },
            invite: inviteOf(eveLink.pairingUrl),
          },
        ),
      );
      assert.strictEqual(evicted._tag, "ColleagueSavedAsAnotherErrorFork");
      assert.deepStrictEqual(
        (yield* host.colleagues.list).map(({ subject, url }) => ({ subject, url })),
        [{ subject: "colleague:sam", url: sam.origin }],
      );
      assert.include(subjectsOf(host), "colleague:sam");
    }),
  ),
);

it.effect("each client's pairing code survives another client's request", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam } = yield* acceptedInvite;

      const first = yield* host.colleagues.pairClient({ subject: "colleague:sam" });
      const second = yield* host.colleagues.pairClient({ subject: "colleague:sam" });
      assert.notStrictEqual(first.credential, second.credential);
      assert.strictEqual(sam.links.filter((link) => link.subject === "colleague:jo").length, 2);
    }),
  ),
);

it.effect("a pairing code never carries more than the colleague's grant", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam } = yield* acceptedInvite;
      // The host's grant on Sam's server, narrowed to reading.
      for (const [token, session] of sam.sessions) {
        if (session.subject !== "colleague:jo") continue;
        sam.sessions.set(token, { ...session, scopes: [AuthOrchestrationReadScope] });
      }

      yield* host.colleagues.pairClient({ subject: "colleague:sam" });
      assert.deepStrictEqual(sam.links.at(-1)?.scopes, [AuthOrchestrationReadScope]);
      const scopeless = yield* Effect.flip(
        sam.colleagues.issueClientPairing({ ...grantOf(sam, "colleague:jo"), scopes: [] }),
      );
      assert.strictEqual(scopeless._tag, "ColleagueNoScopeErrorFork");
    }),
  ),
);

it.effect("a colleague forgotten mid-request keeps no pairing code", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { sam } = yield* acceptedInvite;
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      sam.pairingGate = Deferred.succeed(entered, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
      );

      const issuing = yield* sam.colleagues
        .issueClientPairing(grantOf(sam, "colleague:jo"))
        .pipe(Effect.exit, Effect.forkScoped);
      yield* Deferred.await(entered);
      const forgetting = yield* sam.colleagues
        .forget(grantOf(sam, "colleague:jo"))
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(issuing);
      yield* Fiber.join(forgetting);

      assert.deepStrictEqual(yield* sam.colleagues.list, []);
      assert.isFalse(sam.links.some((link) => link.subject === "colleague:jo"));
    }),
  ),
);

it.effect("an offline colleague's queued messages keep order and files, and go to one sender", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam } = yield* acceptedInvite;
      const threadId = ThreadId.make("host-thread");
      const fs = yield* FileSystem.FileSystem;
      const path = (attachment: ChatAttachment) =>
        resolveAttachmentPath({ attachmentsDir: sam.attachmentsDir, attachment })!;
      const upload = Effect.fnUntraced(function* (name: string) {
        const attachment = {
          type: "image",
          id: ChatAttachmentId.make(createPendingAttachmentId(".png")),
          name,
          mimeType: "image/png",
          sizeBytes: 3,
        } satisfies ChatAttachment;
        yield* fs.writeFile(path(attachment), new Uint8Array([1, 2, 3]));
        return attachment;
      });
      const onDisk = (attachments: ReadonlyArray<ChatAttachment> = []) =>
        Effect.forEach(attachments, (attachment) => fs.exists(path(attachment)));
      const outbox = (colleagues: Server["colleagues"]) =>
        colleagues.outbox.pipe(Stream.runHead, Effect.map(Option.getOrThrow));
      const texts = (colleagues: Server["colleagues"]) =>
        outbox(colleagues).pipe(Effect.map((queued) => queued.map(({ text }) => text)));

      // The agent's message goes out as its: the flag survives a restart.
      yield* sam.colleagues.queueMessage(
        {
          environmentId: host.environmentId,
          threadId,
          text: "first",
          mentionsFork: [{ contextId: "host", subject: "host", name: "Owner" }],
        },
        true,
      );
      for (const text of ["second", "third", "fourth"]) {
        yield* sam.colleagues.queueMessage({
          environmentId: host.environmentId,
          threadId,
          text,
          attachments: [yield* upload(`${text}.png`)],
        });
      }
      const [, second, third, fourth] = yield* outbox(sam.colleagues);
      assert.deepStrictEqual(yield* onDisk(second!.attachments), [true]);
      // A reload that fails after the delete still takes the files with it.
      yield* sam.sql`ALTER TABLE fork_colleague_outbox RENAME COLUMN text TO body`;
      const unqueued = yield* Effect.exit(sam.colleagues.unqueueMessage({ id: second!.id }));
      yield* sam.sql`ALTER TABLE fork_colleague_outbox RENAME COLUMN body TO text`;
      assert.isTrue(Exit.isFailure(unqueued));
      assert.deepStrictEqual(yield* onDisk(second!.attachments), [false]);
      const stranger = yield* Effect.exit(
        sam.colleagues.queueMessage({
          environmentId: EnvironmentId.make("env-stranger"),
          threadId,
          text: "hi",
        }),
      );
      assert.isTrue(Exit.isFailure(stranger));

      const restarted = yield* sam.restarted;
      assert.deepStrictEqual(yield* texts(restarted), ["first", "third", "fourth"]);
      assert.deepStrictEqual((yield* outbox(restarted))[0]!.mentionsFork, [
        { contextId: "host", subject: "host", name: "Owner" },
      ]);
      assert.deepStrictEqual(
        (yield* outbox(restarted)).map(({ agentFork }) => agentFork),
        [true, undefined, undefined],
      );
      assert.deepStrictEqual((yield* outbox(restarted))[1]!.attachments, third!.attachments);
      assert.deepStrictEqual(yield* onDisk(third!.attachments), [true]);
      assert.deepStrictEqual(
        (yield* outbox(restarted)).map(({ environmentId }) => environmentId),
        [host.environmentId, host.environmentId, host.environmentId],
      );

      const withdraw = (id: string) =>
        restarted.unqueueMessage({ id }).pipe(
          Effect.flip,
          Effect.map(({ _tag }) => _tag),
        );
      const first = (yield* outbox(restarted))[0]!.id;
      const rivals = Array.from({ length: 2 }, () => restarted.claimMessage({ id: first }));
      const won = yield* Effect.all(rivals, { concurrency: "unbounded" });
      assert.deepStrictEqual(won.toSorted(), [false, true], "two windows at once: one sends");
      assert.strictEqual(yield* withdraw(first), "ColleagueMessageSendingErrorFork");
      // A sender that never came back frees its claim; delivery removes a claimed message.
      yield* TestClock.adjust("1 minute");
      assert.isTrue(yield* restarted.claimMessage({ id: first }));
      yield* restarted.unqueueMessage({ id: first, delivered: true });
      assert.strictEqual(yield* withdraw(first), "ColleagueMessageSendingErrorFork");
      // A withdraw before any claim wins, and no window can claim it after.
      yield* restarted.unqueueMessage({ id: fourth!.id });
      assert.isFalse(yield* restarted.claimMessage({ id: fourth!.id }));
      assert.deepStrictEqual(yield* texts(restarted), ["third"]);

      // A thread keeps one leave, behind its messages; only a sender that knows leaves claims it.
      const leave = { environmentId: host.environmentId, threadId, leaveFork: true } as const;
      yield* restarted.queueMessage(leave);
      yield* restarted.queueMessage(leave);
      const [, left, ...more] = yield* outbox(restarted);
      assert.deepStrictEqual([left?.leaveFork, more.length], [true, 0]);
      assert.isFalse(yield* restarted.claimMessage({ id: left!.id }));
      assert.isTrue(yield* restarted.claimMessage({ id: left!.id, leaveFork: true }));
      // A message sent after it stays in the thread.
      yield* restarted.queueMessage({ environmentId: host.environmentId, threadId, text: "stay" });
      assert.deepStrictEqual(yield* texts(restarted), ["third", "stay"]);

      // Removing the colleague drops what waited for them, files included.
      yield* sam.colleagues.remove("colleague:jo");
      assert.deepStrictEqual(yield* texts(sam.colleagues), []);
      assert.deepStrictEqual(yield* onDisk(third!.attachments), [false]);
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

/**
 * My app copies the host's colleagues to another environment of mine: a grant there, carried to
 * each colleague machine through the host, which holds them already.
 */
const joinThroughHost = (host: Server, mine: Server) =>
  Effect.gen(function* () {
    for (const seen of yield* host.colleagues.list) {
      const { grantId, ...grant } = yield* mine.colleagues.invite({
        environmentId: seen.environmentId,
        name: seen.name as never,
        subject: seen.subject,
        savedAt: seen.savedAt,
      });
      const theirs = yield* host.colleagues.vouch(seen.environmentId, grant);
      yield* mine.colleagues.connect({
        subject: grant.subject,
        name: seen.name as never,
        grant: theirs,
        ...(grantId === undefined ? {} : { grantId }),
      });
    }
  });

const environmentsOf = (server: Server) =>
  server.colleagues.list.pipe(
    Effect.map((list) => list.map((colleague) => [colleague.subject, colleague.environmentId])),
  );

/** My laptop saves Sam on its own, apart from the host: a second "Jo" at Sam. */
const savedApart = (laptop: Server, sam: Server) =>
  Effect.gen(function* () {
    const { pairingUrl } = yield* laptop.shares.inviteColleague({ name: "Sam" });
    const { subject } = laptop.links.at(-1)!;
    laptop.sessions.set("sam-app", { sessionId: "sam-app", subject });
    yield* accept(laptop, sam, inviteOf(pairingUrl), { ...samApp, subject });
  });

it.effect("adding Sam once copies them to my laptop, and Sam keeps one me for both", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam } = yield* acceptedInvite;
      const laptop = yield* makeServer("laptop", 3803);

      // My app copies the host's colleagues to the empty laptop: Sam joins it to the host's "Jo".
      yield* joinThroughHost(host, laptop);
      assert.sameDeepMembers(yield* environmentsOf(sam), [
        ["colleague:jo", host.environmentId],
        ["colleague:jo", laptop.environmentId],
      ]);
      assert.deepStrictEqual(
        (yield* environmentsOf(laptop)).map(([, environmentId]) => environmentId),
        [sam.environmentId],
      );
      // The laptop reaches Sam with the grant Sam now holds it by.
      const pairing = yield* laptop.colleagues.pairClient({
        subject: (yield* environmentsOf(laptop))[0]![0]!,
      });
      assert.strictEqual(pairing.environmentId, sam.environmentId);
    }),
  ),
);

// Before: a copy past a revoked grant answered "removed", so my app removed the person everywhere.
it.effect("a revoked grant refuses a copy plainly; only a removed person answers removed", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam } = yield* acceptedInvite;
      const [hostOnSam] = yield* sam.colleagues.list;
      yield* sam.revoke(yield* grantIdOf(sam, host.environmentId));
      yield* TestClock.adjust("5 minutes");
      assert.deepStrictEqual(yield* sam.colleagues.list, []);
      // Another of Sam's environments still holds the host from before the revoke.
      const copy = yield* Effect.flip(
        sam.colleagues.invite({
          environmentId: host.environmentId,
          name: hostOnSam!.name as never,
          savedAt: hostOnSam!.savedAt,
        }),
      );
      assert.strictEqual(copy._tag, "ColleagueNotInvitedErrorFork");
    }),
  ),
);

// Before: a copy's removal rode the plain remove, so an older server removed a save made since it.
it.effect("a removal refused at an old save keeps a newer save; one from Settings removes", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam } = yield* acceptedInvite;
      const [hostOnSam] = yield* sam.colleagues.list;
      const old = { environmentId: host.environmentId, savedAt: hostOnSam!.savedAt };
      // Saved again at Sam; my app has not seen it yet.
      yield* TestClock.adjust("1 minute");
      yield* sam.sql`UPDATE fork_colleagues SET saved_at = ${DateTime.formatIso(yield* DateTime.now)}`;
      assert.deepStrictEqual(yield* sam.colleagues.removeIfStale(hostOnSam!.subject, [old]), {
        endedThere: false,
      });
      assert.lengthOf(yield* sam.colleagues.list, 1);
      yield* sam.colleagues.remove(hostOnSam!.subject);
      assert.deepStrictEqual(yield* sam.colleagues.list, []);
    }),
  ),
);

it.effect("a machine removed at a colleague never comes back through my other machine", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam } = yield* acceptedInvite;
      const laptop = yield* makeServer("laptop", 3803);
      yield* savedApart(laptop, sam);
      const duplicate = (yield* sam.colleagues.list).find(
        (colleague) => colleague.environmentId === laptop.environmentId,
      )!.subject;
      // Sam removes the laptop while it is off.
      network.delete(laptop.origin);
      yield* sam.colleagues.remove(duplicate);
      network.set(laptop.origin, laptop);

      // The host, saved at Sam before that removal, vouches for the laptop: Sam refuses it.
      yield* joinThroughHost(host, laptop).pipe(Effect.ignore);
      assert.deepStrictEqual(yield* environmentsOf(sam), [["colleague:jo", host.environmentId]]);
    }),
  ),
);

it.effect("a colleague refuses a vouched machine whose grant fails its probe", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam } = yield* acceptedInvite;
      const laptop = yield* makeServer("laptop", 3803);
      const forged = { ...grantFrom(laptop), token: Redacted.make("not-a-session") };
      const refused = yield* Effect.flip(host.colleagues.vouch(sam.environmentId, forged));
      assert.strictEqual(refused._tag, "ColleagueRevokedErrorFork");
      assert.lengthOf(yield* sam.colleagues.list, 1);
      // A real token the laptop gave someone else, as their colleague, is not one minted for Sam.
      laptop.sessions.set("for-kim", { sessionId: "for-kim", subject: "colleague:x" });
      const othersToken = { ...grantFrom(laptop), token: Redacted.make("for-kim") };
      yield* Effect.flip(host.colleagues.vouch(sam.environmentId, othersToken));
      assert.lengthOf(yield* sam.colleagues.list, 1);
    }),
  ),
);

/**
 * The laptop joins through the host, and Sam revokes `grantId` once the vouch has passed every
 * check, just before it commits. A sweep follows.
 */
const revokeWhileVouching = (host: Server, sam: Server, laptop: Server, grantId: string) =>
  Effect.gen(function* () {
    const [reached, release] = [yield* Deferred.make<void>(), yield* Deferred.make<void>()];
    // The save's secret is its last step before the commit.
    sam.secretGate = Deferred.succeed(reached, undefined).pipe(
      Effect.andThen(Deferred.await(release)),
    );
    const joining = yield* Effect.forkChild(joinThroughHost(host, laptop));
    yield* Deferred.await(reached);
    sam.secretGate = Effect.void;
    yield* sam.revoke(grantId);
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.await(joining);
    yield* TestClock.adjust("5 minutes");
  });

it.effect("a Revoke of a vouch's voucher just before it commits saves nothing", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam } = yield* acceptedInvite;
      const laptop = yield* makeServer("laptop", 3803);
      yield* revokeWhileVouching(host, sam, laptop, yield* grantIdOf(sam, host.environmentId));
      assert.deepStrictEqual(yield* sam.colleagues.list, []);
    }),
  ),
);

it.effect("a removal cleared between the drop's two probes keeps the row", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { host, sam } = yield* acceptedInvite;
      network.delete(host.origin);
      yield* sam.colleagues.remove("colleague:jo");
      network.set(host.origin, host);
      // Sam's record of the host goes once its first probe has read it, as a newer save clears it.
      const { colleagues } = sam;
      sam.colleagues = {
        ...colleagues,
        removedHere: (environmentId) =>
          colleagues.removedHere(environmentId).pipe(
            Effect.tap(() =>
              environmentId === host.environmentId
                ? sam.sql`DELETE FROM fork_colleague_removed_machines
                    WHERE environment_id = ${environmentId}`.pipe(Effect.orDie)
                : Effect.void,
            ),
          ),
      };
      yield* TestClock.adjust("5 minutes");
      assert.lengthOf(yield* host.colleagues.list, 1);
    }),
  ),
);
