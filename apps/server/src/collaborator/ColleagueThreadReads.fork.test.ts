import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Tracer from "effect/Tracer";
import * as SqlClient from "effect/sql/SqlClient";

import { ensureForkSchema } from "../persistence/ForkSchema.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as CollaboratorShares from "./CollaboratorShares.fork.ts";
import * as ColleagueThreadReads from "./ColleagueThreadReads.fork.ts";
import {
  AGENT_REPLY,
  database,
  hostDispatches,
  listedThreads,
  other,
  otherProject,
  projectOf,
  shared,
  sharedProject,
  threadShell,
  withService,
} from "./CollaboratorShares.fork.testFixtures.ts";

const at = DateTime.makeUnsafe("2026-06-20T00:00:00.000Z");
/** Stores a thread of the mocked host where the real search reads it, with one agent message. */
const store = Effect.fn(function* (threadId: ThreadId, title: string, text: string) {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const shell = threadShell(threadId);
  const event = { threadId, providerInstanceId: shell.providerInstanceId, occurredAt: at };
  yield* projections.apply({
    ...event,
    id: EventId.make(`created:${threadId}`),
    type: "thread.created",
    payload: { ...shell, title, pinnedAt: null, lastVisitedAt: null },
  });
  yield* projections.apply({
    ...event,
    id: EventId.make(`message:${threadId}`),
    type: "message.updated",
    payload: {
      createdBy: "agent",
      creationSource: "provider",
      id: MessageId.make(`message:${threadId}`),
      threadId,
      runId: null,
      nodeId: null,
      role: "assistant",
      text,
      attachments: [],
      streaming: false,
      createdAt: at,
      updatedAt: at,
    },
  });
});
const createProject = (projectId: ProjectId) =>
  Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
    projects.apply({
      sequence: 0,
      eventId: EventId.make(`created:${projectId}`),
      aggregateKind: "project",
      aggregateId: projectId,
      occurredAt: DateTime.formatIso(at),
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: {
        projectId,
        title: projectId,
        workspaceRoot: `/work/${projectId}`,
        defaultModelSelection: null,
        scripts: [],
        createdAt: DateTime.formatIso(at),
        updatedAt: DateTime.formatIso(at),
      },
    }),
  ).pipe(Effect.provide(ProjectStore.layer));
const projections = ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest));
const ids = (result: { readonly threads: ReadonlyArray<{ readonly threadId: string }> }) =>
  result.threads.map(({ threadId }) => threadId);
const environment = Layer.mock(ServerEnvironment.ServerEnvironment)({
  getDescriptor: Effect.succeed({ environmentId: EnvironmentId.make("env-host") } as never),
});

const reads = ColleagueThreadReads.layer.pipe(Layer.provide(environment));

database((it) => {
  it.effect("a colleague's agent reads team threads only, and never writes", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* ensureForkSchema();
      yield* createProject(sharedProject);
      yield* createProject(otherProject);
      for (const id of [shared, other]) {
        yield* store(id, `Thread ${id}`, "login timeout").pipe(Effect.provide(projections));
      }
      yield* sql`
        INSERT INTO fork_colleagues (subject, name, environment_id, url, secret_name, saved_at)
        VALUES ('colleague:alex', 'Alex', 'env-alex', 'http://alex', 'secret', '')
      `;
      yield* sql`INSERT INTO fork_team_projects (project_id, marked_at) VALUES (${sharedProject}, '')`;
      const dispatchesBefore = hostDispatches.length;
      yield* withService(
        Effect.gen(function* () {
          const reads = yield* ColleagueThreadReads.ColleagueThreadReadsFork;
          assert.deepStrictEqual(ids(yield* reads.list("colleague:alex", {})), [shared]);
          const found = yield* reads.list("colleague:alex", { query: "timeout" });
          assert.deepStrictEqual(ids(found), [shared]);
          assert.strictEqual(found.threads[0]?.match?.snippet, "login timeout");
          // The host's pin stays in the host's inbox.
          assert.isFalse(found.threads[0]?.pinned);

          const read = yield* reads.read("colleague:alex", { threadId: shared }, true);
          // A team thread takes approval; a grant that only reads may not send at all.
          assert.strictEqual(read.access, "approve");
          assert.isNull((yield* reads.read("colleague:alex", { threadId: shared })).access);
          // The link opens in the colleague's app, which has this environment attached.
          assert.include(read.thread.link, "t3-thread://v2/env-host/shared");
          assert.deepStrictEqual(
            read.items.map(({ createdBy, text }) => [createdBy, text]),
            [["agent", AGENT_REPLY]],
          );

          // A thread outside the team projects, and a one-time guest, are refused plainly.
          const refused = yield* Effect.flip(reads.read("colleague:alex", { threadId: other }));
          assert.strictEqual(
            refused.message,
            "That thread is not in a team project here, and nobody shared it with you.",
          );
          assert.deepStrictEqual(ids(yield* reads.list("colleague:pat", {})), []);
          assert.strictEqual(
            (yield* Effect.flip(reads.read("colleague:pat", { threadId: shared })))._tag,
            "ColleagueThreadUnreadableErrorFork",
          );
        }).pipe(Effect.provide(reads)),
      );
      // Reads start no turn and send nothing on the host.
      assert.strictEqual(hostDispatches.length, dispatchesBefore);
    }),
  );

  it.effect("search finds a hand-shared thread behind any number of private matches", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const project = ProjectId.make("p-private");
      yield* createProject(project);
      const crowd = Array.from({ length: 60 }, (_, index) => ThreadId.make(`fix-${index}`));
      const [handShared, busy] = [crowd[0]!, crowd[59]!];
      for (const id of crowd) {
        projectOf[id] = project;
        yield* store(
          id,
          id === handShared ? "Fix the prefix" : "fix",
          id === handShared ? "zebra crossing" : "zebra",
        ).pipe(Effect.provide(projections));
      }
      listedThreads.push(...crowd);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => listedThreads.splice(-crowd.length, crowd.length)),
      );
      // More newer private hits than search reads from its index.
      yield* sql`
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 10001)
        INSERT INTO orchestration_v2_projection_messages (
          message_id, thread_id, role, streaming, created_at, updated_at, payload_json
        )
        SELECT 'busy-' || i, ${busy}, 'assistant', 0,
          '2026-06-21T00:00:00.000Z', '2026-06-21T00:00:00.000Z', '{"text":"zebra"}'
        FROM n
      `;
      const spans: Array<Tracer.NativeSpan> = [];
      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);
          return span;
        },
      });
      const teamMarkReads = () =>
        spans.filter((span) =>
          /fork_team_projects/.test(String(span.attributes.get("db.query.text"))),
        ).length;

      yield* withService(
        Effect.gen(function* () {
          const shares = yield* CollaboratorShares.CollaboratorSharesFork;
          yield* shares.shareWith({ threadId: handShared, subject: "colleague:sam", name: "Sam" });
          const colleagueReads = yield* ColleagueThreadReads.ColleagueThreadReadsFork;
          const list = (query?: string) =>
            colleagueReads
              .list("colleague:sam", query === undefined ? {} : { query })
              .pipe(Effect.provideService(Tracer.Tracer, tracer));

          assert.deepStrictEqual(ids(yield* list()), [handShared]);
          assert.strictEqual(teamMarkReads(), 1);
          assert.deepStrictEqual(ids(yield* list("fix")), [handShared]);
          const found = yield* list("zebra");
          assert.deepStrictEqual(ids(found), [handShared]);
          assert.strictEqual(found.threads[0]?.match?.snippet, "zebra crossing");
        }).pipe(Effect.provide(reads)),
      );
    }),
  );
});
