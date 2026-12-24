import type { ConfirmDialogOptions } from "@t3tools/contracts/ipc";

import { settlePromise } from "@t3tools/client-runtime/state/runtime";

export interface WorktreeBatchFork {
  readonly decision: "delete" | "keep";
  readonly pathKeys: ReadonlySet<string>;
}

/** Asks once for a batch delete's orphaned worktrees; null when the dialog fails. */
export async function confirmWorktreeBatchFork(
  orphanedWorktreePathKeys: ReadonlySet<string>,
  confirm: (message: string, options?: ConfirmDialogOptions) => Promise<boolean>,
): Promise<WorktreeBatchFork | null> {
  if (orphanedWorktreePathKeys.size === 0) {
    return { decision: "keep", pathKeys: orphanedWorktreePathKeys };
  }
  const confirmed = await settlePromise(() =>
    confirm(
      [
        "Delete the worktrees too?",
        orphanedWorktreePathKeys.size === 1
          ? "There is 1 worktree linked only to the threads you're deleting."
          : `There are ${orphanedWorktreePathKeys.size} worktrees linked only to the threads you're deleting.`,
      ].join("\n"),
      { variant: "destructive" },
    ),
  );
  if (confirmed._tag === "Failure") return null;
  return { decision: confirmed.value ? "delete" : "keep", pathKeys: orphanedWorktreePathKeys };
}
