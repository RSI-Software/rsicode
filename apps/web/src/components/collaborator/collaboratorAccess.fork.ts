// Fork-only (colleague-collab): who a thread is shared with, and their access. The share dialog and
// the thread details card read the same live list, so a colleague joining shows at once.
import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import {
  type CollaboratorAccessFork,
  isCollaboratorSessionFork,
} from "@t3tools/contracts/collaborator.fork";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { msg } from "gt-react";

import type { ComposerThreadTarget } from "~/composerDraftStore";
import { connectionAtomRuntime } from "~/connection/runtime";
import { readThreadShell } from "~/state/entities";
import { serverEnvironment } from "~/state/server";
import { environmentSession, readEnvironmentScope } from "~/state/session";
import { environmentSnapshotAtom } from "~/state/shell";
import { liftColleagueInboxVetoOnceFork } from "./colleagueInboxState.fork";

export const threadSharesSubscription = createEnvironmentRpcSubscriptionAtomFamily(
  connectionAtomRuntime,
  {
    label: "environment-data:collaborator:thread-shares",
    tag: WS_METHODS.collaboratorThreadSharesFork,
  },
);

export const setAccessCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "change collaborator access",
  tag: WS_METHODS.collaboratorSetAccessFork,
});

export const ACCESS: Record<CollaboratorAccessFork, { label: string; detail: string }> = {
  approve: { label: msg("Needs approval"), detail: msg("Each message waits for you to send it") },
  send: { label: msg("Can send"), detail: msg("Messages go straight to the agent") },
};

/** A collaborator's copy is the host's thread, so pinning, settling, and snoozing stay the host's. */
export const collaboratorRowControlsFork = (thread: { readonly collaboratorFork?: string }) =>
  thread.collaboratorFork === undefined
    ? {}
    : { settlementSupported: false, snoozeSupported: false, pinningSupported: false };

/** A collaborator's archived row reads only: unarchiving and deleting stay the host's. */
export const archivedRowControlsFork = (thread: { readonly collaboratorFork?: string }) =>
  thread.collaboratorFork === undefined ? {} : { control: null, onContextMenu: undefined };

const sharedToSend = (thread: { readonly collaboratorFork?: string } | null | undefined) =>
  thread?.collaboratorFork === "send" || thread?.collaboratorFork === "approve";

/** A collaborator's message is checked by the host's server, so browsing their inbox never blocks it. */
export const readSendPermittedFork = (
  environmentId: EnvironmentId,
  thread: { readonly collaboratorFork?: string } | undefined,
) => sharedToSend(thread) || readEnvironmentScope(environmentId, AuthOrchestrationOperateScope);

/** The same for the upload of that message's files: its next operate check skips the inbox veto. */
export const permitSharedUploadFork = (job: {
  readonly environmentId: EnvironmentId;
  readonly draftTarget?: ComposerThreadTarget;
}) => {
  const target = job.draftTarget;
  if (typeof target !== "object" || target.environmentId !== job.environmentId) return;
  if (sharedToSend(readThreadShell(target))) liftColleagueInboxVetoOnceFork(job.environmentId);
};

const useHostSessionFork = (environmentId: EnvironmentId) =>
  useAtomValue(
    environmentSession.sessionStateValueAtom(environmentId),
    (session) => session !== null && !isCollaboratorSessionFork(session),
  );

/**
 * A collaborator's session on the host's environment; false for the host, and while it loads.
 * With no session, as while the host is offline, a copy of shared threads still marks one.
 */
export const useCollaboratorSessionFork = (environmentId: EnvironmentId) => {
  const session = useAtomValue(environmentSession.sessionStateValueAtom(environmentId), (value) =>
    value === null ? null : isCollaboratorSessionFork(value),
  );
  const sharedCopy = useAtomValue(
    environmentSnapshotAtom(environmentId),
    (snapshot) =>
      snapshot !== null &&
      snapshot !== undefined &&
      [...snapshot.threads, ...snapshot.archivedThreads].some(
        (thread) => thread.collaboratorFork !== undefined,
      ),
  );
  return session ?? sharedCopy;
};

/** Thread details rows that act on the host's machine; the server refuses them to a collaborator. */
export const hostOnlyDetailsFork = (collaborator: boolean) =>
  collaborator
    ? { openIn: false, scripts: false, branch: false, git: false, repositories: false }
    : {};

/** Automations stay the host's: a collaborator session, or one still loading, never asks for them. */
export const useHostScheduledTasksFork = (environmentId: EnvironmentId) =>
  useHostSessionFork(environmentId)
    ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} })
    : null;

/** The automation a message names, or none where `useHostScheduledTasksFork` would not ask. */
export const useHostScheduledTaskIdFork = <T>(environmentId: EnvironmentId, taskId: T) =>
  useHostSessionFork(environmentId) ? taskId : undefined;
