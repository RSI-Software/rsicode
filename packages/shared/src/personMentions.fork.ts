import {
  ComposerContextId,
  UnknownContextRecord,
  type ComposerContextRecord,
  type PersonMentionFork,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import {
  collectComposerContextReferences,
  replaceComposerContextReferences,
  sanitizeComposerContextLabel,
} from "./composerContextReferences.ts";

export const PersonMentionRecordFork = Schema.Struct({
  ...UnknownContextRecord.fields,
  kind: Schema.Literal("person-fork"),
  payload: Schema.Struct({ subject: Schema.String }),
});
export type PersonMentionRecordFork = typeof PersonMentionRecordFork.Type;
export const isPersonMentionRecordFork = Schema.is(PersonMentionRecordFork);

export function personMentionRecordFork(person: {
  id: string;
  subject: string;
  name: string;
}): PersonMentionRecordFork {
  return {
    version: 1,
    kind: "person-fork",
    contextId: ComposerContextId.make(`person_${person.id}`),
    label: sanitizeComposerContextLabel(`@${person.name}`, "person-fork"),
    payload: { subject: person.subject },
  };
}

export function referencedPersonMentionsFork(
  text: string,
  records: ReadonlyArray<ComposerContextRecord>,
) {
  const people = records.filter(isPersonMentionRecordFork);
  if (people.length === 0) return [];
  const referenced = new Set(
    collectComposerContextReferences(text)
      .filter((reference) => reference.kind === "person-fork")
      .map((reference) => reference.contextId),
  );
  return people.filter((record) => referenced.has(record.contextId));
}

/** The person mentions a message text still references, in their wire form. */
export const personMentionTransportFork = (
  text: string,
  records: ReadonlyArray<ComposerContextRecord> = [],
): PersonMentionFork[] =>
  referencedPersonMentionsFork(text, records).map((record) => ({
    contextId: record.contextId,
    subject: record.payload.subject,
    name: record.label.replace(/^@/, ""),
  }));

export const personMentionRecordsFromTransportFork = (
  mentions: readonly PersonMentionFork[] = [],
): PersonMentionRecordFork[] =>
  mentions.map(({ contextId, subject, name }) => ({
    version: 1,
    kind: "person-fork",
    contextId: ComposerContextId.make(contextId),
    label: sanitizeComposerContextLabel(`@${name}`, "person-fork"),
    payload: { subject },
  }));

/** Turns person chips whose record was not kept into their plain `@Name` text. */
export const unkeptPersonMentionsToTextFork = (
  text: string,
  kept: (contextId: string) => boolean,
) =>
  replaceComposerContextReferences(text, (reference) =>
    reference.kind === "person-fork" && !kept(reference.contextId)
      ? reference.label
      : reference.source,
  );

/**
 * A person record names someone on the thread it was written in. Restored into any other thread,
 * its chips become plain `@Name` text and the records are dropped.
 */
export function keepPersonMentionsInThreadFork<
  E extends {
    readonly prompt: string;
    readonly records?: ReadonlyArray<ComposerContextRecord>;
    readonly threadFork?: ScopedThreadRef;
  },
>(entry: E, thread: ScopedThreadRef | string): E {
  const from = entry.threadFork;
  if (
    typeof thread !== "string" &&
    from?.environmentId === thread.environmentId &&
    from.threadId === thread.threadId
  ) {
    return entry;
  }
  return {
    ...entry,
    prompt: unkeptPersonMentionsToTextFork(entry.prompt, () => false),
    ...(entry.records
      ? { records: entry.records.filter((record) => !isPersonMentionRecordFork(record)) }
      : {}),
  };
}

export interface WrittenPersonMentionFork {
  readonly index: number;
  /** The mention as written, `@` included. */
  readonly text: string;
  readonly subject: string;
}

const escapeRegExp = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
const nameKey = (name: string) => name.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Finds each `@Name` an agent wrote for one of `people`, in any case: their full name, or a first
 * name only one of them has. A name two people share finds nobody. `@owner` finds the host, whose
 * name a collaborator's message does not tell the agent.
 */
export function writtenPersonMentionsFork(
  people: ReadonlyArray<{ readonly subject: string; readonly name: string }>,
): (text: string) => ReadonlyArray<WrittenPersonMentionFork> {
  const named = (key: (name: string) => string) => {
    const subjects = new Map<string, string | null>([["owner", "host"]]);
    for (const { subject, name } of people) {
      const at = key(nameKey(name));
      const taken = subjects.get(at);
      if (at !== "") subjects.set(at, taken === undefined || taken === subject ? subject : null);
    }
    return subjects;
  };
  const subjects = new Map([...named((name) => name.split(" ")[0]!), ...named((name) => name)]);
  // An accent can be its own character, so each name is looked for in both forms.
  const names = [...new Set([...subjects.keys()].flatMap((name) => [name, name.normalize("NFD")]))]
    .sort((a, b) => b.length - a.length)
    .map((name) => name.split(" ").map(escapeRegExp).join("\\s+"));
  // Not in an email, a package scope, a path or a URL, nor the start of a longer name.
  const written = new RegExp(
    `@(?<![\\p{L}\\p{N}@.\\\\-]@|://\\S*@)(${names.join("|")})(?!\\p{M}|[-_./@]?[\\p{L}\\p{N}])`,
    "giu",
  );
  return (text) =>
    text.includes("@")
      ? Array.from(text.matchAll(written)).flatMap((match) => {
          const subject = subjects.get(nameKey(match[1]!));
          return subject ? [{ index: match.index, text: match[0], subject }] : [];
        })
      : [];
}
