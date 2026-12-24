import type { VcsStatusLocalResult } from "@t3tools/contracts/git";
import * as Effect from "effect/Effect";

// The gitdir marker is the only record of a worktrunk thread. Report it through
// Git status instead of storing a second copy in the thread or project state.
export const makeWorktrunkStatusFork =
  (isWorktrunkWorktree: (cwd: string) => Effect.Effect<boolean>) =>
  (cwd: string) =>
  <Status extends VcsStatusLocalResult, E, R>(status: Effect.Effect<Status, E, R>) =>
    Effect.zipWith(status, isWorktrunkWorktree(cwd), (value, worktrunk) =>
      worktrunk ? { ...value, worktrunk } : value,
    );
