import type { ComposerContextRecord } from "@t3tools/contracts/composerContext";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import {
  isPersonMentionRecordFork,
  personMentionRecordFork,
} from "@t3tools/shared/personMentions.fork";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import { readThreadShell, useQuietThreadShell, useServerConfigs } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { ContextChipShell } from "../contextChipParts";
import { threadSharesSubscription } from "./collaboratorAccess.fork";
import {
  colleagueShareThreadCommand,
  loadedColleagues,
  loadedValue,
  sharedWithAtomFork,
} from "./colleagueShare.fork";
import { mentionPeopleFork } from "./colleagueShare.logic.fork";
import { colleaguesAtom, colleaguesServedFork } from "~/state/colleagues.fork";
import type { ReactNode } from "react";
import { ChipAvatarFork, MachineAvatarFork, usePersonGitHubLoginFork } from "./PersonAvatar.fork";
import type { ComposerCommandItem } from "../chat/ComposerCommandMenu";
import { extendReplacementRangeForTrailingSpace, type ComposerTrigger } from "~/composer-logic";
import { useComposerDraftStore, type ComposerThreadTarget } from "~/composerDraftStore";
import { randomUUID } from "~/lib/utils";

export function usePersonMentionItemsFork(
  environmentId: EnvironmentId,
  threadId: ThreadId | null,
  query: string | null,
): ComposerCommandItem[] {
  const gt = useGT();
  const thread = useQuietThreadShell(
    threadId === null ? null : scopeThreadRef(environmentId, threadId),
  );
  const configs = useServerConfigs();
  const loginOf = usePersonGitHubLoginFork(environmentId);
  const served = configs.get(environmentId)?.environment.capabilities.mentionsFork === true;
  const sharedWith = useAtomValue(sharedWithAtomFork);
  const sharedOut =
    threadId !== null && sharedWith.has(scopedThreadKey(scopeThreadRef(environmentId, threadId)));
  // Held while a shared thread's composer is open, so a paste can check its people without waiting.
  const shares = useEnvironmentQuery(
    threadId !== null &&
      served &&
      (thread?.collaboratorFork !== undefined
        ? thread.collaboratorFork !== "frozen"
        : sharedOut || query !== null)
      ? threadSharesSubscription({ environmentId, input: { threadId } })
      : null,
  ).data;
  const canInvite = useAtomValue(colleagueShareThreadCommand.permissionAtom(environmentId));
  const colleagues =
    useEnvironmentQuery(
      thread !== null &&
        thread.collaboratorFork === undefined &&
        canInvite &&
        colleaguesServedFork(configs, environmentId)
        ? colleaguesAtom(environmentId)
        : null,
    ).data ?? [];
  if (!shares || query === null) return [];
  const needle = query.trim().toLocaleLowerCase();
  return mentionPeopleFork(thread, shares, gt`Owner`, colleagues)
    .filter((person) => person.name.toLocaleLowerCase().includes(needle))
    .map((person) => ({
      id: `person:${person.subject}`,
      type: "person-fork",
      subject: person.subject,
      githubLogin: loginOf(person.subject),
      label: person.name,
      description: person.invite
        ? gt({ context: "verb: sending the mention shares the thread with them" })`Invite`
        : gt`People`,
    }));
}

/** A mentioned person's chip, with their face; `subject` is theirs on `environmentId`. */
export function PersonMentionChipFork(props: {
  readonly label: string;
  readonly environmentId: EnvironmentId | null;
  readonly record: unknown;
}) {
  const subject = isPersonMentionRecordFork(props.record) ? props.record.payload.subject : null;
  const githubLogin = usePersonGitHubLoginFork(props.environmentId)(subject);
  return (
    <ContextChipShell
      kind="mention"
      icon={<ChipAvatarFork name={props.label.replace(/^@/, "")} githubLogin={githubLogin} />}
      label={props.label}
    />
  );
}

/** A mentioned machine's chip in the collapsed composer row: its owner's face on a colleague's. */
export function MachineMentionChipFork(props: {
  readonly label: string;
  readonly environmentId: EnvironmentId;
  readonly icon: ReactNode;
}) {
  return (
    <ContextChipShell
      kind="environment"
      icon={
        <>
          <MachineAvatarFork environmentId={props.environmentId} chip />
          {props.icon}
        </>
      }
      label={props.label}
    />
  );
}

/** Inserts a picked person as a mention chip. Returns false for any other menu item. */
export function selectPersonMentionFork(input: {
  item: ComposerCommandItem;
  trigger: ComposerTrigger;
  text: string;
  target: ComposerThreadTarget;
  apply: (
    rangeStart: number,
    rangeEnd: number,
    replacement: string,
    options: { expectedText: string },
  ) => boolean;
  onApplied: () => void;
}): boolean {
  const { item, trigger } = input;
  if (item.type !== "person-fork") return false;
  if (trigger.kind !== "path") return true;
  const existing =
    useComposerDraftStore.getState().getComposerDraft(input.target)?.personMentionsFork ?? [];
  const record =
    existing.find((entry) => entry.payload.subject === item.subject) ??
    personMentionRecordFork({ id: randomUUID(), subject: item.subject, name: item.label });
  const replacement = `${formatComposerContextReference(record)} `;
  const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
    input.text,
    trigger.rangeEnd,
    replacement,
  );
  if (
    input.apply(trigger.rangeStart, replacementRangeEnd, replacement, {
      expectedText: input.text.slice(trigger.rangeStart, replacementRangeEnd),
    })
  ) {
    useComposerDraftStore
      .getState()
      .setPersonMentionsFork(input.target, [
        ...existing.filter((entry) => entry.contextId !== record.contextId),
        record,
      ]);
    input.onApplied();
  }
  return true;
}

/**
 * Imports a pasted or restored person mention into the draft. Returns false for any other record.
 * A stash restore (no source) arrives already filtered to its own thread. A paste keeps only
 * someone the active thread's @ menu offers; the rest turn into plain text.
 */
export function importMentionFork(
  candidate: ComposerContextRecord,
  sourceEnvironmentId: EnvironmentId | null,
  { draft, thread }: { draft: ComposerThreadTarget; thread: ScopedThreadRef | null },
  rewritten: Map<string, string>,
): boolean {
  if (!isPersonMentionRecordFork(candidate)) return false;
  if (sourceEnvironmentId !== null) {
    // A subject belongs to its host. A cross-environment paste cannot identify that person.
    if (thread === null || sourceEnvironmentId !== thread.environmentId) return true;
    const shares = loadedValue(
      threadSharesSubscription({
        environmentId: thread.environmentId,
        input: { threadId: thread.threadId },
      }),
    );
    if (
      !shares ||
      !mentionPeopleFork(
        readThreadShell(thread),
        shares,
        "",
        loadedColleagues(thread.environmentId),
      ).some((person) => person.subject === candidate.payload.subject)
    )
      return true;
  }
  const store = useComposerDraftStore.getState();
  const existing = store.getComposerDraft(draft)?.personMentionsFork ?? [];
  store.setPersonMentionsFork(draft, [
    ...existing.filter((record) => record.contextId !== candidate.contextId),
    candidate,
  ]);
  rewritten.set(candidate.contextId, candidate.contextId);
  return true;
}
