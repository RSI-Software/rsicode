// Fork-only (colleague-collab): who a sidebar card's cluster shows, and in what order.
import { toServerClock } from "@t3tools/client-runtime/clock";
import type {
  CollaboratorMentionFork,
  CollaboratorParticipantFork,
  CollaboratorPresenceStateFork,
} from "@t3tools/contracts/collaborator.fork";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

export interface ClusterPersonFork {
  readonly key: string;
  readonly name: string;
  readonly subject: string | null;
  readonly state: CollaboratorPresenceStateFork;
  /** Their newest mention of you in this thread. */
  readonly mention: CollaboratorMentionFork | null;
}

export const MAX_SHOWN = 3;
const RANK: Record<CollaboratorPresenceStateFork, number> = { typing: 1, viewing: 2, away: 3 };
const rank = (person: ClusterPersonFork) => (person.mention !== null ? 0 : RANK[person.state]);
const newer = (a: CollaboratorMentionFork | undefined, b: CollaboratorMentionFork) =>
  a !== undefined && a.createdAt >= b.createdAt ? a : b;

/**
 * Everyone to show, mentioned first, then typing, viewing, away. A person who mentioned you but
 * is not in the thread now shows as away.
 */
export function clusterOfFork(input: {
  readonly participants: readonly CollaboratorParticipantFork[];
  readonly mentions: readonly CollaboratorMentionFork[];
  readonly hostName: string;
}) {
  const byName = new Map<string, CollaboratorMentionFork>();
  let agentMention: CollaboratorMentionFork | undefined;
  for (const mention of input.mentions) {
    if (mention.sender?.kind === "agent") agentMention = newer(agentMention, mention);
    else byName.set(mention.senderName, newer(byName.get(mention.senderName), mention));
  }
  const people: ClusterPersonFork[] = input.participants.map(({ subject, name, state }) => {
    const shown = name ?? (subject === "host" ? input.hostName : subject);
    const mention = byName.get(shown) ?? null;
    byName.delete(shown);
    return { key: subject, name: shown, subject, state, mention };
  });
  for (const [name, mention] of byName) {
    people.push({ key: `mention:${name}`, name, subject: null, state: "away", mention });
  }
  return {
    people: people.toSorted((a, b) => rank(a) - rank(b)),
    agentMention: agentMention ?? null,
  };
}

const loadedAt = Date.now();
/** Mentions whose arrival already played, so a remounted card stays still. */
const arrived = new Set<string>();

/** One raise of a mention: raising it again at the same message re-stamps it on the host. */
export const mentionRevisionFork = (
  environmentId: EnvironmentId,
  mention: CollaboratorMentionFork,
) => `${environmentId}:${mention.threadId}:${mention.messageId}:${mention.createdAt}`;

/** Raised since this page loaded, by the host's clock, and its arrival has not played yet. */
export const mentionArrivesFork = (
  environmentId: EnvironmentId,
  mention: CollaboratorMentionFork,
) =>
  Date.parse(mention.createdAt) > toServerClock(environmentId, loadedAt) &&
  !arrived.has(mentionRevisionFork(environmentId, mention));

export const mentionArrivedFork = (revision: string) => void arrived.add(revision);
