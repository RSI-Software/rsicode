// Fork-only (colleague-collab): a colleague's machines leave Environments and live under the
// person in Colleagues, where they turn off, back on, and are removed from this device.
import { expect } from "e2e";

import { T3_HOME } from "../e2e.config.ts";
import { makeColleaguesFork, startServersFork } from "./colleagues.fork.ts";
import { test, WEB } from "./t3.ts";

test(
  "A colleague's machines live under the person in Colleagues, not in Environments",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await t3.project("mine");
    const origin = app.baseUrl ?? "";
    const { servers, stop } = await startServersFork(origin, [{ name: "Sam" }]);
    try {
      const [sam] = servers;
      if (sam === undefined) throw new Error("Sam's server did not start.");
      const colleagues = await makeColleaguesFork(sam, { home: T3_HOME, origin, name: "Alex" });
      try {
        await browser.setViewport({ width: 1280, height: 1000 });
        await t3.open("/settings/access");
        const machines = screen.getByRole("list", "Sam's machines");
        const machine = machines.getByRole("listitem");
        // Paired by the colleague sync: its switch shows once the catalog holds it.
        const switchOff = machines.getByRole("switch", "Switch off Scenario");
        await expect(switchOff).toBeVisible({ timeout: 90_000 });
        await expect(screen.getByText("Online", { exact: true })).toBeVisible({
          timeout: 30_000,
        });

        await t3.open("/settings/connections");
        await screen.getByRole("button", "List", { exact: true }).click({ timeout: 30_000 });
        // Sam's machine was the only saved one; this app's own machine is never listed.
        await expect(screen.getByText("No saved remote environments")).toBeVisible();
        await expect(screen.getByText("Sam", { exact: false })).toHaveCount(0);
        await app.screenshot("environments");

        await screen.getByRole("link", "Open Colleagues", { exact: true }).click();
        await expect(switchOff).toBeVisible({ timeout: 30_000 });
        await app.screenshot("colleagues");

        await switchOff.click();
        const switchOn = machines.getByRole("switch", "Switch on Scenario");
        await expect(switchOn).toBeVisible();
        await expect(screen.getByText(/^(Offline|Last active .+)$/)).toBeVisible();
        // The switch's colour transition outlasts its state change; capture it settled.
        await browser.evaluate(async () => {
          const switches = [...document.querySelectorAll('[role="switch"]')];
          const transitions = switches.flatMap((node) => node.getAnimations({ subtree: true }));
          await Promise.all(transitions.map((transition) => transition.finished));
          return null;
        });
        await app.screenshot("colleague-off");
        await switchOn.click();
        await expect(switchOff).toBeVisible();
        await expect(screen.getByText("Online", { exact: true })).toBeVisible({
          timeout: 30_000,
        });

        await machines.getByRole("button", "More actions for Scenario").click();
        await screen.getByRole("menuitem", "Remove from this device…").click();
        const dialog = screen.getByRole("alertdialog");
        await dialog.getByText("Sam stays a colleague", { exact: false }).waitFor();
        await dialog.getByRole("button", "Confirm", { exact: true }).click();
        const removed = machine.getByText("Removed from this device", { exact: true });
        await expect(removed).toBeVisible({ timeout: 30_000 });
        // A reload runs the colleague sync afresh; a removed machine must not pair again.
        await t3.open("/settings/access");
        await expect(removed).toBeVisible({ timeout: 30_000 });
        await expect(switchOff).toHaveCount(0);
        // Its catalog entry is gone: the row falls back to its place, never its address.
        await expect(machine.getByText("Scenario", { exact: false })).toHaveCount(0);
        await expect(machine.getByText("Machine 1", { exact: true })).toBeVisible();
        await expect(machine.getByText(new URL(sam.origin).host, { exact: false })).toHaveCount(0);
        await app.screenshot("colleague-removed");

        await machines.getByRole("button", "Add back", { exact: true }).click();
        await expect(switchOff).toBeVisible({ timeout: 60_000 });
      } finally {
        await colleagues.remove();
      }
    } finally {
      await stop();
    }
  },
);
