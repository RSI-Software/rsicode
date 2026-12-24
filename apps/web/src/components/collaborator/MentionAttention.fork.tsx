import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import type { CollaboratorMentionFork } from "@t3tools/contracts/collaborator.fork";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { msg } from "gt-react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { connectionAtomRuntime } from "~/connection/runtime";
import { useServerConfigs } from "~/state/entities";
import { createMergedEnvironmentQueryFork } from "~/state/pullRequests.fork";
import { useThreadFamiliesFork } from "./useCollaboratorRequests.fork";

export const readMentionFork = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: msg("Mark mention as read"),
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
    .filter(([, config]) => config.environment?.capabilities?.mentionsFork === true)
    .map(([environmentId]) => ({ environmentId, input: {} }));
  return new Map(useServedMentions(targets).values);
}

/** The part of a thread's link that lands on the mentioned message. */
export const mentionLinkFork = (mention: CollaboratorMentionFork) => ({
  hash: new URLSearchParams({ message: mention.messageId }).toString(),
});

/** Opening a card that holds a mention lands on the mentioned message, so seeing it reads it. */
export function useMentionRouteFork() {
  const mentions = useMentionsFork();
  return useStableCallback((ref: ScopedThreadRef) => {
    const first = mentions.get(ref.environmentId)?.find((row) => row.threadId === ref.threadId);
    return first ? mentionLinkFork(first) : {};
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
