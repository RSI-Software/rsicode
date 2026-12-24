import { GitCommandError } from "@t3tools/contracts/git";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import type * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import type * as WorktrunkHookRunner from "./WorktrunkHookRunner.ts";

export const makeWorktrunkRemovalFork = Effect.fn("WorktrunkRemoval.make")(function* (
  git: Pick<GitVcsDriver.GitVcsDriver["Service"], "listWorktreePaths" | "removeWorktree">,
  hooks: WorktrunkHookRunner.WorktrunkHookRunner["Service"],
) {
  const path = yield* Path.Path;
  const fileSystem = yield* FileSystem.FileSystem;
  const removeWorktree: GitVcsDriver.GitVcsDriver["Service"]["removeWorktree"] = Effect.fn(
    "GitWorkflowService.removeWorktree",
  )(function* (input) {
    const target = path.resolve(input.cwd, input.path);
    const worktreePath = yield* fileSystem
      .realPath(target)
      .pipe(Effect.orElseSucceed(() => target));
    const hookInput = { projectCwd: input.cwd, worktreePath };
    // The marker lives in the gitdir that removal deletes. Check the project's
    // registration before running any hooks, not just the target's marker.
    const runHooks =
      (yield* hooks.isWorktrunkWorktree(worktreePath)) &&
      (yield* git.listWorktreePaths(input.cwd)).includes(worktreePath);
    if (runHooks) {
      const preRemove = yield* hooks.runPreRemoveHook(hookInput);
      if (preRemove.status === "failed") {
        return yield* new GitCommandError({
          operation: "GitWorkflowService.removeWorktree",
          command: "wt hook pre-remove",
          cwd: worktreePath,
          detail: preRemove.detail,
          ...(preRemove.exitCode === null ? {} : { exitCode: preRemove.exitCode }),
        });
      }
    }
    yield* git.removeWorktree(input);
    if (runHooks) yield* hooks.runPostRemoveHook(hookInput);
  });
  return removeWorktree;
});
