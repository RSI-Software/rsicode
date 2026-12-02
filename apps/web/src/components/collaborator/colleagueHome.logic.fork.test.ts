import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { type ColleagueKeeperFork, pickColleagueHomeFork } from "./colleagueHome.logic.fork";

const desktop = EnvironmentId.make("desktop");
const laptop = EnvironmentId.make("laptop");
const logan = EnvironmentId.make("logan");
const keepers = (entries: ReadonlyArray<[EnvironmentId, ColleagueKeeperFork]>) => new Map(entries);

describe("pickColleagueHomeFork", () => {
  it("keeps colleagues on this desktop's server with Local environment off", () => {
    // No primary: the old rule found no home, so saves and attaches silently stopped.
    expect(
      pickColleagueHomeFork({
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
        chosen: laptop,
        local: desktop,
        keepers: keepers([
          [laptop, "pending"],
          [desktop, "yes"],
        ]),
      }),
    ).toEqual({ kind: "loading" });
    expect(
      pickColleagueHomeFork({ chosen: null, local: null, keepers: keepers([[laptop, "pending"]]) }),
    ).toEqual({ kind: "loading" });
    // Two ready machines already mean a choice; a slow third cannot settle it.
    expect(
      pickColleagueHomeFork({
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

  it("asks only when several machines could keep them", () => {
    const pick = (local: EnvironmentId | null) =>
      pickColleagueHomeFork({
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
      pickColleagueHomeFork({ chosen: null, local: null, keepers: keepers([[laptop, "yes"]]) }),
    ).toEqual({ kind: "home", environmentId: laptop });
    expect(
      pickColleagueHomeFork({ chosen: null, local: null, keepers: keepers([[logan, "no"]]) }),
    ).toEqual({ kind: "none" });
  });
});
