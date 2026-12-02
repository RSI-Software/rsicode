// Fork-only (colleague-collab): forgets the machine of a colleague my machines removed.
import type { EnvironmentId } from "@t3tools/contracts";

export interface KnownColleagueFork {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  /** Absent on lists stored before machines shared a subject. */
  readonly subject?: string | undefined;
  /** The machine of mine that listed them; absent on lists stored before lists joined. */
  readonly server?: EnvironmentId | undefined;
}

/**
 * One window's reconciler, seeded with the device's last list, so a removal made while it was
 * closed still applies; a failed removal is retried with the next list. A machine is forgotten
 * once every machine of mine that listed it answers without it: one offline forgets no one.
 */
export function createColleagueReconcilerFork(
  seed: ReadonlyArray<KnownColleagueFork>,
  write: (list: ReadonlyArray<KnownColleagueFork>) => void,
) {
  let last = seed;
  let queue = Promise.resolve();
  return (input: {
    /** One entry per machine of mine listing a colleague machine. */
    readonly current: ReadonlyArray<KnownColleagueFork>;
    /** My machines whose colleague list answered. */
    readonly answered: ReadonlySet<EnvironmentId>;
    readonly known: ReadonlySet<EnvironmentId>;
    readonly remove: (environmentId: EnvironmentId) => Promise<boolean>;
    /** `stays`: a machine of mine still lists them on another machine, so only this one went. */
    readonly forgotten: (colleague: KnownColleagueFork, stays: boolean) => void;
  }) =>
    (queue = queue.then(async () => {
      const kept = new Set(input.current.map((colleague) => colleague.environmentId));
      const answered = (colleague: KnownColleagueFork) =>
        colleague.server === undefined || input.answered.has(colleague.server);
      // An unanswered machine of mine keeps what it listed until it answers.
      const carried = last.filter(
        (colleague) => !answered(colleague) && input.known.has(colleague.environmentId),
      );
      const handled = new Set<EnvironmentId>();
      for (const colleague of last) {
        const { environmentId } = colleague;
        if (kept.has(environmentId) || !input.known.has(environmentId)) continue;
        if (handled.has(environmentId)) continue;
        handled.add(environmentId);
        const listings = last.filter((entry) => entry.environmentId === environmentId);
        if (!listings.every(answered)) continue;
        if (!(await input.remove(environmentId))) {
          carried.push(...listings);
          continue;
        }
        const stays = input.current.some((other) =>
          listings.some(
            (entry) =>
              entry.subject !== undefined &&
              other.subject === entry.subject &&
              other.server === entry.server,
          ),
        );
        input.forgotten(colleague, stays);
      }
      last = [...input.current, ...carried];
      write(last);
    }));
}
