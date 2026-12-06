import type { ServerUpdateState } from "@t3tools/client-runtime/state/server";

/** Titles the banner by its most urgent status; completed machines count only when all are. */
export function summarizeServerUpdates(states: readonly ServerUpdateState[]) {
  const count = (status: ServerUpdateState["status"]) =>
    states.filter((state) => state.status === status).length;
  const running = count("running");
  const failed = count("failed");
  const pending = count("idle");
  const total = running || failed || pending || states.length;
  const status = running ? "running" : failed ? "failed" : pending ? "idle" : "completed";
  const prefix = running
    ? "Updating"
    : failed
      ? "Could not update"
      : pending
        ? "Update available for"
        : "Updated";
  return { status, title: `${prefix} ${total} ${total === 1 ? "machine" : "machines"}` } as const;
}

/** A completed update's notice is dismissed per attempt, like a failure's. */
export function dismissCompletedServerUpdateFork(
  next: Set<string | ServerUpdateState>,
  state: ServerUpdateState,
) {
  if (state.status === "completed") next.add(state);
}
