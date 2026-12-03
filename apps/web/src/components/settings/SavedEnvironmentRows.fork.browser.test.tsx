import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { render } from "../../../test/render";
import { SavedBackendListRow } from "./SavedEnvironmentRows";

vi.mock(import("../../state/colleagues.fork"), async (original) => ({
  ...(await original()),
  colleagueNamesAtomFork: Atom.make(new Map([[EnvironmentId.make("alex-laptop"), "Alex"]])),
}));

const renderRow = (id: string, label: string) => {
  const environmentId = EnvironmentId.make(id);
  return render(
    <AppAtomRegistryProvider>
      <SavedBackendListRow
        environment={{
          environmentId,
          label,
          displayUrl: "http://localhost:12345",
          relayManaged: false,
          entry: {
            target: new PrimaryConnectionTarget({
              environmentId,
              label: id,
              httpBaseUrl: "http://localhost:12345",
              wsBaseUrl: "ws://localhost:12345/ws",
            }),
            profile: Option.none(),
            enabled: true,
          },
          connection: { phase: "connected", error: null, traceId: null },
          refusedRouteIds: [],
          serverConfig: null,
        }}
        removingEnvironmentId={null}
        onSetEnabled={() => {}}
        onRemove={() => {}}
        onAddRoute={() => {}}
      />
    </AppAtomRegistryProvider>,
  );
};

const machineIcon = (container: HTMLElement) =>
  container.querySelector<SVGElement>(":scope > div > svg");

describe("SavedBackendListRow", () => {
  it("renames a colleague's machine from its own label, not the name shown before it", async () => {
    await using screen = await renderRow("alex-laptop", "Alex · alex-laptop");
    await screen.getByRole("button", { name: "More actions for Alex · alex-laptop" }).click();
    await page.getByRole("menuitem", { name: "Rename…" }).click();
    await expect.element(page.getByRole("textbox", { name: "Label" })).toHaveValue("alex-laptop");
  });

  it("shows the person's face on a colleague's machine and the icon on mine", async () => {
    {
      await using screen = await renderRow("alex-laptop", "Alex · alex-laptop");
      await expect.element(screen.getByText("A", { exact: true })).toBeVisible();
      expect(getComputedStyle(machineIcon(screen.container)!).display).toBe("none");
    }
    await using screen = await renderRow("my-box", "my-box");
    expect(getComputedStyle(machineIcon(screen.container)!).display).not.toBe("none");
  });
});
