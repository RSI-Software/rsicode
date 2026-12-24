// Fork-only (colleague-collab): a new mention of you notifies as "Input needed" does, and a turn
// that ends with one notifies once, as the mention.
import type { CollaboratorMentionFork } from "@t3tools/contracts/collaborator.fork";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-react";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { MessageResolver } from "../../i18n/messages";
import { environmentPresentations } from "../../state/presentation";
import { mentionRevisionFork } from "./cardCluster.logic.fork";
import { mentionLinkFork, mentions } from "./MentionAttention.fork";

/** How close to its turn's completion a mention counts as the turn's end, by the host's clock. */
const MENTION_ENDS_TURN_MS = 5_000;
/** The two feeds race, so a completion waits this long for the mention its turn ended with. */
const MENTION_ARRIVAL_MS = 1_000;

/** Your unread mentions on one machine; null until they load, or where it serves none. */
const unreadMentionsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) =>
    get(environmentPresentations.serverConfigsAtom).get(environmentId)?.environment.capabilities
      .mentionsFork === true
      ? Option.getOrNull(AsyncResult.value(get(mentions({ environmentId, input: {} }))))
      : null,
  ),
);

/** What a mention's notification says and opens, in place of the "Input needed" ones. */
export const mentionNotificationFork = (m: MessageResolver, mention: CollaboratorMentionFork) => ({
  title: m(msg`${{ name: mention.senderName }} mentioned you`),
  link: mentionLinkFork(mention),
});
export type MentionNotificationFork = ReturnType<typeof mentionNotificationFork>;

/**
 * Follows one machine's mentions of you. `notify` answers false for a thread it does not know yet,
 * whose mention is offered again on the next `announce`.
 */
export function watchMentionsFork(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  notify: (mention: CollaboratorMentionFork) => boolean,
  unreadAtom: Atom.Atom<ReadonlyArray<CollaboratorMentionFork> | null> = unreadMentionsAtom(
    environmentId,
  ),
) {
  // Null until the feed first loads: what waited by then is not news. A reconnect keeps it.
  let seen: Set<string> | null = null;
  /** When each thread's newest notified agent mention was raised. */
  const raisedAt = new Map<ThreadId, number>();
  const announce = () => {
    const unread = registry.get(unreadAtom);
    if (unread === null) return;
    const revision = (mention: CollaboratorMentionFork) =>
      mentionRevisionFork(environmentId, mention);
    if (seen === null) {
      seen = new Set(unread.map(revision));
      return;
    }
    for (const mention of unread) {
      if (seen.has(revision(mention)) || !notify(mention)) continue;
      seen.add(revision(mention));
      if (mention.sender?.kind === "agent")
        raisedAt.set(mention.threadId, Date.parse(mention.createdAt));
    }
  };
  const endedWithMention = (threadId: ThreadId, completedAt: number) =>
    Math.abs(completedAt - (raisedAt.get(threadId) ?? -Infinity)) <= MENTION_ENDS_TURN_MS;
  const stop = registry.subscribe(unreadAtom, announce, { immediate: true });
  return {
    announce,
    stop,
    /**
     * Whether a mention already notified for the turn that completed, or does within the wait.
     * Answers at once where the machine serves no mentions.
     */
    coversCompletion: (
      threadId: ThreadId,
      completedAt: number | null,
    ): boolean | Promise<boolean> => {
      if (completedAt === null || seen === null) return false;
      if (endedWithMention(threadId, completedAt)) return true;
      return new Promise((resolve) =>
        setTimeout(() => resolve(endedWithMention(threadId, completedAt)), MENTION_ARRIVAL_MS),
      );
    },
  };
}
