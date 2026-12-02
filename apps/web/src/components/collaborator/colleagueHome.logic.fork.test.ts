import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  colleagueListHomeFork,
  type ColleagueKeeperFork,
  offersColleagueHomeFork,
  pickColleagueHomeFork,
} from "./colleagueHome.logic.fork";

const desktop = EnvironmentId.make("desktop");
const laptop = EnvironmentId.make("laptop");
const logan = EnvironmentId.make("logan");
const keepers = (entries: ReadonlyArray<[EnvironmentId, ColleagueKeeperFork]>) => new Map(entries);

describe("pickColleagueHomeFork", () => {
  it("keeps colleagues on this desktop's server with Local environment off", () => {
    // No primary: the old rule found no home, so saves and attaches silently stopped.
    expect(
      pickColleagueHomeFork({
        ready: true,
        chosen: null,
        local: desktop,
        keepers: keepers([
          [desktop, "yes"],
          [laptop, "yes"],
          [logan, "no"],
        ]),
      }),
    ).toEqual({ kind: "home", environmentId: desktop });
  });

  it("prefers the machine chosen before over this desktop", () => {
    expect(
      pickColleagueHomeFork({
        ready: true,
        chosen: laptop,
        local: desktop,
        keepers: keepers([
          [desktop, "yes"],
          [laptop, "yes"],
        ]),
      }),
    ).toEqual({ kind: "home", environmentId: laptop });
  });

  it("loads rather than denies while a session has not answered", () => {
    expect(
      pickColleagueHomeFork({
        ready: true,
        chosen: laptop,
        local: desktop,
        keepers: keepers([
          [laptop, "pending"],
          [desktop, "yes"],
        ]),
      }),
    ).toEqual({ kind: "loading" });
    expect(
      pickColleagueHomeFork({
        ready: true,
        chosen: null,
        local: null,
        keepers: keepers([[laptop, "pending"]]),
      }),
    ).toEqual({ kind: "loading" });
    // Two ready machines already mean a choice; a slow third cannot settle it.
    expect(
      pickColleagueHomeFork({
        ready: true,
        chosen: null,
        local: null,
        keepers: keepers([
          [laptop, "yes"],
          [desktop, "yes"],
          [logan, "pending"],
        ]),
      }),
    ).toEqual({ kind: "choose", options: [laptop, desktop] });
  });

  it("loads, never none, before the catalog has its machines", () => {
    // Before: the first empty catalog read as no machine, so Settings flashed the no-machine notice.
    const pick = (ready: boolean) =>
      pickColleagueHomeFork({ ready, chosen: null, local: null, keepers: keepers([]) }).kind;
    expect(pick(false)).toBe("loading");
    expect(pick(true)).toBe("none");
  });

  it("asks only when several machines could keep them", () => {
    const pick = (local: EnvironmentId | null) =>
      pickColleagueHomeFork({
        ready: true,
        chosen: null,
        local,
        keepers: keepers([
          [laptop, "yes"],
          [desktop, "yes"],
          [logan, "no"],
        ]),
      });
    expect(pick(null)).toEqual({ kind: "choose", options: [laptop, desktop] });
    expect(
      pickColleagueHomeFork({
        ready: true,
        chosen: null,
        local: null,
        keepers: keepers([[laptop, "yes"]]),
      }),
    ).toEqual({ kind: "home", environmentId: laptop });
    expect(
      pickColleagueHomeFork({
        ready: true,
        chosen: null,
        local: null,
        keepers: keepers([[logan, "no"]]),
      }),
    ).toEqual({ kind: "none" });
  });
});

describe("colleagueListHomeFork", () => {
  it("lists colleagues on a machine that grants access:read but not the save grant", () => {
    // Before: the inbox read only the save machine, so without orchestration:operate it was empty.
    const laptopHome = { kind: "home", environmentId: laptop } as const;
    expect(colleagueListHomeFork({ kind: "none" }, laptopHome)).toBe(laptop);
    expect(colleagueListHomeFork({ kind: "home", environmentId: desktop }, laptopHome)).toBe(
      desktop,
    );
    expect(colleagueListHomeFork({ kind: "loading" }, laptopHome)).toBeNull();
  });
});

describe("offersColleagueHomeFork", () => {
  it("offers to pin the fallback while the chosen machine is away", () => {
    // Before: the fallback hid Use this machine, so saves went back once the old choice returned.
    const home = { kind: "home", environmentId: desktop } as const;
    const offers = (chosen: EnvironmentId | null, environmentId: EnvironmentId) =>
      offersColleagueHomeFork({ home, chosen, environmentId });
    expect(offers(laptop, desktop)).toBe(true);
    expect(offers(desktop, desktop)).toBe(false);
    expect(offers(null, desktop)).toBe(false);
    expect(offers(null, laptop)).toBe(true);
  });
});
