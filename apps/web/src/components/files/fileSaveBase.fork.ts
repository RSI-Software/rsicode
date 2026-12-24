import { projectFileRevision } from "@t3tools/contracts/projectFileRevision.fork";

// Stale-write guard: the disk revision each unsaved draft started from, sent on save
// so the server refuses to replace a newer disk version. No revision skips the check
// (disk contents never shown, or the user chose to overwrite). A saved or reloaded draft
// holds SETTLED until the next edit, so a stale editor cannot resend it unchecked.
const SETTLED = Symbol("settled");
// Weak keys: a closed file's atom and its settled entry can be collected.
const draftBases = new WeakMap<object, string | undefined | typeof SETTLED>();

export function captureFileSaveBase(file: object, diskContents: () => string | undefined): void {
  if (draftBases.has(file) && draftBases.get(file) !== SETTLED) return;
  const contents = diskContents();
  draftBases.set(file, contents === undefined ? undefined : projectFileRevision(contents));
}

export function fileSaveBase(file: object): string | undefined | typeof SETTLED {
  return draftBases.get(file);
}

export function isSettledFileSave(base: ReturnType<typeof fileSaveBase>): base is typeof SETTLED {
  return base === SETTLED;
}

export function settleFileSave(file: object): void {
  draftBases.set(file, SETTLED);
}

/** Rebases a tracked draft, after a save or an explicit overwrite. */
export function rebaseFileSave(file: object, diskContents: string | undefined): void {
  // A save landing after Reload must not revive the dropped draft.
  if (!draftBases.has(file) || draftBases.get(file) === SETTLED) return;
  draftBases.set(file, diskContents === undefined ? undefined : projectFileRevision(diskContents));
}
