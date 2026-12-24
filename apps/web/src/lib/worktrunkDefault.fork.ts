import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ForkThreadEnvMode } from "@t3tools/contracts/environment.fork";
import type { ServerSettings } from "@t3tools/contracts/settings";
import type { T3ProjectFile } from "@t3tools/contracts/t3ProjectFile";
import type { ThreadEnvMode } from "@t3tools/contracts/environment";
import type { ResolvedProjectSettings } from "@t3tools/shared/projectSettings";

import * as Upstream from "./t3ProjectFileDefaults";
import { peekWorktrunkConfig, readWorktrunkConfig } from "./worktrunkConfig.fork";

/**
 * Fork: a repository with `.config/wt.toml` whose t3.json names no mode defaults new threads
 * to "worktrunk", over the global default; only a project setting or a t3.json mode beats it.
 * Upstream resolvers see the "worktree" it behaves like; {@link storedModeFork} recovers the
 * exact mode.
 */
const worktrunkDefaults = new WeakSet<T3ProjectFile>();

const isWorktrunkDefault = (projectFile: T3ProjectFile | null): boolean =>
  projectFile !== null && worktrunkDefaults.has(projectFile);

export function withWorktrunkDefault(
  projectFile: T3ProjectFile | null,
  worktrunkConfig: boolean,
): T3ProjectFile | null {
  if (!worktrunkConfig || projectFile?.defaultThreadEnvMode !== undefined) return projectFile;
  const file: T3ProjectFile = { ...projectFile, defaultThreadEnvMode: "worktree" };
  worktrunkDefaults.add(file);
  return file;
}

/** Upstream reads the project file only with no global default; a wt.toml can still beat one. */
export function readsProjectFileFork(projectSettings: ResolvedProjectSettings): boolean {
  return projectSettings.sources.defaultThreadEnvMode !== "project";
}

/** The settings a project file's mode resolves against: a wt.toml default sets the global aside. */
export function settingsForProjectFileFork(
  settings: ServerSettings,
  projectFile: T3ProjectFile | null,
): ServerSettings {
  return isWorktrunkDefault(projectFile) ? { ...settings, defaultThreadEnvMode: null } : settings;
}

/** The project file's exact mode; a t3.json mode still yields to a global default. */
export function storedModeFork(
  projectFile: T3ProjectFile | null,
  settings: Pick<ServerSettings, "defaultThreadEnvMode">,
): ForkThreadEnvMode | null {
  if (isWorktrunkDefault(projectFile)) return "worktrunk";
  return (settings.defaultThreadEnvMode ?? null) === null
    ? (projectFile?.defaultThreadEnvMode ?? null)
    : null;
}

/** A new thread's upstream mode, made exact: "worktrunk" where a wt.toml default chose it. */
export function withWorktrunkModeFork(
  envMode: ThreadEnvMode,
  projectFile: T3ProjectFile | null,
  projectSettings: ResolvedProjectSettings,
): ForkThreadEnvMode {
  return envMode === "worktree" &&
    readsProjectFileFork(projectSettings) &&
    isWorktrunkDefault(projectFile)
    ? "worktrunk"
    : envMode;
}

export async function readT3ProjectFile(
  environmentId: EnvironmentId,
  workspaceRoot: string,
  signal?: AbortSignal,
): Promise<T3ProjectFile | null> {
  const [projectFile, worktrunkConfig] = await Promise.all([
    Upstream.readT3ProjectFile(environmentId, workspaceRoot, signal),
    readWorktrunkConfig(environmentId, workspaceRoot, signal),
  ]);
  return withWorktrunkDefault(projectFile, worktrunkConfig);
}

/** `undefined` until both t3.json and `.config/wt.toml` have loaded. */
export function peekT3ProjectFile(
  environmentId: EnvironmentId,
  workspaceRoot: string,
): T3ProjectFile | null | undefined {
  const projectFile = Upstream.peekT3ProjectFile(environmentId, workspaceRoot);
  const worktrunkConfig = peekWorktrunkConfig(environmentId, workspaceRoot);
  if (projectFile === undefined || worktrunkConfig === undefined) return undefined;
  return withWorktrunkDefault(projectFile, worktrunkConfig);
}
