import { describe, expect, it } from "vite-plus/test";

import { searchSettings } from "./settingsSearch";

// The upstream search suite keeps upstream text; fork-only search expectations live here.
describe("searchSettings (fork)", () => {
  it("routes where links open to the browser page", () => {
    expect(searchSettings("open links in")[0]).toMatchObject({
      id: "browser-link-target",
      to: "/settings/browser",
    });
    expect(
      searchSettings("external links").find(({ id }) => id === "browser-link-target"),
    ).toMatchObject({
      id: "browser-link-target",
    });
  });
});
