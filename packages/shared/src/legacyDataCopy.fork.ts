// oxlint-disable effecttsgo/node-builtin-import -- desktop runs this before Electron is ready, where nothing may yield; the server shares it.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { isForkServiceVersion } from "./forkVersion.ts";

export const FORK_HOME_DIR_NAME = ".rsicode";

/** Present while a copy into `<home>/userdata` is unfinished; the server removes it last. */
export const LEGACY_COPY_PENDING_FILE = ".rsicode-legacy-copy-pending";

// Chromium rebuilds these; the stock profile's are ~3 GB.
const CHROMIUM_CACHE_NAMES = new Set([
  "Cache",
  "Code Cache",
  "GPUCache",
  "DawnCache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
  "GrShaderCache",
  "ShaderCache",
  "GPUPersistentCache",
  "CacheStorage",
  "ScriptCache",
  "Crashpad",
  "DevToolsActivePort",
]);

const isChromiumRuntimeEntry = (name: string) =>
  name.startsWith("Singleton") || CHROMIUM_CACHE_NAMES.has(name);

/** Skips Chromium caches and live locks anywhere in an Electron profile. */
const skipsProfileEntry = (relativePath: string): boolean =>
  relativePath.split(NodePath.sep).some(isChromiumRuntimeEntry);

const ENVIRONMENT_ID_FILE = "environment-id";

// Runtime, lock, log, and cache state the server writes into userdata; `statev2.sqlite` is snapshotted.
const SERVER_RUNTIME_ENTRIES = new Set([
  ENVIRONMENT_ID_FILE,
  "logs",
  "provider-processes",
  "antigravity-tmp",
  "opencode-servers",
  "pending-worktree-setup",
  "server-runtime.json",
  "shell-environment-cache.json",
  "storage-cleanup-leftovers.json",
  "compacted-at",
  "compacted-at-v2",
  "wsl-server-tree",
  "cli-command-first-launch",
  "cli-command-path-entry",
  "cli-command-path-entry-pending",
  LEGACY_COPY_PENDING_FILE,
]);

/** Skips runtime state, every SQLite file, and Chromium caches inside server browser profiles. */
const skipsUserdataEntry = (relativePath: string): boolean => {
  const [name = "", ...rest] = relativePath.split(NodePath.sep);
  if (SERVER_RUNTIME_ENTRIES.has(name)) return true;
  if (/\.sqlite(?:-wal|-shm|-journal)?$/.test(name)) return true;
  if (/^usage-(?:scan|summary)-cache-.*\.json$/.test(name)) return true;
  if (name === "server-browser" && rest[0] === "launchers") return true;
  return skipsProfileEntry(relativePath);
};

/** Old tokens verify only against T3 Code's keys, so its secrets replace any minted meanwhile. */
const LEGACY_WINS_DIRECTORIES = new Set(["secrets"]);
/** Desktop main reads these before its window; the backend copies everything else. */
const DESKTOP_EARLY_DIRECTORIES = new Set(["clerk"]);
/** Server-owned entries outside userdata. */
const HOME_ROOT_ENTRIES = ["project-icons", "usage-host-id", "workflows"];

export interface CopySummary {
  readonly entries: ReadonlyArray<string>;
  readonly files: number;
  readonly bytes: number;
}

interface Tally {
  entries: Array<string>;
  files: number;
  bytes: number;
}

export const isProcessAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
};

const exists = (path: string): boolean => {
  try {
    NodeFS.lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

export const readText = (path: string): string => {
  try {
    return NodeFS.readFileSync(path, "utf8").trim();
  } catch {
    return "";
  }
};

const modifiedAt = (path: string): number => {
  try {
    return NodeFS.statSync(path).mtimeMs;
  } catch {
    return -1;
  }
};

/**
 * True when the newest T3 Code build recorded in this home is an old fork release. A desktop
 * marker newer than every installed server runtime decides, so a stale fork runtime never wins.
 */
export const isLegacyForkInstall = (legacyHome: string): boolean => {
  const versionsDir = NodePath.join(legacyHome, "runtime", "versions");
  let versions: Array<string> = [];
  try {
    versions = NodeFS.readdirSync(versionsDir).map((name) => NodePath.join(versionsDir, name));
  } catch {}
  const marker = NodePath.join(legacyHome, "userdata", "desktop-last-started-version");
  const newest = versions
    .map((dir) => ({ version: NodePath.basename(dir), at: modifiedAt(dir) }))
    .concat({ version: readText(marker), at: modifiedAt(marker) })
    .filter((entry) => entry.at >= 0)
    .reduce<{ version: string; at: number } | undefined>(
      (best, entry) => (best === undefined || entry.at > best.at ? entry : best),
      undefined,
    );
  return newest !== undefined && isForkServiceVersion(newest.version);
};

/**
 * RSI Code keeps an old fork install's id so clients and peer links stay paired; stock T3 Code
 * keeps its own. A live legacy server holds the id in memory, so it moves only once that stops.
 * The legacy file is set aside, so the old install mints a new id if it starts again.
 */
function adoptEnvironmentId(legacyHome: string, home: string, tally: Tally): void {
  const runtime = readText(NodePath.join(legacyHome, "userdata", "server-runtime.json"));
  let pid: unknown;
  try {
    pid = runtime === "" ? undefined : JSON.parse(runtime).pid;
  } catch {}
  if (typeof pid === "number" && pid > 0 && isProcessAlive(pid)) return;
  if (!isLegacyForkInstall(legacyHome) || !exists(NodePath.join(home, "userdata"))) return;
  const legacyId = NodePath.join(legacyHome, "userdata", ENVIRONMENT_ID_FILE);
  const id = NodePath.join(home, "userdata", ENVIRONMENT_ID_FILE);
  copyEntryOnce(legacyId, id, () => false, tally);
  if (
    exists(legacyId) &&
    exists(id) &&
    NodeFS.readFileSync(legacyId).equals(NodeFS.readFileSync(id))
  )
    NodeFS.renameSync(legacyId, `${legacyId}.adopted-by-rsicode`);
}

const isDirectory = (path: string): boolean =>
  NodeFS.lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

/** Removes temp copies, named `.<entry>.copy-<pid>`, that a killed copy left in `directory`. */
function removeStaleCopies(directory: string, entries: ReadonlySet<string>): void {
  for (const name of NodeFS.readdirSync(directory)) {
    const match = /^\.(.+)\.copy-(\d+)$/.exec(name);
    if (match === null || !entries.has(match[1] ?? "")) continue;
    if (!isProcessAlive(Number(match[2])))
      NodeFS.rmSync(NodePath.join(directory, name), { recursive: true, force: true });
  }
}

/**
 * Copies `from` to `to` through a temp sibling; `skip` sees paths relative to `from`. A directory
 * another process made first is merged entry by entry; an existing file is kept unless `replace`.
 */
function copyEntryOnce(
  from: string,
  to: string,
  skip: (relativePath: string) => boolean,
  tally: Tally,
  replace = false,
  swept = false,
): void {
  if (!exists(from)) return;
  if (exists(to)) {
    if (isDirectory(from) && isDirectory(to)) {
      // Like the whole-folder copy, a merge takes only plain files and folders.
      const names = NodeFS.readdirSync(from, { withFileTypes: true })
        .filter((entry) => (entry.isFile() || entry.isDirectory()) && !skip(entry.name))
        .map((entry) => entry.name);
      removeStaleCopies(to, new Set(names));
      const merged: Tally = { entries: [], files: 0, bytes: 0 };
      for (const name of names) {
        const childSkip = (relativePath: string) => skip(NodePath.join(name, relativePath));
        copyEntryOnce(
          NodePath.join(from, name),
          NodePath.join(to, name),
          childSkip,
          merged,
          replace,
          true,
        );
      }
      if (merged.entries.length === 0) return;
      tally.entries.push(NodePath.basename(to));
      tally.files += merged.files;
      tally.bytes += merged.bytes;
      return;
    }
    if (!replace || isDirectory(from) || !NodeFS.lstatSync(to).isFile()) return;
  }
  // Stock follows a linked file, such as a dotfiles `settings.json`; copy its target as a file.
  const linked = NodeFS.lstatSync(from).isSymbolicLink();
  if (linked && NodeFS.statSync(from, { throwIfNoEntry: false })?.isFile() !== true) return;
  const directory = NodePath.dirname(to);
  if (!swept) removeStaleCopies(directory, new Set([NodePath.basename(to)]));
  const tempPrefix = `.${NodePath.basename(to)}.copy-`;
  const temp = NodePath.join(directory, `${tempPrefix}${process.pid}`);
  NodeFS.rmSync(temp, { recursive: true, force: true });
  let files = 0;
  let bytes = 0;
  try {
    NodeFS.cpSync(from, temp, {
      recursive: true,
      preserveTimestamps: true,
      dereference: linked,
      filter: (source) => {
        const relativePath = NodePath.relative(from, source);
        if (relativePath !== "" && skip(relativePath)) return false;
        const stat = linked ? NodeFS.statSync(source) : NodeFS.lstatSync(source);
        if (stat.isFile()) {
          files += 1;
          bytes += stat.size;
          return true;
        }
        return stat.isDirectory();
      },
    });
    // Another first start may have published it meanwhile; merge into theirs.
    if (exists(to) && (!replace || isDirectory(to))) {
      NodeFS.rmSync(temp, { recursive: true, force: true });
      return copyEntryOnce(from, to, skip, tally, replace);
    }
    NodeFS.renameSync(temp, to);
  } finally {
    NodeFS.rmSync(temp, { recursive: true, force: true });
  }
  tally.entries.push(NodePath.basename(to));
  tally.files += files;
  tally.bytes += bytes;
}

const tallied = (run: (tally: Tally) => void): CopySummary => {
  const tally: Tally = { entries: [], files: 0, bytes: 0 };
  run(tally);
  return tally;
};

/** Copies an Electron profile when `to` does not exist yet; undefined when there was nothing to do. */
export function copyProfileOnce(input: {
  readonly from: string;
  readonly to: string;
}): CopySummary | undefined {
  if (exists(input.to) || !exists(input.from)) return undefined;
  NodeFS.mkdirSync(NodePath.dirname(input.to), { recursive: true });
  return tallied((tally) => copyEntryOnce(input.from, input.to, skipsProfileEntry, tally));
}

/**
 * Starts or resumes the copy of `<legacyHome>/userdata` into an absent `<home>/userdata`.
 * `desktop` copies only what desktop main reads early and leaves the copy pending;
 * `all` copies the rest, but the caller finishes it with {@link finishLegacyHomeCopy}.
 * Undefined when no copy is pending.
 */
export function copyLegacyHomeFiles(input: {
  readonly legacyHome: string;
  readonly home: string;
  readonly scope: "desktop" | "all";
}): CopySummary | undefined {
  const legacyState = NodePath.join(input.legacyHome, "userdata");
  const state = NodePath.join(input.home, "userdata");
  if (!exists(state)) {
    if (!exists(legacyState)) return undefined;
    NodeFS.mkdirSync(input.home, { recursive: true });
    const temp = `${state}.start-${process.pid}`;
    NodeFS.rmSync(temp, { recursive: true, force: true });
    NodeFS.mkdirSync(temp, { mode: 0o700 });
    NodeFS.writeFileSync(NodePath.join(temp, LEGACY_COPY_PENDING_FILE), input.legacyHome);
    try {
      NodeFS.renameSync(temp, state);
    } catch {
      NodeFS.rmSync(temp, { recursive: true, force: true });
    }
  }
  if (!exists(NodePath.join(state, LEGACY_COPY_PENDING_FILE))) return undefined;
  return tallied((tally) => {
    for (const entry of NodeFS.readdirSync(legacyState, { withFileTypes: true })) {
      if (skipsUserdataEntry(entry.name)) continue;
      if (
        input.scope === "desktop" &&
        !entry.isFile() &&
        !entry.isSymbolicLink() &&
        !DESKTOP_EARLY_DIRECTORIES.has(entry.name)
      )
        continue;
      copyEntryOnce(
        NodePath.join(legacyState, entry.name),
        NodePath.join(state, entry.name),
        (relativePath) => skipsUserdataEntry(NodePath.join(entry.name, relativePath)),
        tally,
        LEGACY_WINS_DIRECTORIES.has(entry.name),
      );
    }
    if (input.scope === "desktop") return;
    for (const name of HOME_ROOT_ENTRIES) {
      copyEntryOnce(
        NodePath.join(input.legacyHome, name),
        NodePath.join(input.home, name),
        skipsProfileEntry,
        tally,
      );
    }
    adoptEnvironmentId(input.legacyHome, input.home, tally);
  });
}

export function finishLegacyHomeCopy(home: string): void {
  NodeFS.rmSync(NodePath.join(home, "userdata", LEGACY_COPY_PENDING_FILE), { force: true });
}
