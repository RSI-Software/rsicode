// Fork-only (colleague-collab): Leave a thread someone else hosts. The composer, the sidebar row,
// and the thread menus share it; a team thread joins again from the composer. Free of React, so
// the menus import it without the row's components.
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  createEnvironmentRpcCommand,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  type ExecutionEnvironmentCapabilities,
  type ScopedThreadRef,
  WS_METHODS,
} from "@t3tools/contracts";
import { getMessages, msg } from "gt-react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { colleagueNamesAtomFork } from "~/state/colleagues.fork";
import { environmentProjects } from "~/state/projects";
import { environmentServerConfigsAtom } from "~/state/server";
import { toastManager } from "../ui/toast";
import { collaboratorErrorTextFork } from "./collaboratorErrors.fork";

const setJoinedCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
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
  leavableFork(
    thread,
    appAtomRegistry.get(colleagueNamesAtomFork).has(thread.environmentId),
    appAtomRegistry.get(
      environmentProjects.projectAtom(scopeProjectRef(thread.environmentId, thread.projectId)),
    )?.teamFork === true,
    appAtomRegistry.get(environmentServerConfigsAtom).get(thread.environmentId)?.environment
      .capabilities,
  );

/** Joins or leaves on the host; a failure toasts. */
export async function setJoinedFork(threadRef: ScopedThreadRef, joined: boolean): Promise<void> {
  const result = await runAtomCommand(
    appAtomRegistry,
    setJoinedCommand,
    { environmentId: threadRef.environmentId, input: { threadId: threadRef.threadId, joined } },
    { reportFailure: false },
  );
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  const error = squashAtomCommandFailure(result);
  const messages = await getMessages();
  // The share error's copy says "Could not share", which contradicts the title here.
  const shareError =
    typeof error === "object" && error !== null && "_tag" in error
      ? error._tag === "CollaboratorShareErrorFork"
      : false;
  toastManager.add({
    type: "error",
    title: joined
      ? messages(msg("Could not join the thread"))
      : messages(msg("Could not leave the thread")),
    ...(shareError
      ? {}
      : {
          description:
            collaboratorErrorTextFork(error, messages) ?? messages(msg("An error occurred.")),
        }),
  });
}
