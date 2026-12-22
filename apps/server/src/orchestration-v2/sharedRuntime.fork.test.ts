import * as NodeSqlite from "node:sqlite";
import { linkedSnapshotHash } from "../peer/linkedSnapshotHash.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, FileSystem } from "effect";
import { it } from "@effect/vitest";
import { expect, vi } from "vite-plus/test";
import {
  openRuntime,
  type JobTurn,
  type Route,
  type Runtime,
  type RuntimeOptions,
} from "./sharedRuntime.fork.ts";

const lead = { provider: "pi", model: "lead" } as const;
const editor = { provider: "claudeAgent", model: "edit" } as const;
const reviewer = { provider: "codex", model: "review" } as const;

const stateOf = (scopeId: string, projectId: string) =>
  "/" + linkedSnapshotHash(JSON.stringify([scopeId, projectId])) + "/userdata";
/** A graceful shutdown stops provider sessions, so copy the live database at the crash point. */
const copyLiveState = (from: string, to: string) => {
  const source = new NodeSqlite.DatabaseSync(from + "/statev2.sqlite", { readOnly: true });
  try {
    source.prepare("VACUUM INTO ?").run(to + "/statev2.sqlite");
  } finally {
    source.close();
  }
  // As the live one, so a test can read it while the next host opens it.
  const copy = new NodeSqlite.DatabaseSync(to + "/statev2.sqlite");
  copy.exec("PRAGMA journal_mode = WAL");
  copy.close();
};

it.live(
  "delivers a sibling message, settles the parent, and replays only the requested answer",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      yield* Effect.promise(async () => {
        const turns: JobTurn[] = [];
        const reviewStarted = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        let reviewId = "";
        let editorId = "";
        const options: RuntimeOptions = {
          directory,
          scopeId: "one",
          projectId: "space",
          title: "Space",
          routes: [lead, editor, reviewer],
          async execute(turn) {
            turns.push(turn);
            if (turn.completion) return "Observed";
            if (turn.text === "Launch") {
              reviewId = await turn.delegate({
                key: "review",
                title: "Review",
                task: "Check",
                route: reviewer,
              });
              await reviewStarted.promise;
              editorId = await turn.delegate({
                key: "editor",
                title: "Edit",
                task: "Amend",
                route: editor,
              });
              return "Started";
            }
            if (turn.provider === "claudeAgent") {
              await turn.send({ key: "question", threadId: reviewId, text: "Which field?" });
              release.resolve();
              return "Sent";
            }
            if (turn.provider === "codex" && turn.senderThreadId === "lead") {
              reviewStarted.resolve();
              await release.promise;
              return "Checked";
            }
            return turn.provider === "codex" ? "Date" : "Next";
          },
        };
        let runtime = await openRuntime(options);
        try {
          await runtime.create("lead", "Lead", lead);
          const receive = vi.fn(async () => {});
          await expect(runtime.subscribe("lead", receive, AbortSignal.abort())).rejects.toThrow();
          expect(receive).not.toHaveBeenCalled();
          await expect(
            runtime.create("unknown", "Unknown", { ...lead, model: "unavailable" }),
          ).rejects.toMatchObject({
            _tag: "RouteUnavailableError",
            threadId: "unknown",
            message: "Route unavailable",
          });
          const first = await runtime.send("lead", "one", "Launch");
          const result = await runtime.wait("lead", first, {
            timeoutMs: 15000,
            untilDelegatedWorkSettled: true,
          });
          expect(result).toMatchObject({
            status: "completed",
            answer: "Observed",
            timedOut: false,
          });
          expect(
            turns.some(
              (t) =>
                t.senderThreadId === editorId &&
                t.threadId === reviewId &&
                t.text.includes("Which field?"),
            ),
          ).toBe(true);
          const source = turns.find((t) => t.threadId === editorId);
          expect(source).toBeDefined();
          await expect(
            source!.send({ key: "late", threadId: reviewId, text: "Too late" }),
          ).rejects.toMatchObject({
            _tag: "AttemptExpiredError",
            threadId: editorId,
            message: "Attempt expired",
          });
          const second = await runtime.send("lead", "two", "Continue");
          expect((await runtime.wait("lead", second, { timeoutMs: 5000 })).answer).toBe("Next");
          const count = turns.length;
          await runtime.close();
          runtime = await openRuntime(options);
          expect(await runtime.send("lead", "one", "Launch")).toBe(first);
          expect((await runtime.wait("lead", first, { timeoutMs: 5000 })).answer).toBe("Started");
          expect(turns).toHaveLength(count);
        } finally {
          release.resolve();
          await runtime.close();
        }
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("adopts a child, restores peer messages after restart, and accepts a new route", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped();
    const recovered = yield* fs.makeTempDirectoryScoped();
    const state = stateOf("tenant", "record");
    yield* fs.makeDirectory(recovered + state, { recursive: true });
    yield* Effect.promise(async () => {
      const accepted = Promise.withResolvers<string>();
      let resumed: string | undefined;
      let editorId: string | undefined;
      const messages: JobTurn[] = [];
      const options: RuntimeOptions = {
        directory,
        scopeId: "tenant",
        projectId: "record",
        title: "Report",
        routes: [lead, reviewer, editor],
        async execute(turn) {
          if (turn.completion) return "Observed";
          if (turn.provider === "claudeAgent" && turn.threadId !== "report") {
            await turn.send({
              key: "question",
              threadId: await accepted.promise,
              text: "Which field?",
            });
          }
          if (turn.provider === "codex" && turn.text.includes("Which field?")) messages.push(turn);
          if (turn.provider !== "pi") return turn.model;
          const child = await turn.delegate({
            key: "stable",
            title: "Review",
            task: "Review",
            route: reviewer,
          });
          if (turn.restartOf) {
            resumed = child;
            editorId = await turn.delegate({
              key: "editor",
              title: "Edit",
              task: "Amend",
              route: editor,
            });
            return "Adopted";
          }
          accepted.resolve(child);
          return new Promise((_, reject) =>
            turn.signal.addEventListener("abort", () => reject(turn.signal.reason), {
              once: true,
            }),
          );
        },
      };
      let runtime = await openRuntime(options);
      try {
        await runtime.create("report", "Report", lead);
        const original = await runtime.send("report", "launch", "Launch");
        const expected = await accepted.promise;
        copyLiveState(directory + state, recovered + state);
        await runtime.close();
        runtime = await openRuntime({ ...options, directory: recovered });
        expect(await runtime.send("report", "launch", "Launch")).toBe(original);
        await runtime.wait("report", original, {
          timeoutMs: 10000,
          untilDelegatedWorkSettled: true,
        });
        expect(resumed).toBe(expected);
        expect(messages).toMatchObject([{ threadId: expected, senderThreadId: editorId }]);
        const next = await runtime.send("report", "more", "Next", editor);
        expect((await runtime.wait("report", next, { timeoutMs: 10000 })).answer).toBe(
          editor.model,
        );
      } finally {
        await runtime.close();
      }
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

type Item = { id: string; type: string; status: string; runId: string; text?: string };
const projectionOf = async (runtime: Runtime) => {
  const { item } = await runtime.snapshot("space");
  return (item as { projection: { turnItems: Item[]; providerTurns: { status: string }[] } })
    .projection;
};
const timeline = async (runtime: Runtime) => (await projectionOf(runtime)).turnItems;
/** A message joins a turn only once V2 records it as running. */
const untilRunning = (runtime: Runtime) =>
  vi.waitFor(
    async () => expect((await projectionOf(runtime)).providerTurns[0]?.status).toBe("running"),
    5000,
  );
const untilAborted = ({ signal }: JobTurn) =>
  new Promise<never>((_, reject) =>
    signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
  );
type StoredRun = { status: string; restartContinuationOfRunId?: string };
const storedRuns = (directory: string): StoredRun[] => {
  const store = new NodeSqlite.DatabaseSync(directory + "/statev2.sqlite", { readOnly: true });
  try {
    return store
      .prepare("SELECT payload_json FROM orchestration_v2_projection_runs")
      .all()
      .map((row) => JSON.parse(String(row.payload_json)));
  } finally {
    store.close();
  }
};
/**
 * Opens one thread whose worker takes messages. `crash` reopens the state a kill leaves.
 * With `during`, it kills that host too, as soon as a stored run matches.
 */
const withSpace = (
  execute: RuntimeOptions["execute"],
  use: (
    runtime: Runtime,
    crash: (during?: (run: StoredRun) => boolean) => Promise<Runtime>,
  ) => Promise<void>,
  route: Route = editor,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped();
    const recovered = yield* fs.makeTempDirectoryScoped();
    const again = yield* fs.makeTempDirectoryScoped();
    const state = stateOf("tenant", "space");
    yield* fs.makeDirectory(recovered + state, { recursive: true });
    yield* fs.makeDirectory(again + state, { recursive: true });
    yield* Effect.promise(async () => {
      const options: RuntimeOptions = {
        directory,
        scopeId: "tenant",
        projectId: "space",
        title: "Space",
        routes: [route],
        takesMessages: [editor.provider],
        execute,
      };
      let runtime = await openRuntime(options);
      try {
        await runtime.create("space", "Space", route);
        await use(runtime, async (during) => {
          copyLiveState(directory + state, recovered + state);
          await runtime.close();
          if (!during) return (runtime = await openRuntime({ ...options, directory: recovered }));
          const opening = openRuntime({ ...options, directory: recovered });
          await vi.waitUntil(() => storedRuns(recovered + state).some(during), {
            interval: 0,
            timeout: 5000,
          });
          copyLiveState(recovered + state, again + state);
          await (await opening).close();
          return (runtime = await openRuntime({ ...options, directory: again }));
        });
      } finally {
        await runtime.close();
      }
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));
const answer = async (runtime: Runtime, runId: string) =>
  (await runtime.wait("space", runId, { timeoutMs: 10000 })).answer;

it.live("shows each step once, in order, with the answer last and the next run after it", () => {
  const turns: JobTurn[] = [];
  return withSpace(
    async (turn) => {
      turns.push(turn);
      if (turn.text === "Next") {
        turn.step({ key: "0", kind: "message", status: "completed", text: "Next step" });
        return "Second";
      }
      for (let i = 0; i < 160; i++) {
        const step = { key: String(i), kind: "tool", name: "Read", input: { i } } as const;
        turn.step({ ...step, status: "running" });
        turn.step({ ...step, status: "completed", output: "ok" });
        turn.step({ ...step, status: "running" });
      }
      turn.step({ key: "note", kind: "message", status: "completed", text: "Nearly" });
      turn.step({ key: "open", kind: "tool", name: "Bash", input: {}, status: "running" });
      return "First";
    },
    async (runtime) => {
      const first = await runtime.send("space", "one", "Go");
      expect(await answer(runtime, first)).toBe("First");
      expect(turns[0]!.step({ key: "late", kind: "message", status: "completed", text: "" })).toBe(
        false,
      );
      const second = await runtime.send("space", "two", "Next");
      expect(await answer(runtime, second)).toBe("Second");
      const items = (await timeline(runtime)).filter(({ id }) => /^(step|answer):/.test(id));
      const [one, two] = turns.map(({ attemptId }) => attemptId);
      expect(items.map(({ id }) => id)).toEqual([
        ...Array.from({ length: 160 }, (_, i) => `step:${one}:${i}`),
        `step:${one}:note`,
        `step:${one}:open`,
        `answer:${one}`,
        `step:${two}:0`,
        `answer:${two}`,
      ]);
      expect(items.filter(({ status }) => status !== "completed")).toMatchObject([
        { id: `step:${one}:open`, status: "interrupted" },
      ]);
    },
  );
});

it.live(
  "answers a message sent mid-turn in that turn, or in the next one when it is missed",
  () => {
    const working = Promise.withResolvers<JobTurn>();
    const finish = Promise.withResolvers<void>();
    const seen: string[] = [];
    return withSpace(
      async (turn) => {
        if (turn.text !== "Go") return "Later: " + turn.text;
        working.resolve(turn);
        await vi.waitFor(() => expect(seen).toEqual(["Taken", "Missed"]), 5000);
        await finish.promise;
        return "Now";
      },
      async (runtime) => {
        const first = await runtime.send("space", "go", "Go");
        const turn = await working.promise;
        await untilRunning(runtime);
        turn.onMessage(({ messageId, text }) => {
          seen.push(text);
          if (text === "Taken") expect(turn.take(messageId)).toBe(true);
        });
        const queued = await runtime.send("space", "queued", "Queued");
        expect(queued).not.toBe(first);
        expect(await runtime.send("space", "taken", "Taken", undefined, "auto")).toBe(first);
        expect(await runtime.send("space", "missed", "Missed", undefined, "auto")).toBe(first);
        expect(turn.take("unknown")).toBe(false);
        finish.resolve();
        expect(await answer(runtime, first)).toBe("Now");
        const missed = await runtime.send("space", "missed", "Missed", undefined, "auto");
        expect(missed).not.toBe(first);
        expect(await answer(runtime, missed)).toBe("Later: Missed");
        expect(await answer(runtime, queued)).toBe("Later: Queued");
        expect(await runtime.send("space", "taken", "Taken", undefined, "auto")).toBe(first);
        expect(seen).toEqual(["Taken", "Missed"]);
      },
    );
  },
);

it.live("answers every waiting message after a kill, and keeps the two attempts apart", () => {
  const working = Promise.withResolvers<JobTurn>();
  const offered = Promise.withResolvers<void>();
  return withSpace(
    async (turn) => {
      if (turn.text === "Queued" || turn.text === "Sent mid-turn") return "Later: " + turn.text;
      turn.step({ key: "0", kind: "message", status: "running", text: "Working" });
      if (turn.restartOf) return "Continued";
      turn.onMessage(() => offered.resolve());
      working.resolve(turn);
      return untilAborted(turn);
    },
    async (runtime, crash) => {
      const first = await runtime.send("space", "go", "Go");
      const { attemptId } = await working.promise;
      await untilRunning(runtime);
      const queued = await runtime.send("space", "queued", "Queued");
      await runtime.send("space", "sent", "Sent mid-turn", undefined, "auto");
      await offered.promise;
      await vi.waitFor(async () =>
        expect(await timeline(runtime)).toContainEqual(
          expect.objectContaining({ id: `step:${attemptId}:0`, status: "running" }),
        ),
      );
      const after = await crash();
      expect(await answer(after, first)).toBe("Continued");
      expect(await answer(after, queued)).toBe("Later: Queued");
      const sent = await after.send("space", "sent", "Sent mid-turn", undefined, "auto");
      expect(await answer(after, sent)).toBe("Later: Sent mid-turn");
      const steps = (await timeline(after)).filter(({ id }) => id.startsWith("step:"));
      expect(steps).toHaveLength(2);
      expect(steps[0]).toMatchObject({ id: `step:${attemptId}:0`, status: "cancelled" });
      expect(steps[1]!.runId).not.toBe(steps[0]!.runId);
    },
  );
});

it.live("continues a turn when a second kill lands before its continuation starts", () => {
  const working = Promise.withResolvers<void>();
  return withSpace(
    async (turn) => {
      if (turn.text === "Queued") return "Later";
      if (turn.restartOf) return "Continued";
      working.resolve();
      return untilAborted(turn);
    },
    async (runtime, crash) => {
      const first = await runtime.send("space", "go", "Go");
      await working.promise;
      await untilRunning(runtime);
      const queued = await runtime.send("space", "queued", "Queued");
      const after = await crash(
        (run) => run.status === "starting" && run.restartContinuationOfRunId !== undefined,
      );
      expect(await answer(after, first)).toBe("Continued");
      expect(await answer(after, queued)).toBe("Later");
    },
  );
});

it.live("runs the messages that wait behind a failed turn", () => {
  const fail = Promise.withResolvers<void>();
  return withSpace(
    async ({ text }) => {
      if (text !== "Go") return "Later: " + text;
      await fail.promise;
      throw new Error("The worker stopped");
    },
    async (runtime) => {
      const first = await runtime.send("space", "go", "Go");
      const queued = await runtime.send("space", "queued", "Queued");
      fail.resolve();
      expect((await runtime.wait("space", first, { timeoutMs: 10000 })).status).toBe("failed");
      expect(await answer(runtime, queued)).toBe("Later: Queued");
    },
  );
});

it.live("runs a message whose turn had not started when the host was killed", () =>
  withSpace(
    async () => "Ran",
    async (runtime, crash) => {
      const first = await runtime.send("space", "go", "Go");
      expect(await answer(await crash(), first)).toBe("Ran");
    },
  ),
);

it.live("runs queued messages after a stop, and drops the one the job never took", () => {
  const offered = Promise.withResolvers<void>();
  return withSpace(
    async (turn) => {
      if (turn.text !== "Go") return "Later: " + turn.text;
      turn.onMessage(() => offered.resolve());
      return untilAborted(turn);
    },
    async (runtime) => {
      const first = await runtime.send("space", "go", "Go");
      await untilRunning(runtime);
      const queued = await runtime.send("space", "queued", "Queued");
      const sent = () => runtime.send("space", "sent", "Sent", undefined, "auto");
      expect(await sent()).toBe(first);
      await offered.promise;
      await runtime.stop("space", first);
      expect(await answer(runtime, queued)).toBe("Later: Queued");
      expect(await sent()).toBe(first);
      expect(await runtime.wait("space", first, { timeoutMs: 10000 })).toMatchObject({
        status: "interrupted",
        answer: null,
      });
    },
  );
});

it.live("queues a message for a worker that takes none, and leaves its running job alone", () => {
  const working = Promise.withResolvers<JobTurn>();
  const finish = Promise.withResolvers<void>();
  return withSpace(
    async (turn) => {
      if (turn.text !== "Go") return "Later: " + turn.text;
      working.resolve(turn);
      await finish.promise;
      return "Now";
    },
    async (runtime) => {
      const first = await runtime.send("space", "go", "Go");
      const { signal } = await working.promise;
      await untilRunning(runtime);
      const sent = await runtime.send("space", "sent", "Sent", undefined, "auto");
      expect(sent).not.toBe(first);
      expect(signal.aborted).toBe(false);
      finish.resolve();
      expect(await answer(runtime, first)).toBe("Now");
      expect(await answer(runtime, sent)).toBe("Later: Sent");
    },
    reviewer,
  );
});

it("keeps the lead route's provider and model", () => {
  expect(lead.provider).toBe("pi");
  expect(lead.model).toBe("lead");
});
