import { isSameOrInsideProjectPath } from "@t3tools/shared/path";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path"; // fork-hook: upstream-fixes/batch-worktree-path-normalize-import

import type { Project, ThreadShell } from "./types";

export function getOrphanedWorktreePathForThread(
  threads: ReadonlyArray<Pick<ThreadShell, "id" | "worktreePath">>,
  threadId: ThreadShell["id"],
  projects: ReadonlyArray<Pick<Project, "workspaceRoot">> = [],
): string | null {
  const targetThread = threads.find((thread) => thread.id === threadId);
  if (!targetThread) {
    return null;
  }

  const targetWorktreePath = targetThread.worktreePath?.trim();
  if (!targetWorktreePath) {
    return null;
  }

  // Confirming deletion force-removes the folder, including any project or
  // other thread's checkout inside it.
  const isShared =
    threads.some(
      (thread) =>
        thread.id !== threadId &&
        thread.worktreePath !== null &&
        isSameOrInsideProjectPath(targetWorktreePath, thread.worktreePath),
    ) ||
    projects.some((project) =>
      isSameOrInsideProjectPath(targetWorktreePath, project.workspaceRoot),
    );

  return isShared ? null : targetWorktreePath;
}

/**
 * Worktrees that nothing would point at once every thread in `threadIds` is
 * gone. A path only counts when every thread linked to it is inside the batch.
 */
export function getOrphanedWorktreePathsForThreads(
  threads: ReadonlyArray<Pick<ThreadShell, "id" | "worktreePath">>,
  threadIds: ReadonlySet<ThreadShell["id"]>,
): ReadonlyArray<string> {
  const survivingPaths = new Set<string>();
  for (const thread of threads) {
    if (threadIds.has(thread.id)) continue;
    const path = thread.worktreePath?.trim();
    if (path) survivingPaths.add(normalizeProjectPathForComparison(path));
  }

  const orphaned: string[] = [];
  const seen = new Set<string>();
  for (const thread of threads) {
    if (!threadIds.has(thread.id)) continue;
    const path = thread.worktreePath?.trim();
    if (!path) continue;
    const key = normalizeProjectPathForComparison(path);
    if (survivingPaths.has(key) || seen.has(key)) continue;
    seen.add(key);
    orphaned.push(path);
  }
  return orphaned;
}

/** The same path string can identify different worktrees in different environments. */
export function scopedWorktreePathKey(environmentId: string, worktreePath: string): string {
  return `${environmentId}:${worktreePath}`;
}

export function formatWorktreePathForDisplay(worktreePath: string): string {
  const trimmed = worktreePath.trim();
  if (!trimmed) {
    return worktreePath;
  }

  const normalized = trimmed.replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = normalized.split("/");
  const lastPart = parts[parts.length - 1]?.trim() ?? "";
  return lastPart.length > 0 ? lastPart : trimmed;
}
