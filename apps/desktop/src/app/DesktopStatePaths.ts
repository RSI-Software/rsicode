import * as Option from "effect/Option";
import { FORK_HOME_DIR_NAME } from "@t3tools/shared/legacyDataCopy.fork"; // fork-hook: distribution/fork-home

export type JoinPath = (first: string, ...segments: string[]) => string;

function normalizeConfiguredBaseDir(t3Home: Option.Option<string>): Option.Option<string> {
  if (Option.isNone(t3Home)) {
    return Option.none();
  }
  const trimmed = t3Home.value.trim();
  return trimmed.length > 0 ? Option.some(trimmed) : Option.none();
}

export function resolveDesktopBaseDir(input: {
  readonly homeDirectory: string;
  readonly joinPath: JoinPath;
  readonly t3Home: Option.Option<string>;
  readonly forkHome?: boolean; // fork-hook: distribution/fork-home
}): string {
  const configured = normalizeConfiguredBaseDir(input.t3Home);
  const useForkDefault = input.forkHome && Option.isNone(configured); // fork-hook: distribution/fork-home
  const forkDefault = () => input.joinPath(input.homeDirectory, FORK_HOME_DIR_NAME); // fork-hook: distribution/fork-home
  if (useForkDefault) return forkDefault(); // fork-hook: distribution/fork-home
  if (Option.isNone(configured)) return input.joinPath(input.homeDirectory, ".t3");
  const baseDir = configured.value;
  // Same rule as the server's resolveBaseDir, or the two would keep their state in different folders.
  if (baseDir === "~") return input.homeDirectory;
  if (baseDir.startsWith("~/") || baseDir.startsWith("~\\")) {
    return input.joinPath(input.homeDirectory, baseDir.slice(2));
  }
  return baseDir;
}

export function resolveDesktopStateDir(input: {
  readonly baseDir: string;
  readonly isDevelopment: boolean;
  readonly joinPath: JoinPath;
  readonly t3Home: Option.Option<string>;
}): string {
  const useDevSubdir =
    input.isDevelopment && Option.isNone(normalizeConfiguredBaseDir(input.t3Home));
  return input.joinPath(input.baseDir, useDevSubdir ? "dev" : "userdata");
}
