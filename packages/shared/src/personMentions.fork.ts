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
