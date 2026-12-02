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
import { useNavigate } from "@tanstack/react-router";
import { T, Var, msg } from "gt-react";
import { AtSignIcon } from "lucide-react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { m } from "~/i18n/messages";
import { connectionAtomRuntime } from "~/connection/runtime";
import { useServerConfigs } from "~/state/entities";
import { createMergedEnvironmentQueryFork } from "~/state/pullRequests.fork";
import { buildThreadRouteParams } from "~/threadRoutes";
import { Button } from "../ui/button";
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

/** A sidebar card's mention attention: whether the card holds one, and the row that shows it. */
export function useMentionCardFork(environmentId: EnvironmentId, threadId: ThreadId) {
  const mentions = (useMentionsFork().get(environmentId) ?? []).filter(
    (mention) => mention.threadId === threadId,
  );
  const first = mentions[0];
  return {
    active: first !== undefined,
    attention: first ? (
      <MentionAttentionFork environmentId={environmentId} mention={first} count={mentions.length} />
    ) : null,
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

function MentionAttentionFork({
  environmentId,
  mention,
  count,
}: {
  environmentId: EnvironmentId;
  mention: CollaboratorMentionFork;
  count: number;
}) {
  const navigate = useNavigate();
  return (
    <div
      className="flex h-6 min-w-0 items-center gap-1 text-xs text-primary"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <AtSignIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">
        <Button
          variant="link"
          size="xs"
          onClick={() => {
            void navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(scopeThreadRef(environmentId, mention.threadId)),
              hash: new URLSearchParams({ message: mention.messageId }).toString(),
            });
          }}
        >
          <T>
            <Var>{mention.senderName}</Var> mentioned you
          </T>
          {count > 1 ? ` +${count - 1}` : null}
        </Button>
      </span>
    </div>
  );
}
