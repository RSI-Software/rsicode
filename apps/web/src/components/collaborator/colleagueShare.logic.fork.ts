// Fork-only (colleague-collab): who a thread can go to in one click. Saved colleagues need no link;
// anyone else shared before still does.
import type { CollaboratorFork, ColleagueFork } from "@t3tools/contracts/collaborator.fork";
import {
  type PersonMentionRecordFork,
  referencedPersonMentionsFork,
} from "@t3tools/shared/personMentions.fork";

/** A saved colleague as a thread menu or palette entry; `shared` makes it the way back out. */
export interface ColleagueShareTargetFork {
  readonly subject: string;
  readonly name: string;
  readonly shared: boolean;
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

/** One entry per person: a server lists each of their machines under one subject. */
const onePerPerson = (colleagues: ReadonlyArray<ColleagueFork>) => [
  ...new Map(colleagues.map((colleague) => [colleague.subject, colleague])).values(),
];

const isIn = (people: ReadonlyArray<CollaboratorFork>) => (person: CollaboratorFork) =>
  people.some((other) => other.subject === person.subject);

export function colleagueShareTargets(
  colleagues: ReadonlyArray<ColleagueFork>,
  sharedWith: ReadonlyArray<CollaboratorFork>,
): ReadonlyArray<ColleagueShareTargetFork> {
  const shared = isIn(sharedWith);
  return onePerPerson(colleagues)
    .map(({ subject, name }) => ({ subject, name, shared: shared({ subject, name }) }))
    .toSorted(byName);
}

/** The share dialog's chips: colleagues to share with in one click, then others shared before. */
export function shareSuggestions(
  colleagues: ReadonlyArray<ColleagueFork>,
  shares: {
    readonly sharedWith: ReadonlyArray<CollaboratorFork>;
    readonly collaborators: ReadonlyArray<CollaboratorFork>;
  },
) {
  const shared = isIn(shares.sharedWith);
  const colleague = isIn(colleagues);
  return {
    colleagues: onePerPerson(colleagues)
      .filter((person) => !shared(person))
      .toSorted(byName),
    sharedBefore: shares.collaborators.filter((person) => !shared(person) && !colleague(person)),
  };
}

type MentionThreadFork = {
  readonly collaboratorFork?: string;
  readonly collaboratorSubjectFork?: string;
} | null;

/**
 * Who a thread's @ menu offers, less the viewer: its host and the people it is shared with. On my
 * own thread, every other saved colleague too, as an invite: sending the mention shares it.
 */
export function mentionPeopleFork(
  thread: MentionThreadFork,
  shares: {
    readonly host?: string | undefined;
    readonly sharedWith: ReadonlyArray<CollaboratorFork>;
  },
  ownerName: string,
  colleagues: ReadonlyArray<ColleagueFork>,
) {
  const ownSubject = thread?.collaboratorSubjectFork ?? "host";
  const guest = thread?.collaboratorFork !== undefined;
  return [
    ...(guest ? [{ subject: "host", name: shares.host ?? ownerName, invite: false }] : []),
    ...shares.sharedWith.map(({ subject, name }) => ({ subject, name, invite: false })),
    ...(thread === null || guest
      ? []
      : colleagueShareTargets(colleagues, shares.sharedWith).flatMap(({ subject, name, shared }) =>
          shared ? [] : [{ subject, name, invite: true }],
        )),
  ].filter((person) => person.subject !== ownSubject);
}

/** The saved colleagues a message's text still mentions on my thread: sending shares it with them. */
export function mentionInvitesFork(
  thread: MentionThreadFork,
  colleagues: ReadonlyArray<ColleagueFork>,
  text: string,
  mentions: ReadonlyArray<PersonMentionRecordFork>,
) {
  const mentioned = new Set(
    referencedPersonMentionsFork(text, mentions).map((record) => record.payload.subject),
  );
  return mentionPeopleFork(thread, { sharedWith: [] }, "", colleagues).filter(
    (person) => person.invite && mentioned.has(person.subject),
  );
}

const MENU_PREFIX = "share-colleague:";

export const colleagueShareMenuIdFork = (subject: string) => `${MENU_PREFIX}${subject}` as const;

/** The colleague a thread menu entry names; null for any other entry. */
export const colleagueForMenuId = (
  action: string,
  targets: ReadonlyArray<ColleagueShareTargetFork>,
): ColleagueShareTargetFork | undefined | null =>
  action.startsWith(MENU_PREFIX)
    ? targets.find((target) => colleagueShareMenuIdFork(target.subject) === action)
    : null;
