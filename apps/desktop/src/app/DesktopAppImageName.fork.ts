// oxlint-disable effecttsgo/node-builtin-import -- runs before anything reads APPIMAGE, outside the runtime.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  FORK_APP_ID,
  FORK_MACHINE_NAME,
  forkAppDisplayName,
  forkIdentityApplies,
} from "@t3tools/shared/forkIdentity";

import { isForkNightlyDesktopVersion } from "../updates/updateChannels.fork.ts";

// electron-updater installs over the running file, so builds updated from T3 Code keep its name.
const LEGACY_APPIMAGE_NAME = /^T3-Code(?:-Nightly)?-([^.]+)\.AppImage$/u;

export function forkAppImagePath(appImagePath: string, version: string): string | null {
  const arch = LEGACY_APPIMAGE_NAME.exec(NodePath.basename(appImagePath))?.[1];
  if (arch === undefined || !forkIdentityApplies(version)) return null;
  const channel = isForkNightlyDesktopVersion(version) ? "-nightly" : "";
  return NodePath.join(
    NodePath.dirname(appImagePath),
    `${FORK_MACHINE_NAME}${channel}-${arch}.AppImage`,
  );
}

// The program a launcher runs: its first Exec word, past an `env` prefix and its options.
function execTarget(entry: string): string | undefined {
  const exec = /^Exec=(.*)$/mu.exec(entry)?.[1] ?? "";
  const words = Array.from(
    exec.matchAll(/"([^"]*)"|(\S+)/gu),
    ([, quoted, word]) => quoted ?? word,
  );
  let index = words[0] === "env" ? 1 : 0;
  while (index > 0 && /^-|=/u.test(words[index] ?? "")) index += words[index] === "-u" ? 2 : 1;
  return words[index];
}

// Launchers that run the old file follow it as RSI Code. The old app's hidden entries and link
// handler scripts for it go: RSI Code registers its own. Returns the removed entry names.
function followRename(applicationsDir: string, from: string, to: string, nightly: boolean) {
  const removed: string[] = [];
  for (const name of NodeFS.readdirSync(applicationsDir)) {
    if (!name.endsWith(".desktop")) continue;
    const entryPath = NodePath.join(applicationsDir, name);
    try {
      const entry = NodeFS.readFileSync(entryPath, "utf8");
      const target = execTarget(entry);
      if (target === undefined) continue;
      if (
        target.endsWith("/open-url") &&
        NodeFS.readFileSync(target, "utf8").split("\n").includes(`app='${from}'`)
      ) {
        NodeFS.rmSync(entryPath);
        NodeFS.rmSync(target);
        removed.push(name);
      } else if (target === from && /^NoDisplay=true$/mu.test(entry)) {
        NodeFS.rmSync(entryPath);
        removed.push(name);
      } else if (target === from) {
        const identity = entry
          .replace(/^Name=.*$/mu, `Name=${forkAppDisplayName(nightly ? "Nightly" : "Stable")}`)
          .replace(/^StartupWMClass=.*$/mu, `StartupWMClass=${FORK_APP_ID}`)
          .replace(/^(?:Try)?Exec=.*$/gmu, (line) => line.replaceAll(from, to));
        NodeFS.writeFileSync(entryPath, identity);
      }
    } catch {}
  }
  return removed;
}

// `t3code:` links this AppImage handled would open nothing once its entry is gone.
function retargetT3codeDefault(mimeappsPath: string, removed: ReadonlyArray<string>): void {
  const list = NodeFS.readFileSync(mimeappsPath, "utf8");
  let section = "";
  const next = list
    .split("\n")
    .map((line) => {
      if (line.startsWith("[")) section = line.trim();
      if (section !== "[Default Applications]" || !line.startsWith("x-scheme-handler/t3code="))
        return line;
      const [key, apps = ""] = line.split("=");
      const retargeted = apps
        .split(";")
        .map((app) => (removed.includes(app) ? `${FORK_APP_ID}.desktop` : app));
      return `${key}=${retargeted.join(";")}`;
    })
    .join("\n");
  if (next !== list) NodeFS.writeFileSync(mimeappsPath, next);
}

/** Renames an AppImage still carrying T3 Code's file name, once, before anything reads APPIMAGE. */
export function adoptForkAppImageName(version: string, env: NodeJS.ProcessEnv = process.env): void {
  const from = env.APPIMAGE?.trim();
  const forkPath = from === undefined ? null : forkAppImagePath(from, version);
  if (from === undefined || forkPath === null) return;
  // Another file may hold the name, even a newer download: take the first free `-<n>` name.
  // A hard link never replaces a file, unlike rename.
  let to = forkPath;
  for (let n = 2; ; n += 1) {
    try {
      NodeFS.linkSync(from, to);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || n > 99) return;
      to = forkPath.replace(/\.AppImage$/u, `-${n}.AppImage`);
    }
  }
  try {
    NodeFS.unlinkSync(from);
  } catch {
    try {
      NodeFS.unlinkSync(to);
    } catch {}
    return;
  }
  // Launchers we cannot find, and APPIMAGE in this process's environ, still name the old file.
  // Relative, as upstream's versioned-name link; symlink never overwrites a file.
  try {
    NodeFS.symlinkSync(NodePath.basename(to), from);
  } catch {}
  // electron-updater replaces the file APPIMAGE names, so later updates land on the new name.
  env.APPIMAGE = to;
  const xdgHome = (name: "XDG_DATA_HOME" | "XDG_CONFIG_HOME", ...fallback: string[]) =>
    env[name]?.trim() || NodePath.join(NodeOS.homedir(), ...fallback);
  try {
    const removed = followRename(
      NodePath.join(xdgHome("XDG_DATA_HOME", ".local", "share"), "applications"),
      from,
      to,
      isForkNightlyDesktopVersion(version),
    );
    retargetT3codeDefault(
      NodePath.join(xdgHome("XDG_CONFIG_HOME", ".config"), "mimeapps.list"),
      removed,
    );
  } catch {}
}
