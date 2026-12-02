import { describe, expect, it } from "vite-plus/test";

import { colleagueListStatusFork } from "./colleaguesSettings.logic.fork";

describe("colleagueListStatusFork", () => {
  it("never reads as empty or live while the list's machine is loading or away", () => {
    // Before: a reload showed "Colleagues appear here…" until the list came, and a paused
    // machine's stale rows still said Connected.
    for (const phase of ["connecting", "connected", undefined] as const) {
      expect(colleagueListStatusFork({ phase, loaded: false, failed: false })).toBe("loading");
    }
    for (const phase of ["offline", "available", "reconnecting", "error"] as const) {
      expect(colleagueListStatusFork({ phase, loaded: true, failed: false })).toBe("unreachable");
    }
    expect(colleagueListStatusFork({ phase: "connected", loaded: false, failed: true })).toBe(
      "failed",
    );
    expect(colleagueListStatusFork({ phase: "connected", loaded: true, failed: false })).toBe(
      "ready",
    );
  });
});
