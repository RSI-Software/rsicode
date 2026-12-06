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
