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
  const defaultHome = input.forkHome ? FORK_HOME_DIR_NAME : ".t3"; // fork-hook: distribution/fork-home
  const fallback = () => input.joinPath(input.homeDirectory, defaultHome); // fork-hook: distribution/fork-home
  return Option.getOrElse(normalizeConfiguredBaseDir(input.t3Home), fallback); // fork-hook: distribution/fork-home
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
