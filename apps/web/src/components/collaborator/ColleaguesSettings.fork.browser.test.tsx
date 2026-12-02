import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { ConnectionsSettings } from "../settings/ConnectionsSettings";

it("Sharing & access with every machine off still says why colleagues do not show", async () => {
  // Before: only "No environment selected" showed, with no word on colleagues.
  await using screen = await render(<ConnectionsSettings view="access" />);
  await expect.element(screen.getByText("No environment selected")).toBeVisible();
  await expect
    .element(screen.getByText(/No machine of yours that keeps colleagues is connected/))
    .toBeVisible();
});
