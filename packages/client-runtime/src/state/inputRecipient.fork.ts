// Fork-only (colleague-collab): whose answer a thread waits for, as this viewer sees it. A request
// for someone else is not this viewer's input: their row says who it waits for, and nothing asks them.
import type { CollaboratorFork } from "@t3tools/contracts/collaborator.fork";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2RuntimeRequest,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";

import {
  type EnvironmentThreadShell,
  type PendingSubagentRequest,
  presentThreadShell,
} from "./models.ts";

/** The people a request waits for; the host may have no name. */
export type NeededFork = ReadonlyArray<
  Pick<CollaboratorFork, "subject"> & Partial<Pick<CollaboratorFork, "name">>
>;
type Viewer = Pick<OrchestrationV2ThreadShell, "collaboratorFork" | "collaboratorSubjectFork">;

const HOST: NeededFork = [{ subject: "host" }];

/**
 * The other people a request waits for, or null when it waits for this viewer. Empty while its text
 * is not written yet, so no one hears of a question that may be someone else's.
 */
export function othersNeededFork(
  viewer: Viewer,
  request: Pick<OrchestrationV2RuntimeRequest, "neededFork"> | null,
): NeededFork | null {
  const { collaboratorFork: access, collaboratorSubjectFork } = viewer;
  const needed = request?.neededFork ?? HOST;
  if (needed.length === 0) return needed;
  const me = access === undefined ? "host" : collaboratorSubjectFork;
  // Only `send` may answer; a frozen copy still names whoever could when it stopped.
  if ((access === undefined || access === "send") && needed.some(({ subject }) => subject === me))
    return null;
  const others = needed.filter(({ subject }) => subject !== me);
  return others.length === 0 ? HOST : others;
}

/** The shell of a thread whose input is others' to give, without their request; null for any other. */
export function presentWaitingOnOthersFork(
  environmentId: EnvironmentId,
  thread: OrchestrationV2ThreadShell,
  pendingSubagentRequest: PendingSubagentRequest | null,
): EnvironmentThreadShell | null {
  const tasks = thread.pendingBackgroundTasks;
  const request = thread.pendingRuntimeRequest;
  // Approvals stay as they are: anyone who can send may give one.
  const asksInput =
    request === null
      ? pendingSubagentRequest === "user_input" ||
        tasks?.some((task) => task.needsUserAction === true) === true
      : request.kind === "user_input";
  if (!asksInput) return null;
  const waitsOnFork = othersNeededFork(thread, request);
  if (waitsOnFork === null) return null;
  // What a subagent or a background task asks is still the host's to do.
  const hosts = thread.collaboratorFork === undefined;
  const source = {
    ...thread,
    waitsOnFork,
    pendingRuntimeRequest: null,
    ...(tasks && !hosts
      ? { pendingBackgroundTasks: tasks.map(({ needsUserAction: _host, ...task }) => task) }
      : {}),
  };
  return {
    ...presentThreadShell(environmentId, source, hosts ? pendingSubagentRequest : null),
    waitsOnFork,
  };
}
