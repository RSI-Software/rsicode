// Fork-only (colleague-collab): a colleague's row shows one status for the person: Online while a
// machine or an app of theirs is live here, else Last active from their last visit, else Offline.
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect } from "e2e";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { T3_HOME } from "../e2e.config.ts";
import {
  type ColleagueServerFork,
  makeColleaguesFork,
  startServersFork,
} from "./colleagues.fork.ts";
import { rpcClient, runPromise, test, WEB } from "./t3.ts";
import { rpcClientAsFork } from "./t3.fork.ts";

/** The owner named Jordon on each machine, not the host's git user.name. */
const setUpMachineFork = Effect.fn("scenario.setUpMachineFork")(function* (
  machine: ColleagueServerFork,
) {
  const client = yield* rpcClient(machine.home, machine.origin);
  yield* client["server.updateSettings"]({
    patch: { displayNameFork: "Jordon" },
  });
});

/** Sam's stored last seen for Jordon, once it is later than `after`. */
const lastSeenAfterFork = (origin: string, after: string) =>
  Effect.flatMap(rpcClient(T3_HOME, origin), (sam) =>
    sam["colleague.subscribeFork"]({}).pipe(
      Stream.map((colleagues) =>
        colleagues.reduce((latest, { lastSeenAt }) => {
          const at = lastSeenAt ?? "";
          return at > latest ? at : latest;
        }, ""),
      ),
      Stream.filter((latest) => latest > after),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
      Effect.timeout(Duration.seconds(10)),
    ),
  ).pipe(Effect.scoped);

/** My app copies the colleague `from` saved to `to`: invite there, `from` vouches, connect there. */
const copyColleagueFork = Effect.fn("scenario.copyColleagueFork")(function* (
  from: ColleagueServerFork,
  to: ColleagueServerFork,
) {
  const holder = yield* rpcClient(from.home, from.origin);
  const target = yield* rpcClient(to.home, to.origin);
  const [colleague] = yield* holder["colleague.subscribeFork"]({}).pipe(
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );
  if (colleague === undefined) return yield* Effect.die(new Error("Nothing to copy."));
  const { grantId, ...grant } = yield* target["colleague.inviteFork"]({
    environmentId: colleague.environmentId,
    name: colleague.name,
    savedAt: colleague.savedAt,
    linkBaseUrl: to.origin,
  });
  const vouched = yield* holder["colleague.vouchFork"]({
    environmentId: colleague.environmentId,
    grant,
  });
  yield* target["colleague.connectFork"]({
    subject: grant.subject,
    name: colleague.name,
    grant: vouched,
    ...(grantId === undefined ? {} : { grantId }),
  });
});

test(
  "A colleague's row says one status: Online, then Last active",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("mine");
    await t3.open("/settings/access");
    await expect(screen.getByText("Invite colleague", { exact: true }).first()).toBeVisible({
      timeout: 90_000,
    });
    const origin = app.baseUrl ?? "";
    // Apart, so the desktop can go offline alone.
    const laptopRun = await startServersFork(origin, [{ name: "Jordon", label: "laptop" }]);
    const desktopRun = await startServersFork(origin, [{ name: "Jordon", label: "desktop" }]).catch(
      (error: unknown) => laptopRun.stop().then(() => Promise.reject(error)),
    );
    try {
      const [laptop] = laptopRun.servers;
      const [desktop] = desktopRun.servers;
      if (laptop === undefined || desktop === undefined) throw new Error("A server did not start.");
      const jordon = await makeColleaguesFork({ home: T3_HOME, origin, name: "Sam" }, laptop);
      try {
        // A live share, so the row is checked while sharing works.
        const title = "Launch checklist";
        const threadId = ThreadId.make(
          (await t3.thread({ project, title, messages: ["Draft the launch checklist"] })).threadId,
        );
        await runPromise(
          Effect.flatMap(rpcClient(T3_HOME, origin), (sam) =>
            sam["colleague.shareThreadFork"]({ threadId, subject: jordon.atSharer }),
          ).pipe(Effect.scoped),
        );
        const copy = Effect.all([
          setUpMachineFork(laptop),
          setUpMachineFork(desktop),
          copyColleagueFork(laptop, desktop),
        ]);
        await runPromise(copy.pipe(Effect.scoped));
        const desktopRow = screen.getByText(/\bdesktop\b/).first();
        await expect(desktopRow).toBeVisible({ timeout: 30_000 });
        // Jordon's row alone: the sidebar behind Settings lists the shared thread too.
        const row = browser.locator(`div:has(> ul[aria-label="Jordon's machines"])`);
        // "Active now" too, with its old ", " separator: the second label must not come back.
        const status = row.getByText(/^(Online|Offline|(, )?Active now|Last active .+)$/);
        await desktopRun.stop();
        await desktopRow.scrollIntoView();
        // Before: "Jordon → you  Not connected" beside links that work. The laptop keeps them Online.
        await expect(row.getByText("Online", { exact: true })).toBeVisible({ timeout: 30_000 });
        await expect(status).toHaveCount(1);
        await app.screenshot("no-app-attached");
        await browser.setViewport({ width: 390, height: 844 });
        await desktopRow.scrollIntoView();
        await app.screenshot("no-app-attached-phone");
        await browser.setViewport({ width: 1280, height: 800 });
        await expect(screen.getByText(/Not connected/)).toHaveCount(0);
        await expect(row.getByText(title, { exact: false })).toHaveCount(0);
        // The invite's own socket already stamped one; the close below must store a later one.
        const firstSeen = await runPromise(lastSeenAfterFork(origin, ""));
        await runPromise(
          Effect.gen(function* () {
            // Jordon's app attaches here with the token their machine keeps for Sam's, and opens
            // the shared thread.
            const as = yield* rpcClientAsFork(origin, jordon.tokenAtSharer);
            const opened = yield* as["orchestration.getThreadProjection"]({ threadId });
            yield* Effect.promise(async () => {
              expect(opened.thread.title).toBe(title);
              await expect(row.getByText("Online", { exact: true })).toBeVisible({
                timeout: 10_000,
              });
              await expect(status).toHaveCount(1);
              await app.screenshot("active-now");
            });
          }).pipe(Effect.scoped),
        );
        // Times out unless the second close stored a later time than the first.
        await runPromise(lastSeenAfterFork(origin, firstSeen));
        // With every machine of theirs off, the one status falls back to their last visit.
        // Switched off, not stopped: removing the colleague below still needs the laptop.
        await screen.getByRole("switch", "Switch off laptop").click();
        await expect(row.getByText(/^Last active just now$/)).toBeVisible({ timeout: 30_000 });
        await expect(status).toHaveCount(1);
        await app.screenshot("last-active");
        await browser.setViewport({ width: 390, height: 844 });
        await desktopRow.scrollIntoView();
        await app.screenshot("last-active-phone");
      } finally {
        await jordon.remove();
      }
    } finally {
      await Promise.all([laptopRun.stop(), desktopRun.stop()]);
    }
  },
);
