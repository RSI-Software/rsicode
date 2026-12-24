// Fork-only (colleague-collab): an agent's `@Name` for someone in the thread, its owner included,
// shows as their chip, where the thread's machine notifies the people its agents name.
import { useAtomValue } from "@effect/atom-react";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { formatComposerContextHref } from "@t3tools/shared/composerContextReferences";
import {
  personMentionRecordFork,
  writtenPersonMentionsFork,
} from "@t3tools/shared/personMentions.fork";
import * as Atom from "effect/reactivity/Atom";

import type { ChatMarkdownContextReference } from "../ChatMarkdown";
import { findIssueReferences } from "../chat/githubReferences.fork";
import { threadSharesAtomFork } from "./CollaboratorAuthor.fork";
import { PersonMentionChipFork } from "./personMentions.fork";

/** One per thread, so its replies share the parse cache `extensions` keys. */
const writtenMentionsAtomFork = Atom.family((key: string) =>
  Atom.make((get) => {
    const shares = get(threadSharesAtomFork(key));
    if (!shares?.marksWrittenNames) return null;
    const people = [{ subject: "host", name: shares.host ?? "Owner" }, ...shares.sharedWith];
    const records = new Map(
      people.map(({ subject, name }, index) => [
        subject,
        personMentionRecordFork({ id: String(index), subject, name }),
      ]),
    );
    const find = writtenPersonMentionsFork(people);
    const { environmentId } = parseThreadKey(key);
    return {
      find,
      props: {
        extensions: {
          changeRequest: {
            provider: "github",
            url: "",
            autolinks: (text: string) => {
              const mentions = find(text).map((mention) => {
                const { kind, contextId, label } = records.get(mention.subject)!;
                return {
                  index: mention.index,
                  text: mention.text,
                  // `@owner` is how an agent writes a host whose name it was not told.
                  label: /^@owner$/i.test(mention.text) ? label : mention.text,
                  url: formatComposerContextHref(kind, contextId),
                  kind: "reference" as const,
                };
              });
              const issues = findIssueReferences(text).filter(
                (issue) =>
                  !mentions.some(
                    ({ index, text }) =>
                      issue.index < index + text.length && index < issue.index + issue.text.length,
                  ),
              );
              return [...mentions, ...issues].toSorted((left, right) => left.index - right.index);
            },
          },
        },
        renderContextReference: ({ contextId, label }: ChatMarkdownContextReference) => (
          <PersonMentionChipFork
            label={label}
            environmentId={environmentId}
            record={[...records.values()].find((record) => record.contextId === contextId)}
          />
        ),
      },
    };
  }),
);
const NO_MENTIONS = Atom.make(null);

/** `ChatMarkdown` props that show a finished reply's mentions as chips; none without a mention. */
export function useWrittenMentionsFork(
  threadRef: ScopedThreadRef | null | undefined,
  text: string,
  streaming: boolean | undefined,
) {
  const mentions = useAtomValue(
    threadRef && !streaming && text.includes("@")
      ? writtenMentionsAtomFork(threadKey(threadRef))
      : NO_MENTIONS,
  );
  return mentions !== null && mentions.find(text).length > 0 ? mentions.props : undefined;
}
