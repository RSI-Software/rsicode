// Fork-only (colleague-collab): everything Sidebar.tsx takes from colleague collaboration, so the
// upstream file carries one import and one hook per injection site.
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts";

import { collaboratorRowControlsFork } from "./collaboratorAccess.fork";
import { openCollaboratorShareDialog } from "./collaboratorShareDialogState.fork";
import { useColleagueInboxFork } from "./ColleagueInbox.fork";
import {
  canForkColleagueThreadFork,
  openColleagueForkDialogFork,
} from "./colleagueForkDialogState.fork";
import {
  collaboratorShareOfferedFork,
  dispatchColleagueShareFork,
  loadColleagueShareTargetsFork,
} from "./colleagueShare.fork";
import { canLeaveThreadFork } from "./leaveThread.fork";
import { useMentionRouteFork } from "./MentionAttention.fork";
import { useSharedCardPropsFork } from "./SharedThreadCard.fork";

export {
  ColleagueInboxSwitchFork,
  useInboxSearchScopeFork,
  useInboxSettledShelfFork,
  useInboxSidebarListFork,
} from "./ColleagueInbox.fork";
export { TeamProjectMarkFork } from "./TeamProject.fork";

type SharedCardPropsFork = ReturnType<typeof useSharedCardPropsFork>;

/** The sidebar's inbox view, its mention route, and a row's collaborator props. */
export function useSidebarColleagueCollabFork() {
  const inbox = useColleagueInboxFork();
  const sharedCardProps = useSharedCardPropsFork();
  const mentionRoute = useMentionRouteFork();
  /** My pins exist only in My inbox, so no other view offers to pin, unpin, or drop in Pinned. */
  const pins = inbox.view === "mine";
  return {
    inbox,
    pins,
    /** The section labels a drag shows above an Active row: Pinned and Active, or Active alone. */
    groupProps: pins ? {} : { canPin: false },
    pinsLabels: (section: string) => (section === "pinned" || !pins ? 1 : 2),
    mentionRoute,
    rowProps: (thread: EnvironmentThreadShell, project: Parameters<SharedCardPropsFork>[1]) => ({
      ...(!pins && { pinningSupported: false }),
      ...collaboratorRowControlsFork(thread),
      ...sharedCardProps(thread, project),
    }),
  };
}

/** A thread menu's collaborator entries; `dispatch` runs those that skip the operate check. */
export async function loadSidebarThreadMenuFork(
  threadRef: ScopedThreadRef,
  thread: EnvironmentThreadShell,
) {
  const colleaguesFork = await loadColleagueShareTargetsFork(threadRef);
  return {
    props: {
      canShareWithCollaboratorFork: collaboratorShareOfferedFork(threadRef.environmentId),
      colleaguesFork,
      colleagueForkFork: canForkColleagueThreadFork(thread),
      leaveFork: canLeaveThreadFork(thread),
    },
    dispatch: (action: string): boolean => {
      const share = dispatchColleagueShareFork(threadRef, action, colleaguesFork);
      if (share !== false) {
        void share;
        return true;
      }
      if (action !== "fork-to-my-machine") return false;
      openColleagueForkDialogFork(threadRef);
      return true;
    },
    share: () => openCollaboratorShareDialog(threadRef),
  };
}
