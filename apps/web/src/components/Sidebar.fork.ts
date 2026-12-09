// Fork-only: the one seam `Sidebar.tsx` takes fork features through. Each domain keeps its code in
// its own `*.fork` files; this file only composes them, so retiring a domain deletes its lines here.
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts";

import { ThreadActiveReorderUnsupportedError } from "../hooks/useThreadActions";
import {
  attemptResetThreadOrderFork,
  reorderActiveThreadFork,
} from "../hooks/useThreadActions.fork";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { useSidebarThreadForkFork } from "../hooks/useThreadActionMenu.fork";
import { liftCollaboratorRequestsFork } from "./collaborator/collaboratorRequests.logic.fork";
import {
  loadSidebarThreadMenuFork,
  useSidebarColleagueCollabFork,
} from "./collaborator/SidebarSeam.fork";
import { type ThreadActionMenuId, threadActionRequiresOperate } from "./threadActionMenu.logic";

export {
  ColleagueInboxSwitchFork,
  TeamProjectMarkFork,
  useInboxSearchScopeFork,
  useInboxSettledShelfFork,
  useInboxSidebarListFork,
} from "./collaborator/SidebarSeam.fork";
export { ThreadGroupDropMonitorFork, takeThreadGroupDropFork } from "./sidebar/threadGroups.fork";
export { confirmWorktreeBatchFork } from "./sidebar/deleteWorktreeBatch.fork";

type InboxListsFork = (thread: EnvironmentThreadShell) => boolean;

/** The inbox view's list filter, which the sidebar's thread input carries without a typed slot. */
function inboxListsOf(input: object): InboxListsFork | undefined {
  if (!("inboxListsFork" in input) || typeof input.inboxListsFork !== "function") return undefined;
  return input.inboxListsFork as InboxListsFork;
}

/** The keys of threads whose pin the inbox view hides, which the sidebar's input carries untyped. */
function pinHiddenOf(input: object): ReadonlySet<string> | undefined {
  if (!("pinHiddenFork" in input) || !(input.pinHiddenFork instanceof Set)) return undefined;
  return input.pinHiddenFork as ReadonlySet<string>;
}

/** Passes the inbox filter and hidden pins from the sidebar's thread input to its partition input. */
export const inboxListsPassFork = (input: object) => {
  const inboxListsFork = inboxListsOf(input);
  const pinHiddenFork = pinHiddenOf(input);
  return {
    ...(inboxListsFork !== undefined && { inboxListsFork }),
    ...(pinHiddenFork !== undefined && { pinHiddenFork }),
  };
};

/** The threads a drag may move: none whose pin the inbox view hides. */
export const draggableThreadsFork = <T extends EnvironmentThreadShell>(
  input: object,
  threads: readonly T[],
): readonly T[] => {
  const hidden = pinHiddenOf(input);
  return hidden === undefined
    ? threads
    : threads.filter(
        (thread) => !hidden.has(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))),
      );
};

/** The thread list's fork inputs: the inbox filter, and collaborator requests lifted to Active. */
export const partitionThreadListFork = (input: object) => ({
  includeThreadFork: inboxListsOf(input),
  adjustSectionsFork: ({
    active,
    working,
  }: {
    readonly active: EnvironmentThreadShell[];
    readonly working: EnvironmentThreadShell[];
  }) => liftCollaboratorRequestsFork(active, working),
});

export function useSidebarFork() {
  const colleague = useSidebarColleagueCollabFork();
  const threadFork = useSidebarThreadForkFork();
  // Only the reorder command, not all of useThreadActions, which Sidebar already mounts.
  const reorderActiveThreadMutation = useOrchestrationCommand(threadEnvironment.reorderActive, {
    reportFailure: false,
  });
  const resetOrder = attemptResetThreadOrderFork(
    reorderActiveThreadFork({
      reorderActiveThreadMutation,
      unsupportedError: ThreadActiveReorderUnsupportedError,
    }),
  );
  return {
    ...colleague,
    /**
     * A thread menu's fork entries. `dispatch` runs them, behind the operate check `allowed`
     * applies to each action that needs it, and says whether it took the action.
     */
    loadThreadMenu: async (threadRef: ScopedThreadRef, thread: EnvironmentThreadShell) => {
      const collab = await loadSidebarThreadMenuFork(threadRef, thread);
      const actions: Partial<Record<ThreadActionMenuId, () => unknown>> = {
        fork: () => threadFork.dispatch(threadRef),
        "reset-order": () => resetOrder(threadRef),
        "share-collaborator": collab.share,
      };
      return {
        props: {
          ...collab.props,
          fork: threadFork.menuState(threadRef, thread),
          hasManualOrder: thread.activeOrderKey != null,
        },
        dispatch: (action: ThreadActionMenuId, allowed: () => boolean): boolean => {
          if (collab.dispatch(action)) return true;
          const run = actions[action];
          if (run === undefined) return false;
          if (!threadActionRequiresOperate(action) || allowed()) void run();
          return true;
        },
      };
    },
  };
}
