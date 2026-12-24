import type { ForkThreadEnvMode } from "@t3tools/contracts/environment.fork";
import type { ThreadEnvMode } from "@t3tools/contracts/environment";

/**
 * Fork: the stored thread env mode — the wire type plus the fork-only
 * "worktrunk". Storage, the projection database, and t3.json speak this form;
 * it must never reach a wire field directly.
 */
export type StoredThreadEnvMode = ForkThreadEnvMode;

/**
 * True for every mode that gives the thread its own git worktree. `worktrunk`
 * is a `worktree` that also runs the repository's Worktrunk hooks, so code
 * deciding on worktree-shaped behaviour (branch pickers, base selection,
 * checkout mismatch) treats the two alike.
 */
export function isWorktreeEnvMode(mode: StoredThreadEnvMode): boolean {
  return mode !== "local";
}

/**
 * Fork: the same priority order as upstream's `resolveDefaultThreadEnvMode`
 * in `threadEnvMode.ts`, keeping the exact stored mode including "worktrunk".
 * Only fork-aware surfaces may consume this — pair the result through
 * {@link toWireThreadEnvModeFields} before it touches a wire field.
 */
export function resolveDefaultStoredThreadEnvMode(sources: {
  readonly projectSetting: StoredThreadEnvMode | null | undefined;
  readonly projectFile: StoredThreadEnvMode | null | undefined;
  readonly globalDefault: StoredThreadEnvMode;
}): StoredThreadEnvMode {
  return sources.projectSetting ?? sources.projectFile ?? sources.globalDefault;
}

/**
 * Fork: the wire stand-in for a stored thread mode. A released client only
 * decodes `local` and `worktree`, so `worktrunk` travels as the `worktree` it
 * behaves like and the `...Fork` sibling carries the exact value alongside.
 */
function toWireThreadEnvMode(mode: StoredThreadEnvMode): ThreadEnvMode {
  return mode === "worktrunk" ? "worktree" : mode;
}

/**
 * Fork: the field pair a `defaultThreadEnvMode` wire slot carries. The sibling
 * is omitted whenever the wire value is already exact, so the common case adds
 * no websocket bytes.
 */
export function toWireThreadEnvModeFields(mode: StoredThreadEnvMode): {
  readonly defaultThreadEnvMode: ThreadEnvMode;
  readonly defaultThreadEnvModeFork?: StoredThreadEnvMode;
} {
  const wire = toWireThreadEnvMode(mode);
  return wire === mode
    ? { defaultThreadEnvMode: wire }
    : { defaultThreadEnvMode: wire, defaultThreadEnvModeFork: mode };
}

/**
 * Fork: the same pair for a nullable override, where null means "no override"
 * and must survive the round trip as null rather than as a mode.
 */
export function toWireThreadEnvModeOverrideFields(mode: StoredThreadEnvMode | null): {
  readonly defaultThreadEnvMode: ThreadEnvMode | null;
  readonly defaultThreadEnvModeFork?: StoredThreadEnvMode;
} {
  return mode === null ? { defaultThreadEnvMode: null } : toWireThreadEnvModeFields(mode);
}

/**
 * Fork: the stored mode behind a wire field pair. The sibling wins when a fork
 * server sent one; otherwise the wire value is already the whole truth, which
 * is also what an older server that predates the sibling sends.
 */
export function fromWireThreadEnvModeFields(fields: {
  readonly defaultThreadEnvMode: ThreadEnvMode;
  readonly defaultThreadEnvModeFork?: StoredThreadEnvMode | undefined;
}): StoredThreadEnvMode;
export function fromWireThreadEnvModeFields(fields: {
  readonly defaultThreadEnvMode?: ThreadEnvMode | null | undefined;
  readonly defaultThreadEnvModeFork?: StoredThreadEnvMode | undefined;
}): StoredThreadEnvMode | null | undefined;
export function fromWireThreadEnvModeFields(fields: {
  readonly defaultThreadEnvMode?: ThreadEnvMode | null | undefined;
  readonly defaultThreadEnvModeFork?: StoredThreadEnvMode | undefined;
}): StoredThreadEnvMode | null | undefined {
  return fields.defaultThreadEnvModeFork ?? fields.defaultThreadEnvMode;
}

/**
 * Fork: the wire field pair for a settings patch that names the
 * thread-env-mode pair. `null` clears the mode and must stay `null` rather
 * than coerce to a stored mode.
 */
export function replaceWireThreadEnvModeFields(fields: {
  readonly defaultThreadEnvMode: ThreadEnvMode | null;
  readonly defaultThreadEnvModeFork?: ForkThreadEnvMode | undefined;
}) {
  return toWireThreadEnvModeOverrideFields(fromWireThreadEnvModeFields(fields) ?? null);
}

export function allowPairedThreadEnvModeFork(
  unscopableKeys: string[],
  serverPatch: { readonly defaultThreadEnvMode?: ThreadEnvMode | null | undefined },
): void {
  if (!("defaultThreadEnvMode" in serverPatch)) return;
  const index = unscopableKeys.indexOf("defaultThreadEnvModeFork");
  if (index !== -1) unscopableKeys.splice(index, 1);
}

/**
 * Fork: applies a project-scope patch's thread-env-mode fields onto a project settings override
 * in place. The pair replaces wholesale so a stale `...Fork` sibling never survives, and a
 * resolved null ("Inherit") removes the pair, as other project-scoped keys drop on a null patch.
 */
export function patchProjectThreadEnvModeOverride(
  next: Record<string, unknown>,
  serverPatch: {
    readonly defaultThreadEnvMode?: ThreadEnvMode | null | undefined;
    readonly defaultThreadEnvModeFork?: ForkThreadEnvMode | undefined;
  },
): void {
  if (serverPatch.defaultThreadEnvMode === undefined) return;
  delete next.defaultThreadEnvMode;
  delete next.defaultThreadEnvModeFork;
  const resolved = fromWireThreadEnvModeFields(serverPatch);
  if (resolved !== null && resolved !== undefined) {
    Object.assign(next, toWireThreadEnvModeFields(resolved));
  }
}
