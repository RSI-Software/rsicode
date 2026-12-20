import * as NodeSqlite from "node:sqlite";
import { linkedSnapshotHash } from "../peer/linkedSnapshotHash.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, FileSystem } from "effect";
import { it } from "@effect/vitest";
import { expect, vi } from "vite-plus/test";
import { openRuntime, type JobTurn, type RuntimeOptions } from "./sharedRuntime.fork.ts";

const lead = { provider: "pi", model: "lead" } as const;
const editor = { provider: "claudeAgent", model: "edit" } as const;
const reviewer = { provider: "codex", model: "review" } as const;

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
    const state = linkedSnapshotHash(JSON.stringify(["tenant", "record"])) + "/userdata";
    yield* fs.makeDirectory(recovered + "/" + state, { recursive: true });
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
        // A graceful shutdown stops provider sessions. Copy the live database at the crash point.
        const source = new NodeSqlite.DatabaseSync(directory + "/" + state + "/statev2.sqlite", {
          readOnly: true,
        });
        try {
          source.prepare("VACUUM INTO ?").run(recovered + "/" + state + "/statev2.sqlite");
        } finally {
          source.close();
        }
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
