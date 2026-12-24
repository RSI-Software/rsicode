// Fork-only (colleague-collab): a baseline for scenarios with several people's servers.
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect } from "e2e";
import * as Effect from "effect/Effect";

import { T3_HOME } from "../e2e.config.ts";
import { makeColleaguesFork, startServersFork } from "./colleagues.fork.ts";
import { makeState, rpcClient, runPromise, test, WEB } from "./t3.ts";

test(
  "A thread a colleague shares arrives in my sidebar, its project not in my picker",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await t3.project("mine");
    const origin = app.baseUrl ?? "";
    const { servers, stop } = await startServersFork(origin, [{ name: "Alice" }]);
    try {
      const [alice] = servers;
      if (alice === undefined) throw new Error("Alice's server did not start.");
      const me = { home: T3_HOME, origin, name: "Bob" };
      const colleagues = await makeColleaguesFork(alice, me);
      try {
        const project = await makeState(alice.home).state.project("alice-work", {
          ".git/config": '[remote "origin"]\n\turl = https://github.com/scenario/alice-work.git\n',
        });
        const title = "Alice's design review";
        const thread = await makeState(alice.home).state.thread({
          project,
          title,
          messages: ["Review the onboarding copy"],
        });
        await t3.open();
        // A cold dev boot on a busy machine outlasts the arrival timeout: share once it is up.
        await expect(screen.getByText("mine", { exact: true }).first()).toBeVisible({
          timeout: 90_000,
        });
        await runPromise(
          Effect.gen(function* () {
            const host = yield* rpcClient(alice.home, alice.origin);
            yield* host["colleague.shareThreadFork"]({
              threadId: ThreadId.make(thread.threadId),
              subject: colleagues.atSharer,
            });
          }).pipe(Effect.scoped),
        );
        await expect(screen.getByText(title, { exact: true })).toBeVisible({ timeout: 20_000 });
        await app.screenshot("shared-thread-arrived");
        // Only my projects can start a thread, though Alice's holds the newest one.
        const main = screen.getByRole("main");
        const mineDraft = main.getByText("mine", { exact: true }).last();
        await screen.getByText(title, { exact: true }).tap();
        await expect(main.getByText("Review the onboarding copy")).toBeVisible();
        await browser.keyboard.press("ControlOrMeta+Shift+N");
        await expect(main.getByText("New thread", { exact: true })).toBeVisible();
        await app.screenshot("new-thread-from-theirs");
        await expect(mineDraft).toBeVisible();
        await t3.open("/");
        await expect(main.getByText("New thread", { exact: true })).toBeVisible({
          timeout: 60_000,
        });
        await app.screenshot("home-draft-project");
        await expect(mineDraft).toBeVisible();
        await mineDraft.tap();
        await expect(screen.getByRole("option", { name: /mine/ })).toBeVisible();
        await app.screenshot("new-thread-projects");
        await expect(screen.getByRole("option", { name: /alice-work/ })).toHaveCount(0);
        // A link to a repository only Alice has offers me a clone, never a draft elsewhere.
        await t3.open("/new?repo=scenario/alice-work&prompt=Review");
        await expect(screen.getByText("You don't have scenario/alice-work")).toBeVisible({
          timeout: 60_000,
        });
        await app.screenshot("link-to-their-repository");
      } finally {
        await colleagues.remove();
      }
      // Every scenario shares this server: Bob's name must not outlive this one.
      const settings = await runPromise(
        Effect.flatMap(rpcClient(T3_HOME, origin), (client) =>
          client["server.getSettings"]({}),
        ).pipe(Effect.scoped),
      );
      expect(settings.displayNameFork ?? "").toBe("");
    } finally {
      await stop();
    }
  },
);
