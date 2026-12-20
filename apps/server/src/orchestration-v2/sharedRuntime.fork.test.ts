import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, FileSystem } from "effect";
import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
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
          await expect(
            runtime.create("unknown", "Unknown", { ...lead, model: "unavailable" }),
          ).rejects.toThrow("Route unavailable");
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
          ).rejects.toThrow();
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
