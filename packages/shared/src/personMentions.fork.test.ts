import { expect, it } from "vite-plus/test";
import {
  formatComposerContextReference,
  projectComposerContextForProvider,
} from "./composerContextReferences.ts";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import {
  keepPersonMentionsInThreadFork,
  personMentionRecordFork,
  referencedPersonMentionsFork,
  writtenPersonMentionsFork,
} from "./personMentions.fork.ts";

it("ignores plain names and deleted chips, and sends readable provider text", () => {
  const person = personMentionRecordFork({
    id: "00000000-0000-4000-8000-000000000000",
    subject: "colleague:jordon",
    name: "Jordon",
  });
  const other = personMentionRecordFork({
    id: "other",
    subject: "colleague:other",
    name: "Jordon",
  });
  const link = formatComposerContextReference(person);
  expect(referencedPersonMentionsFork(`@Jordon ${link}`, [person, other])).toEqual([person]);
  expect(referencedPersonMentionsFork("@Jordon", [person])).toEqual([]);
  expect(
    projectComposerContextForProvider({ text: `Please help ${link}`, records: [person] }),
  ).toBe("Please help @Jordon");
});

it("keeps stashed person mentions only in the thread they were stashed from", () => {
  const person = personMentionRecordFork({ id: "p", subject: "host", name: "Ana" });
  const thread = { environmentId: EnvironmentId.make("env-a"), threadId: ThreadId.make("t1") };
  const entry = {
    prompt: `Hi ${formatComposerContextReference(person)} `,
    records: [person],
    threadFork: thread,
  };
  expect(keepPersonMentionsInThreadFork(entry, { ...thread })).toEqual(entry);
  for (const elsewhere of [
    { ...thread, threadId: ThreadId.make("t2") },
    { ...thread, environmentId: EnvironmentId.make("env-b") },
  ]) {
    expect(keepPersonMentionsInThreadFork(entry, elsewhere)).toEqual({
      ...entry,
      prompt: "Hi @Ana ",
      records: [],
    });
  }
});

it("finds the people an agent names with @, and no one it does not", () => {
  const find = writtenPersonMentionsFork([
    { subject: "host", name: "Jordan Lee" },
    { subject: "sam", name: "Sam" },
    { subject: "ana-p", name: "Ana Park" },
    { subject: "ana-r", name: "Ana Ruiz" },
    { subject: "mia", name: "Mia-Rose (QA)" },
    { subject: "jose", name: "Jose\u0301" },
    { subject: "zoe", name: "Zo\u00eb" },
  ]);
  const found = (text: string) => find(text).map((mention) => [mention.text, mention.subject]);
  expect(found("**@Jordan:** pick one. _@Sam_, @sam's call, @Sam/@Jordan Lee.")).toEqual([
    ["@Jordan", "host"],
    ["@Sam", "sam"],
    ["@sam", "sam"],
    ["@Sam", "sam"],
    ["@Jordan Lee", "host"],
  ]);
  expect(found("@owner, @ana ruiz, @Mia-Rose")).toEqual([
    ["@owner", "host"],
    ["@ana ruiz", "ana-r"],
    ["@Mia-Rose", "mia"],
  ]);
  // An accent as its own character or not, whichever form the name or the text uses.
  for (const [name, subject] of [
    ["@Jos\u00e9", "jose"],
    ["@Zoe\u0308", "zoe"],
  ])
    expect(found(`${name}, look`)).toEqual([[name, subject]]);
  for (const text of [
    "Sam",
    "@Sam\u0301",
    "@Ana",
    "@Samuel",
    "@sam-cli",
    "me@sam.dev",
    "@sam/pkg",
    "https://x.com/@sam",
  ])
    expect(found(text), text).toEqual([]);
});
