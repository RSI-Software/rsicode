import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  type CollaboratorMentionFork,
  type EnvironmentId,
  type ThreadId,
  WS_METHODS,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, Var, useGT, msg } from "gt-react";
import { AtSignIcon, XIcon } from "lucide-react";
import { m } from "~/i18n/messages";
import { connectionAtomRuntime } from "~/connection/runtime";
import { useServerConfigs } from "~/state/entities";
import { createMergedEnvironmentQueryFork } from "~/state/pullRequests.fork";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { Button } from "../ui/button";
import { useThreadFamiliesFork } from "./useCollaboratorRequests.fork";

export const readMentionFork = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: m(msg("Mark mention as read")),
  tag: WS_METHODS.collaboratorReadMentionFork,
});

const mentions = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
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
  const gt = useGT();
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const navigate = useNavigate();
  const read = useAtomCommand(readMentionFork);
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
      <Button
        variant="ghost"
        size="icon-xs"
        disabled={!canRead}
        aria-label={gt("Dismiss mention")}
        onClick={() => {
          void read({
            environmentId,
            input: { threadId: mention.threadId, messageId: mention.messageId },
          });
        }}
      >
        <XIcon aria-hidden className="size-3" />
      </Button>
    </div>
  );
}
