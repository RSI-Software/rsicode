import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import {
  type CollaboratorMentionFork,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
  WS_METHODS,
} from "@t3tools/contracts";
import { T, Var, msg } from "gt-react";
import { useState } from "react";
import { AtSignIcon } from "lucide-react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";
import { m } from "~/i18n/messages";
import { connectionAtomRuntime } from "~/connection/runtime";
import { useServerConfigs } from "~/state/entities";
import { createMergedEnvironmentQueryFork } from "~/state/pullRequests.fork";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useThreadFamiliesFork } from "./useCollaboratorRequests.fork";

export const readMentionFork = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: m(msg("Mark mention as read")),
  tag: WS_METHODS.collaboratorReadMentionFork,
});

export const mentions = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:collaborator:mentions",
  tag: WS_METHODS.collaboratorSubscribeMentionsFork,
});
const useServedMentions = createMergedEnvironmentQueryFork(
  "environment-data:collaborator:mentions",
  mentions,
);

export function useMentionsFork() {
  const configs = useServerConfigs();
  const targets = [...configs]
    .filter(([, config]) => config.environment?.capabilities.mentionsFork === true)
    .map(([environmentId]) => ({ environmentId, input: {} }));
  return new Map(useServedMentions(targets).values);
}

/** A sidebar card's mention: whether the card holds one, and the mark that ends its title line. */
export function useMentionCardFork(environmentId: EnvironmentId, threadId: ThreadId) {
  const mentions = (useMentionsFork().get(environmentId) ?? []).filter(
    (mention) => mention.threadId === threadId,
  );
  const first = mentions[0];
  return {
    active: first !== undefined,
    mark: first ? <MentionMarkFork first={first} mentions={mentions} /> : null,
  };
}

/** Opening a card that holds a mention lands on the mentioned message, so seeing it reads it. */
export function useMentionRouteFork() {
  const mentions = useMentionsFork();
  return useStableCallback((ref: ScopedThreadRef) => {
    const first = mentions.get(ref.environmentId)?.find((row) => row.threadId === ref.threadId);
    return first ? { hash: new URLSearchParams({ message: first.messageId }).toString() } : {};
  });
}

export function useMentionedFamiliesFork(
  threads: readonly { environmentId: EnvironmentId; id: ThreadId }[],
) {
  const requested = new Set(
    [...useMentionsFork()].flatMap(([environmentId, rows]) =>
      rows.map((row) => scopedThreadKey(scopeThreadRef(environmentId, row.threadId))),
    ),
  );
  useThreadFamiliesFork(requested, threads);
}

const loadedAtFork = Date.now();
/** Mentions whose arrival already played, so a remounted card stays still. */
const arrivedFork = new Set<string>();

function MentionMarkFork(props: {
  first: CollaboratorMentionFork;
  mentions: readonly CollaboratorMentionFork[];
}) {
  const newest = props.mentions.reduce((a, b) => (b.createdAt > a.createdAt ? b : a));
  // A newer mention remounts the mark, so its arrival plays.
  return <MentionMarkBodyFork key={newest.messageId} newest={newest} {...props} />;
}

function MentionMarkBodyFork({
  first,
  mentions,
  newest,
}: {
  first: CollaboratorMentionFork;
  mentions: readonly CollaboratorMentionFork[];
  newest: CollaboratorMentionFork;
}) {
  // Fixed for this mount, so a re-render mid-motion never cuts it short.
  const [arriving] = useState(
    () => Date.parse(newest.createdAt) > loadedAtFork && !arrivedFork.has(newest.messageId),
  );
  const label = (
    <>
      <T>
        <Var>{first.senderName}</Var> mentioned you
      </T>
      {mentions.length > 1 ? ` +${mentions.length - 1}` : null}
    </>
  );
  return (
    <span className="inline-flex shrink-0 items-center justify-center">
      <SharedTooltipTrigger
        render={
          // Its click reaches the card, which opens the thread at the mentioned message.
          <button
            type="button"
            className={cn(
              "inline-flex size-4 cursor-pointer items-center justify-center rounded-full bg-primary text-primary-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              // The sidebar fades out an inert copy of a moving card; only the real card moves.
              arriving && "motion-safe:not-inert:animate-mention-pop",
            )}
            onAnimationStart={() => arrivedFork.add(newest.messageId)}
          />
        }
        label={label}
      >
        <AtSignIcon aria-hidden className="size-[11px]" strokeWidth={2.75} />
        <span className="sr-only">{label}</span>
      </SharedTooltipTrigger>
      {arriving ? (
        // A sibling, not a child: the pop's scale makes the button a containing block, which
        // the title line's overflow clip would cut. Out here, only the card bounds it.
        <span
          aria-hidden
          className="pointer-events-none absolute size-4 rounded-full border-2 border-primary opacity-0 motion-safe:not-inert:animate-mention-ring"
        />
      ) : null}
    </span>
  );
}
