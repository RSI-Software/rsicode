import { describe, expect, it } from "vite-plus/test";

import { hostOfFork } from "./HostPerson.fork";

const received = { machine: "cachy", githubLogin: "logan", viaTeam: false };

describe("hostOfFork", () => {
  it("names the host only on a thread shared with me, so mine keep their machine", () => {
    expect(hostOfFork(undefined)).toBeNull();
    expect(
      hostOfFork({ sharedWith: { colleagues: [{ name: "Logan" }], guests: [] }, team: false }),
    ).toBeNull();
    expect(hostOfFork({ ...received, from: null, host: null })).toBeNull();
    expect(hostOfFork({ ...received, from: "Logan", host: "logworc" })).toEqual({
      name: "Logan",
      githubLogin: "logan",
      machine: "cachy",
    });
    expect(hostOfFork({ ...received, from: null, host: "logworc" })?.name).toBe("logworc");
  });
});
