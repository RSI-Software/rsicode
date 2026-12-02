import { EnvironmentId, IsoDateTime } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  colleagueForMenuId,
  colleagueShareMenuIdFork,
  colleagueShareTargets,
  shareSuggestions,
} from "./colleagueShare.logic.fork";

const colleague = (name: string) => ({
  subject: `colleague:${name.toLowerCase()}`,
  name,
  environmentId: EnvironmentId.make(`env-${name}`),
  url: "https://example.test",
  savedAt: IsoDateTime.make("2026-11-25T00:00:00.000Z"),
  threadIds: [],
});
const person = (name: string) => ({ subject: `colleague:${name.toLowerCase()}`, name });

describe("colleague share targets", () => {
  it("offers a person with two machines once, and marks those the thread is shared with", () => {
    const samLaptop = { ...colleague("Sam"), environmentId: EnvironmentId.make("env-Sam-laptop") };
    const colleagues = [colleague("Sam"), samLaptop, colleague("Jordan")];
    expect(shareSuggestions(colleagues, { sharedWith: [], collaborators: [] }).colleagues).toEqual([
      colleague("Jordan"),
      samLaptop,
    ]);
    expect(colleagueShareTargets(colleagues, [person("Sam")])).toEqual([
      { subject: "colleague:jordan", name: "Jordan", shared: false },
      { subject: "colleague:sam", name: "Sam", shared: true },
    ]);
  });

  it("offers unshared colleagues in one click, and links only for everyone else", () => {
    expect(
      shareSuggestions([colleague("Jordan"), colleague("Sam")], {
        sharedWith: [person("Sam")],
        collaborators: [person("Jordan"), person("Sam"), person("Alex")],
      }),
    ).toEqual({ colleagues: [colleague("Jordan")], sharedBefore: [person("Alex")] });
  });

  it("resolves a menu entry to its colleague, and ignores other entries", () => {
    const targets = colleagueShareTargets([colleague("Jordan")], []);
    expect(colleagueForMenuId(colleagueShareMenuIdFork("colleague:jordan"), targets)).toBe(
      targets[0],
    );
    expect(colleagueForMenuId(colleagueShareMenuIdFork("colleague:gone"), targets)).toBeUndefined();
    expect(colleagueForMenuId("share-collaborator", targets)).toBeNull();
  });
});
