// Fork-only (colleague-collab): a colleague's row says each machine is Online or Offline, and the
// person Active now while an app of theirs is attached here, else when one last was.
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect } from "e2e";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { T3_HOME } from "../e2e.config.ts";
import {
  type ColleagueServerFork,
  makeColleaguesFork,
  startServersFork,
} from "./colleagues.fork.ts";
import { environmentId, makeState, rpcClient, runPromise, test, WEB } from "./t3.ts";
import { rpcClientAsFork } from "./t3.fork.ts";

const decodePairing = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ credential: Schema.String })),
);

/** Labs on, and the owner named Jordon on each machine, not the host's git user.name. */
const setUpMachineFork = Effect.fn("scenario.setUpMachineFork")(function* (
  machine: ColleagueServerFork,
) {
  const client = yield* rpcClient(machine.home, machine.origin);
  yield* client["server.updateSettings"]({
    patch: { linkedEnvironmentsEnabled: true, displayNameFork: "Jordon" },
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

/** `from` links `to` full-access, as Settings → Environments does, and marks it mine. */
const linkFork = Effect.fn("scenario.linkFork")(function* (
  from: ColleagueServerFork,
  to: ColleagueServerFork,
) {
  const pairing = yield* makeState(to.home).cli(["auth", "pairing", "create", "--json"]);
  const { credential } = yield* decodePairing(pairing.stdout);
  const client = yield* rpcClient(from.home, from.origin);
  yield* client["peerLinks.link"]({
    url: to.origin,
    pairingCode: credential,
    access: "full-access",
  });
  // Marking syncs at once, so a colleague saved on one machine reaches the other.
  yield* client["colleague.markMineFork"]({
    environmentId: EnvironmentId.make(yield* environmentId(to.origin)),
    mine: true,
  });
});

test(
  "A colleague's row says Online and Active, not Not connected",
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
        const link = Effect.all([
          setUpMachineFork(laptop),
          setUpMachineFork(desktop),
          linkFork(laptop, desktop),
          linkFork(desktop, laptop),
        ]);
        await runPromise(link.pipe(Effect.scoped));
        const desktopRow = screen.getByText(/\bdesktop\b/).first();
        await expect(desktopRow).toBeVisible({ timeout: 30_000 });
        const sharedThreads = screen.getByRole("list", {
          name: "Threads shared with Jordon",
          exact: true,
        });
        await expect(sharedThreads).toBeVisible({ timeout: 30_000 });
        await desktopRun.stop();
        await desktopRow.scrollIntoView();
        // Before: "Jordon → you  Not connected" beside links that work.
        await expect(
          screen.getByText(/^(Offline|Reconnecting|Connection failed)$/).first(),
        ).toBeVisible({ timeout: 30_000 });
        await app.screenshot("no-app-attached");
        await browser.setViewport({ width: 390, height: 844 });
        await desktopRow.scrollIntoView();
        await app.screenshot("no-app-attached-phone");
        await browser.setViewport({ width: 1280, height: 800 });
        await expect(screen.getByText(/Not connected/)).toHaveCount(0);
        await expect(sharedThreads).toContainText(title);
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
              await expect(screen.getByText(/Active now/)).toBeVisible({ timeout: 10_000 });
              await app.screenshot("active-now");
            });
          }).pipe(Effect.scoped),
        );
        // Times out unless the second close stored a later time than the first.
        await runPromise(lastSeenAfterFork(origin, firstSeen));
        await expect(screen.getByText(/Last active just now/)).toBeVisible({ timeout: 10_000 });
        await expect(screen.getByText(/laptop\s*Online/).first()).toBeVisible();
        await expect(screen.getByText(/desktop\s*Offline/).first()).toBeVisible();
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
