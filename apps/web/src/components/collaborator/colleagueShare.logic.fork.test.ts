import { EnvironmentId, IsoDateTime } from "@t3tools/contracts/baseSchemas";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import { personMentionRecordFork } from "@t3tools/shared/personMentions.fork";
import { describe, expect, it } from "vite-plus/test";

import {
  colleagueForMenuId,
  colleagueShareMenuIdFork,
  colleagueShareTargets,
  mentionInvitesFork,
  mentionPeopleFork,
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

describe("mentioning colleagues", () => {
  const colleagues = [colleague("Sam"), colleague("Jordan")];
  const shares = { host: "Alex", sharedWith: [person("Jordan")] };
  const sam = personMentionRecordFork({ id: "1", subject: "colleague:sam", name: "Sam" });
  const jordan = personMentionRecordFork({ id: "2", subject: "colleague:jordan", name: "Jordan" });

  it("offers every saved colleague on my thread, inviting those not shared yet", () => {
    expect(mentionPeopleFork({}, shares, "Owner", colleagues)).toEqual([
      { subject: "colleague:jordan", name: "Jordan", invite: false },
      { subject: "colleague:sam", name: "Sam", invite: true },
    ]);
  });

  it("offers a guest only the host and the people already shared", () => {
    const guestCopy = { collaboratorFork: "send", collaboratorSubjectFork: "colleague:jordan" };
    expect(mentionPeopleFork(guestCopy, shares, "Owner", colleagues)).toEqual([
      { subject: "host", name: "Alex", invite: false },
    ]);
  });

  it("shares on send only with the colleagues the text still mentions", () => {
    const text = `${formatComposerContextReference(sam)} hi`;
    expect(mentionInvitesFork({}, colleagues, text, [sam, jordan])).toEqual([
      { subject: "colleague:sam", name: "Sam", invite: true },
    ]);
    expect(mentionInvitesFork({}, colleagues, "hi", [sam])).toEqual([]);
  });
});
