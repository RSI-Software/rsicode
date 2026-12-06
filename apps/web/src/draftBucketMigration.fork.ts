// One-way migration: retired project routes and per-window scopes saved drafts under
// `<key>:project:…` and `<key>:window:<token>`. Before hydration each folds into the shared
// `<key>`. Existing entries win and sources only fill gaps, and the destination is written
// before a source is removed, so no text is lost.

type StringStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

interface Bucket {
  readonly state: Record<string, unknown>;
  readonly version?: number | undefined;
}

const MERGED_MAPS = [
  "draftsByThreadKey",
  "draftThreadsByThreadKey",
  "logicalProjectDraftThreadKeyByLogicalProjectKey",
] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function readBucket(storage: StringStorage, key: string): Bucket | null {
  try {
    const raw = storage.getItem(key);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !isRecord(parsed.state)) return null;
    return {
      state: parsed.state,
      version: typeof parsed.version === "number" ? parsed.version : undefined,
    };
  } catch {
    return null;
  }
}

const isLegacyBucket = (name: string, key: string): boolean =>
  key.startsWith(`${name}:project:`) || key.startsWith(`${name}:window:`);

// The destination wins every entry it already has; the older version wins, so the
// store's own `migrate` still sees legacy entries.
function mergeBuckets(destination: Bucket | null, source: Bucket): Bucket {
  const state: Record<string, unknown> = { ...source.state, ...destination?.state };
  for (const field of MERGED_MAPS) {
    const from = source.state[field];
    const into = destination?.state[field];
    state[field] = { ...(isRecord(from) ? from : {}), ...(isRecord(into) ? into : {}) };
  }
  const versions = [destination?.version, source.version].filter(
    (version): version is number => version !== undefined,
  );
  return { state, ...(versions.length > 0 ? { version: Math.min(...versions) } : {}) };
}

/** Folds every project- or window-scoped draft bucket under `name` into `name`. */
export function migrateDraftBuckets(storage: StringStorage, name: string): void {
  const sources: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key !== null && isLegacyBucket(name, key)) sources.push(key);
  }
  for (const key of sources.toSorted()) {
    const source = readBucket(storage, key);
    // An unreadable source stays put rather than being dropped.
    if (source === null) continue;
    try {
      storage.setItem(name, JSON.stringify(mergeBuckets(readBucket(storage, name), source)));
      storage.removeItem(key);
    } catch {
      // A failed write (quota, denied storage) leaves the source for the next start.
    }
  }
}

/** Runs the migration against the browser's localStorage; a no-op outside a browser. */
export function migrateDraftBucketsInBrowser(name: string): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    migrateDraftBuckets(window.localStorage, name);
  } catch {
    // Denied storage: upstream persistence stands untouched.
  }
}
