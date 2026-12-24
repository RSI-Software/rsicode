// Fork-only (colleague-collab): Leave a thread someone else hosts. The composer, the sidebar row,
// and the thread menus share it; a team thread joins again from the composer. While the host is
// offline, my own server queues the leave. Free of React, so the menus import it without the row's
// components.
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import {
  type AtomCommandResult,
  createEnvironmentRpcCommand,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type {
  ExecutionEnvironmentCapabilities,
  ScopedThreadRef,
} from "@t3tools/contracts/environment";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { getMessages, msg } from "gt-react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { colleagueNamesAtomFork } from "~/state/colleagues.fork";
import { environmentPresentations } from "~/state/presentation";
import { environmentProjects } from "~/state/projects";
import { environmentServerConfigsAtom } from "~/state/server";
import { toastManager } from "../ui/toast";
import { collaboratorErrorTextFork } from "./collaboratorErrors.fork";
import {
  queueCommand,
  queuedLeavesAtom,
  queueServersAtom,
  unqueueCommand,
} from "./colleagueOutboxState.fork";

export const setJoinedCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "join or leave a colleague's thread",
  tag: WS_METHODS.collaboratorSetJoinedFork,
});

export type LeaveThread = Pick<
  EnvironmentThreadShell,
  "environmentId" | "id" | "projectId" | "collaboratorFork" | "collaboratorViaTeamFork"
>;

/** A live share, by hand or by joining a team thread; team access alone has nothing to leave. */
export const joinedFork = (thread: LeaveThread) =>
  (thread.collaboratorFork === "approve" || thread.collaboratorFork === "send") &&
  thread.collaboratorViaTeamFork !== true;

/** A host before hand-share Leave refuses it, so only a team thread leaves there. */
export const handLeaveServedFork = (capabilities: ExecutionEnvironmentCapabilities | undefined) =>
  capabilities?.collaboratorLeaveFork === true;

/** Only a saved colleague leaves: a host never shares with a one-time guest again. */
export const leavableFork = (
  thread: LeaveThread,
  saved: boolean,
  team: boolean,
  capabilities: ExecutionEnvironmentCapabilities | undefined,
) => joinedFork(thread) && saved && (team || handLeaveServedFork(capabilities));

/** The thread menus' Leave gate, read once as the menu opens. */
export const canLeaveThreadFork = (thread: LeaveThread) =>
  !appAtomRegistry
    .get(queuedLeavesAtom)
    .has(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))) &&
  leavableFork(
    thread,
    appAtomRegistry.get(colleagueNamesAtomFork).has(thread.environmentId),
    appAtomRegistry.get(
      environmentProjects.projectAtom(scopeProjectRef(thread.environmentId, thread.projectId)),
    )?.teamFork === true,
    appAtomRegistry.get(environmentServerConfigsAtom).get(thread.environmentId)?.environment
      .capabilities,
  );

const quiet = { reportFailure: false } as const;

/** One toast per waiting leave, closed once the leave is undone or delivered. */
export const leaveToastId = (threadRef: ScopedThreadRef) =>
  `colleague-leave:${scopedThreadKey(threadRef)}`;

/** Joins or leaves on the host, or queues a leave while the host is offline; a failure toasts. */
export async function setJoinedFork(threadRef: ScopedThreadRef, joined: boolean): Promise<void> {
  const { environmentId, threadId } = threadRef;
  const messages = await getMessages();
  const failed = (description?: string) =>
    toastManager.add({
      type: "error",
      title: joined
        ? messages(msg("Could not join the thread"))
        : messages(msg("Could not leave the thread")),
      ...(description === undefined ? {} : { description }),
    });
  const presentation = appAtomRegistry.get(
    environmentPresentations.presentationAtom(environmentId),
  );
  const online = presentation?.connection.phase === "connected";
  const server = joined ? undefined : appAtomRegistry.get(queueServersAtom).get(environmentId);
  const name = appAtomRegistry.get(colleagueNamesAtomFork).get(environmentId) ?? "";
  // Without its host, a session's scopes are unknown, so the request would fail as a refusal.
  if (!online && server === undefined) {
    failed(messages(msg`${{ environment: name }} is offline`));
    return;
  }
  const result: AtomCommandResult<unknown, unknown> =
    online || server === undefined
      ? await runAtomCommand(
          appAtomRegistry,
          setJoinedCommand,
          { environmentId, input: { threadId, joined } },
          quiet,
        )
      : await runAtomCommand(
          appAtomRegistry,
          queueCommand,
          { environmentId: server, input: { environmentId, threadId, leaveFork: true } },
          quiet,
        );
  if (result._tag !== "Failure") {
    if (online) return;
    toastManager.add({
      id: leaveToastId(threadRef),
      type: "success",
      title: messages(msg`You'll leave when ${{ name }} is back`),
      actionProps: {
        children: messages(msg("Undo")),
        onClick: () => void undoLeaveFork(threadRef),
      },
    });
    return;
  }
  if (isAtomCommandInterrupted(result)) return;
  const error = squashAtomCommandFailure(result);
  // The share error's copy says "Could not share", which contradicts the title here.
  const shareError =
    typeof error === "object" && error !== null && "_tag" in error
      ? error._tag === "CollaboratorShareErrorFork"
      : false;
  failed(
    shareError
      ? undefined
      : (collaboratorErrorTextFork(error, messages) ?? messages(msg("An error occurred."))),
  );
}

/** Takes back a leave that still waits for its host. */
export async function undoLeaveFork(threadRef: ScopedThreadRef): Promise<void> {
  toastManager.close(leaveToastId(threadRef));
  const leave = appAtomRegistry.get(queuedLeavesAtom).get(scopedThreadKey(threadRef));
  const result =
    leave === undefined
      ? undefined
      : await runAtomCommand(
          appAtomRegistry,
          unqueueCommand,
          { environmentId: leave.server, input: { id: leave.id } },
          quiet,
        );
  if (result?._tag === "Success") return;
  const messages = await getMessages();
  toastManager.add({ type: "error", title: messages(msg("Could not undo the leave")) });
}
