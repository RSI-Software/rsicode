import { describe, expect, it } from "vite-plus/test";

import {
  colleagueListStatusFork,
  colleagueSectionHiddenFork,
  colleaguesNotAttachedFork,
} from "./colleaguesSettings.logic.fork";

describe("colleagueListStatusFork", () => {
  it("never reads as empty or live while the list's machine is loading or away", () => {
    // Before: a reload showed "Colleagues appear here…" until the list came, and a paused
    // machine's stale rows still said Connected.
    for (const phase of ["connecting", "connected"] as const) {
      expect(colleagueListStatusFork({ phase, loaded: false, failed: false })).toBe("loading");
    }
    expect(colleagueListStatusFork({ phase: "offline", loaded: true, failed: false })).toBe(
      "unreachable",
    );
    expect(colleagueListStatusFork({ phase: "connected", loaded: false, failed: true })).toBe(
      "failed",
    );
    expect(colleagueListStatusFork({ phase: "connected", loaded: true, failed: false })).toBe(
      "ready",
    );
  });
});

describe("colleagueSectionHiddenFork", () => {
  it("shows the section until the server config says it keeps no colleagues", () => {
    // Before: a cold connect hid the section, so "Loading colleagues…" never showed.
    const hidden = (configKnown: boolean, served: boolean, readDenied = false) =>
      colleagueSectionHiddenFork({ readDenied, configKnown, served });
    expect(hidden(false, false)).toBe(false);
    expect(hidden(true, false)).toBe(true);
    expect(hidden(true, true)).toBe(false);
    expect(hidden(false, false, true)).toBe(true);
  });
});

describe("colleaguesNotAttachedFork", () => {
  it("blames missing access:write, not reach or read, when the list still shows", () => {
    // Before: a readable machine said this app could not reach it or read its colleagues.
    expect(colleaguesNotAttachedFork({ keeps: "no", writeDenied: true })).toBe("write-denied");
    expect(colleaguesNotAttachedFork({ keeps: "no", writeDenied: false })).toBe("unreachable");
    expect(colleaguesNotAttachedFork({ keeps: "pending", writeDenied: false })).toBe("checking");
    expect(colleaguesNotAttachedFork({ keeps: "yes", writeDenied: false })).toBe(null);
  });
});
