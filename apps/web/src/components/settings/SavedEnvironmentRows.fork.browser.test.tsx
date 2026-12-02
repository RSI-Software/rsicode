import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { render } from "../../../test/render";
import { SavedBackendListRow } from "./SavedEnvironmentRows";

describe("SavedBackendListRow", () => {
  it("renames a colleague's machine from its own label, not the name shown before it", async () => {
    const environmentId = EnvironmentId.make("alex-laptop");
    await using screen = await render(
      <AppAtomRegistryProvider>
        <SavedBackendListRow
          environment={{
            environmentId,
            label: "Alex · alex-laptop",
            displayUrl: "http://localhost:12345",
            relayManaged: false,
            entry: {
              target: new PrimaryConnectionTarget({
                environmentId,
                label: "alex-laptop",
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
    await screen.getByRole("button", { name: "More actions for Alex · alex-laptop" }).click();
    await page.getByRole("menuitem", { name: "Rename…" }).click();
    await expect.element(page.getByRole("textbox", { name: "Label" })).toHaveValue("alex-laptop");
  });
});
