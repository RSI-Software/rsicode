// Fork-only (colleague-collab): which saved colleagues one window attaches, and when it tries again.
import type { ColleagueFork } from "@t3tools/contracts/collaborator.fork";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

/**
 * Whether this app holds no working pairing to the colleague: none in the catalog, or one their
 * host refused after a merge there moved this server to another subject (`theirSubject` differs
 * from the one this device last paired under). A refusal with the same subject is a revoke, so it
 * stays; a server that sends no `theirSubject` never merges, so its refusals stay too.
 */
export const colleagueUnattachedFork = (
  colleague: ColleagueFork,
  known: ReadonlySet<EnvironmentId>,
  refused: ReadonlySet<EnvironmentId>,
  pairedUnder: ReadonlyMap<EnvironmentId, string>,
) =>
  !known.has(colleague.environmentId) ||
  (refused.has(colleague.environmentId) &&
    colleague.theirSubject !== undefined &&
    colleague.theirSubject !== pairedUnder.get(colleague.environmentId));

/**
 * Attaches each unattached colleague, one attach in flight per colleague. A failed attach is
 * tried again with the next list (a change, or a resubscribe after a reconnect) or the next
 * `retry`, since a colleague's server gives no sign it is back. A re-save (new savedAt) is a new
 * attach.
 */
export function createColleagueAttacherFork<T extends ColleagueFork = ColleagueFork>(
  pairedUnder: Map<EnvironmentId, string>,
  save: (environmentId: EnvironmentId, theirSubject: string) => void,
) {
  const tried = new Map<string, { list: ReadonlyArray<T>; retry: number }>();
  const inFlight = new Set<string>();
  return (input: {
    readonly colleagues: ReadonlyArray<T>;
    readonly known: ReadonlySet<EnvironmentId>;
    readonly refused: ReadonlySet<EnvironmentId>;
    readonly retry: number;
    /** Resolves `true` once paired. */
    readonly attach: (colleague: T) => Promise<boolean>;
  }) => {
    const started: Promise<unknown>[] = [];
    for (const colleague of input.colleagues) {
      const key = `${colleague.environmentId}:${colleague.savedAt}`;
      const last = tried.get(key);
      if (
        !colleagueUnattachedFork(colleague, input.known, input.refused, pairedUnder) ||
        inFlight.has(key)
      ) {
        continue;
      }
      if (last?.list === input.colleagues && last.retry === input.retry) continue;
      tried.set(key, { list: input.colleagues, retry: input.retry });
      inFlight.add(key);
      const paired = async () => {
        if (!(await input.attach(colleague)) || colleague.theirSubject === undefined) return;
        pairedUnder.set(colleague.environmentId, colleague.theirSubject);
        save(colleague.environmentId, colleague.theirSubject);
      };
      started.push(paired().finally(() => inFlight.delete(key)));
    }
    return Promise.all(started);
  };
}
