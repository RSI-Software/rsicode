// Fork-only (colleague-collab): which saved colleagues one window attaches, and when it tries again.
import type { ColleagueFork, EnvironmentId } from "@t3tools/contracts";

/**
 * Whether this app holds no working pairing to the colleague: none in the catalog, or one their
 * host refused, as when a merge of two subjects there ended this one. Pairing through the grant
 * fixes it; a removal revokes the grant, so that pairing fails and the colleague drops instead.
 */
export const colleagueUnattachedFork = (
  colleague: ColleagueFork,
  known: ReadonlySet<EnvironmentId>,
  refused: ReadonlySet<EnvironmentId>,
) => !known.has(colleague.environmentId) || refused.has(colleague.environmentId);

/**
 * Attaches each unattached colleague, one attach in flight per colleague. A failed attach is
 * tried again with the next list (a change, or a resubscribe after a reconnect) or the next
 * `retry`, since a colleague's server gives no sign it is back. A re-save (new savedAt) is a new
 * attach.
 */
export function createColleagueAttacherFork<T extends ColleagueFork = ColleagueFork>() {
  const tried = new Map<string, { list: ReadonlyArray<T>; retry: number }>();
  const inFlight = new Set<string>();
  return (input: {
    readonly colleagues: ReadonlyArray<T>;
    readonly known: ReadonlySet<EnvironmentId>;
    readonly refused: ReadonlySet<EnvironmentId>;
    readonly retry: number;
    readonly attach: (colleague: T) => Promise<unknown>;
  }) => {
    const started: Promise<unknown>[] = [];
    for (const colleague of input.colleagues) {
      const key = `${colleague.environmentId}:${colleague.savedAt}`;
      const last = tried.get(key);
      if (!colleagueUnattachedFork(colleague, input.known, input.refused) || inFlight.has(key)) {
        continue;
      }
      if (last?.list === input.colleagues && last.retry === input.retry) continue;
      tried.set(key, { list: input.colleagues, retry: input.retry });
      inFlight.add(key);
      started.push(input.attach(colleague).finally(() => inFlight.delete(key)));
    }
    return Promise.all(started);
  };
}
