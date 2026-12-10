// Fork-only (colleague-collab): a baseline for scenarios with several people's servers.
import { ThreadId } from "@t3tools/contracts";
import { expect } from "e2e";
import * as Effect from "effect/Effect";

import { T3_HOME } from "../e2e.config.ts";
import { makeColleaguesFork, startServersFork } from "./colleagues.fork.ts";
import { makeState, rpcClient, runPromise, test, WEB } from "./t3.ts";

test("A thread a colleague shares arrives in my sidebar", WEB, async ({ t3, app, screen }) => {
  await t3.project("mine");
  const origin = app.baseUrl ?? "";
  const { servers, stop } = await startServersFork(origin, [{ name: "Alice" }]);
  try {
    const [alice] = servers;
    if (alice === undefined) throw new Error("Alice's server did not start.");
    const me = { home: T3_HOME, origin, name: "Bob" };
    const colleagues = await makeColleaguesFork(alice, me);
    try {
      const project = await makeState(alice.home).state.project("alice-work");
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
    } finally {
      await colleagues.remove();
    }
    // Every scenario shares this server: Bob's name must not outlive this one.
    const settings = await runPromise(
      Effect.flatMap(rpcClient(T3_HOME, origin), (client) => client["server.getSettings"]({})).pipe(
        Effect.scoped,
      ),
    );
    expect(settings.displayNameFork ?? "").toBe("");
  } finally {
    await stop();
  }
});
