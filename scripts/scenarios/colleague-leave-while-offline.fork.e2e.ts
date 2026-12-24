// Fork-only (colleague-collab): leaving a colleague's thread while their machine is offline.
import * as NodeNet from "node:net";

import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { T3_HOME } from "../e2e.config.ts";
import { makeColleaguesFork, startServersFork } from "./colleagues.fork.ts";
import { makeState, rpcClient, runPromise, test, WEB } from "./t3.ts";

/** An address for a server that drops off the network and comes back, as a laptop's does. */
async function reachableFork() {
  let target = 0;
  const sockets = new Set<NodeNet.Socket>();
  const proxy = NodeNet.createServer((client) => {
    const server = NodeNet.connect(target, "127.0.0.1");
    for (const [from, to] of [
      [client, server],
      [server, client],
    ] as const) {
      sockets.add(from);
      from.pipe(to);
      from.on("error", () => to.destroy());
      from.on("close", () => {
        sockets.delete(from);
        to.destroy();
      });
    }
  });
  const listen = (port: number) =>
    new Promise<void>((resolve) => {
      if (proxy.listening) resolve();
      else proxy.listen(port, "127.0.0.1", resolve);
    });
  await listen(0);
  const { port } = proxy.address() as NodeNet.AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    leadsTo: (origin: string) => {
      target = Number(new URL(origin).port);
    },
    online: () => listen(port),
    offline: () =>
      new Promise<void>((resolve) => {
        proxy.close(() => resolve());
        for (const socket of sockets) socket.destroy();
      }),
  };
}

test(
  "Leaving an offline colleague's thread takes it off my list and tells them once they are back",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await t3.project("mine");
    const origin = app.baseUrl ?? "";
    const network = await reachableFork();
    const { servers, stop } = await startServersFork(origin, [
      { name: "Alice", linkOrigin: network.origin },
    ]);
    const [server] = servers;
    if (server === undefined) throw new Error("Alice's server did not start.");
    network.leadsTo(server.origin);
    try {
      const alice = { ...server, origin: network.origin };
      const colleagues = await makeColleaguesFork(alice, { home: T3_HOME, origin, name: "Bob" });
      try {
        const state = makeState(alice.home).state;
        const title = "Alice's design review";
        const thread = await state.thread({
          project: await state.project("alice-work"),
          title,
          messages: ["Review the onboarding copy"],
        });
        const threadId = ThreadId.make(thread.threadId);
        await t3.open();
        await expect(screen.getByText("mine", { exact: true }).first()).toBeVisible({
          timeout: 90_000,
        });
        await runPromise(
          Effect.gen(function* () {
            const host = yield* rpcClient(alice.home, server.origin);
            yield* host["colleague.shareThreadFork"]({ threadId, subject: colleagues.atSharer });
          }).pipe(Effect.scoped),
        );
        const row = screen.getByText(title, { exact: true }).first();
        await expect(row).toBeVisible({ timeout: 20_000 });
        await row.tap();
        const main = screen.getByRole("main");
        await expect(main.getByText("Review the onboarding copy")).toBeVisible();

        await network.offline();
        await expect(main.getByText(/is offline/).first()).toBeVisible({ timeout: 20_000 });
        // A reload leaves this app without Alice's word on what Bob may do there.
        await browser.reload();
        await expect(main.getByText(/is offline/).first()).toBeVisible({ timeout: 30_000 });
        await app.screenshot("offline");
        const leave = screen.getByRole("button", { name: "Leave thread" }).first();
        await row.hover();
        await leave.tap();
        await expect(screen.getByText("You'll leave when Alice is back")).toBeVisible();
        await app.screenshot("left-while-offline");
        await expect(leave).toHaveCount(0);

        await screen.getByRole("button", { name: "Undo", exact: true }).tap();
        await expect(leave).toHaveCount(1);
        // The composer leaves and undoes too; the last leave waits for Alice.
        const composerLeave = main.getByRole("button", { name: "Leave", exact: true });
        await composerLeave.tap();
        await expect(leave).toHaveCount(0);
        await main.getByRole("button", { name: "Undo leave" }).tap();
        await expect(leave).toHaveCount(1);
        await composerLeave.tap();
        await expect(leave).toHaveCount(0);

        await network.online();
        // Alice's server hears of it: Bob is off the thread there.
        await runPromise(
          Effect.gen(function* () {
            const host = yield* rpcClient(alice.home, server.origin);
            yield* host["collaborator.subscribeThreadSharesFork"]({ threadId }).pipe(
              Stream.filter(({ sharedWith }) => sharedWith.length === 0),
              Stream.runHead,
              Effect.timeout("25 seconds"),
            );
          }).pipe(Effect.scoped),
        );
        // The leave is done, so its toast no longer offers to undo it.
        await expect(screen.getByText("You'll leave when Alice is back")).toHaveCount(0);
        await app.screenshot("alice-back");
      } finally {
        await network.online();
        await colleagues.remove();
      }
    } finally {
      await network.offline();
      await stop();
    }
  },
);
