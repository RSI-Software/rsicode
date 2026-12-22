// Fork-only (colleague-collab): a colleague is a person I pair with, and their machines are theirs.
// Their server also refuses my settings, thread starts, and PR requests, so the settings scope,
// Load balancing, and Pull request sharing list only my own machines.
import { expect } from "e2e";

import { T3_HOME } from "../e2e.config.ts";
import { makeColleaguesFork, startServersFork } from "./colleagues.fork.ts";
import { startSecondServer } from "./second-server.ts";
import { test, WEB } from "./t3.ts";

test(
  "the settings scope, Load balancing, and Pull request sharing list only my own machines",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await t3.project("mine");
    const origin = app.baseUrl ?? "";
    const second = startSecondServer(origin);
    try {
      const { servers, stop } = await startServersFork(origin, [{ name: "Alice" }]);
      try {
        const [alice] = servers;
        if (alice === undefined) throw new Error("Alice's server did not start.");
        const colleagues = await makeColleaguesFork(alice, { home: T3_HOME, origin, name: "Bob" });
        try {
          const { host, token } = await second.ready;
          await browser.setViewport({ width: 1280, height: 1700 });
          await t3.open();
          await app.open("/settings/connections");
          const add = screen.getByRole("button", "Add environment");
          await add.waitFor({ timeout: 60_000 });
          await add.tap();
          const dialog = screen.getByRole("dialog");
          await dialog.getByPlaceholder("backend.example.com").fill(host);
          await dialog.getByPlaceholder("PAIRCODE").fill(token);
          await dialog.getByRole("button", "Add environment").tap();
          await expect(dialog.getByPlaceholder("PAIRCODE")).toHaveCount(0, { timeout: 60_000 });
          // Alice's machine is saved here once its switch shows under her in Colleagues.
          await app.open("/settings/access");
          await screen
            .getByRole("list", "Alice's machines")
            .getByRole("switch", "Switch off Scenario")
            .waitFor({ timeout: 90_000 });
          await app.open("/settings/connections");
          await screen.getByRole("button", "List", { exact: true }).tap({ timeout: 30_000 });

          await screen.getByRole("button", /^Load balancing/).tap();
          await screen.getByRole("button", /^Pull request sharing/).tap();
          const own = (suffix: string) =>
            screen.getByRole("combobox", `Scenario ${suffix}`, { exact: true });
          await expect(own("load preference")).toHaveCount(2, { timeout: 20_000 });
          await expect(own("pull request routing")).toHaveCount(2);
          // Both sections animate open; the capture waits until they finish.
          await browser.evaluate(async () => {
            await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
            await Promise.allSettled(
              document.getAnimations().map((animation) => animation.finished),
            );
            return null;
          });
          await app.screenshot("own-machines-only");
          await expect(screen.getByRole("combobox", /^Alice .*load preference$/)).toHaveCount(0);
          await expect(screen.getByRole("combobox", /^Alice .*pull request routing$/)).toHaveCount(
            0,
          );

          await t3.open("/settings/providers");
          await screen.getByRole("button", /^Environment scope/).tap({ timeout: 30_000 });
          await expect(screen.getByRole("menuitemradio", /^Scenario/)).toHaveCount(2, {
            timeout: 20_000,
          });
          await app.screenshot("settings-scope");
          await expect(screen.getByRole("menuitemradio", /Alice/)).toHaveCount(0);
        } finally {
          await colleagues.remove();
        }
      } finally {
        await stop();
      }
    } finally {
      await second.stop();
    }
  },
);
