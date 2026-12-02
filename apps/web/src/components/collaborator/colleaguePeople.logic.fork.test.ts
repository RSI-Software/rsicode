import { type ColleagueFork, EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  colleagueMachineLabelFork,
  colleaguePeopleFork,
  keptColleagueListsFork,
} from "./colleaguePeople.logic.fork";

const mine = { a: EnvironmentId.make("my-a"), c: EnvironmentId.make("my-c") };
const row = (
  environmentId: string,
  name: string,
  subject: string,
  extra: Partial<ColleagueFork> = {},
): ColleagueFork => ({
  subject,
  name,
  environmentId: EnvironmentId.make(environmentId),
  url: `https://${environmentId}.test`,
  savedAt: `2026-12-0${environmentId.length % 9}T00:00:00.000Z`,
  threadIds: [],
  ...extra,
});
const shape = (people: ReturnType<typeof colleaguePeopleFork>) =>
  people.map((person) => [person.name, person.machines.map((m) => m.environmentId).toSorted()]);

describe("colleaguePeopleFork", () => {
  it("shows a person once, their machines joined across my machines", () => {
    const people = colleaguePeopleFork([
      {
        server: mine.a,
        colleagues: [
          row("logan-1", "Logan", "logan"),
          row("logan-2", "Logan", "logan"),
          row("alex-1", "Alex", "alex"),
        ],
      },
      {
        server: mine.c,
        colleagues: [
          row("logan-1", "Logan", "logan-2nd", { theirSubject: "me-c" }),
          row("logan-3", "Logan", "logan-2nd"),
        ],
      },
    ]);
    expect(shape(people)).toEqual([
      ["Alex", ["alex-1"]],
      ["Logan", ["logan-1", "logan-2", "logan-3"]],
    ]);
    // Either machine of mine can pair it, each by its own subject for them and theirs for me.
    const shared = people[1]!.machines.find((machine) => machine.environmentId === "logan-1");
    expect(shared?.listings).toEqual([
      { server: mine.a, subject: "logan" },
      { server: mine.c, subject: "logan-2nd", theirSubject: "me-c" },
    ]);
  });

  it("keeps a person whole while one of my machines does not answer", () => {
    const answered = keptColleagueListsFork(
      [],
      [
        { server: mine.a, colleagues: [row("sam-1", "Sam", "sam"), row("sam-2", "Sam", "sam")] },
        {
          server: mine.c,
          colleagues: [row("sam-2", "Sam", "sam-c"), row("sam-3", "Sam", "sam-c")],
        },
      ],
    );
    const outage = keptColleagueListsFork(answered, [
      { server: mine.a, colleagues: [row("sam-1", "Sam", "sam"), row("sam-2", "Sam", "sam")] },
      { server: mine.c, colleagues: undefined },
    ]);
    expect(shape(colleaguePeopleFork(outage))).toEqual([["Sam", ["sam-1", "sam-2", "sam-3"]]]);
    expect(outage.map((list) => list.retained === true)).toEqual([false, true]);
  });

  it("keeps people apart when only a subject string or a claimed person id matches", () => {
    const people = colleaguePeopleFork([
      { server: mine.a, colleagues: [row("sam-1", "Sam", "sam", { personId: "p" })] },
      { server: mine.c, colleagues: [row("sam-2", "Sam", "sam", { personId: "p" })] },
    ]);
    expect(shape(people)).toEqual([
      ["Sam", ["sam-1"]],
      ["Sam", ["sam-2"]],
    ]);
  });
});

describe("colleagueMachineLabelFork", () => {
  it("names the person, then the machine, from the machine's own label", () => {
    expect(colleagueMachineLabelFork("Alex", "alex-laptop")).toBe("Alex · alex-laptop");
    expect(colleagueMachineLabelFork("Alex Rivera", "alex-laptop")).toBe(
      "Alex Rivera · alex-laptop",
    );
    expect(colleagueMachineLabelFork("Alex", "Alex")).toBe("Alex");
    expect(colleagueMachineLabelFork("Alex", undefined)).toBe("Alex");
  });
});
