import type { OrchestrationV2ThreadLaunchWorkspaceStrategy } from "@t3tools/contracts/orchestrationV2";
import type { Project } from "@t3tools/contracts/project";
import { T3_PROJECT_FILE_NAME } from "@t3tools/contracts/t3ProjectFile";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { parseT3ProjectFile } from "@t3tools/shared/t3ProjectFile";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import * as ServerSettings from "../../../serverSettings.ts";

type Strategy = OrchestrationV2ThreadLaunchWorkspaceStrategy;

/**
 * Fork: an outside launch that names no workspace starts in Worktrunk when the repo has
 * `.config/wt.toml`, as the composer does. A project setting or a t3.json mode still wins.
 */
export const withWorktrunkLaunchFork = Effect.fn("mcp.withWorktrunkLaunchFork")(function* <E, R>(
  named: Strategy | undefined,
  requested: Strategy | undefined,
  project: Project,
  worktree: Effect.Effect<Strategy | undefined, E, R>,
) {
  if (named !== undefined) return requested;
  const fileSystem = yield* FileSystem.FileSystem;
  const root = project.workspaceRoot;
  const settings = yield* ServerSettings.ServerSettingsService.pipe(
    Effect.flatMap((service) => service.getSettings),
    Effect.orElseSucceed(() => null),
  );
  if (
    settings === null ||
    resolveProjectSettings(settings, project.id, project).sources.defaultThreadEnvMode === "project"
  )
    return requested;
  const projectFile = yield* fileSystem
    .readFileString(`${root}/${T3_PROJECT_FILE_NAME}`)
    .pipe(Effect.orElseSucceed(() => null));
  if (projectFile !== null && parseT3ProjectFile(projectFile)?.defaultThreadEnvMode !== undefined)
    return requested;
  if (
    !(yield* fileSystem.exists(`${root}/.config/wt.toml`).pipe(Effect.orElseSucceed(() => false)))
  )
    return requested;
  const base = requested?.type === "worktree" ? requested : yield* worktree;
  return base?.type === "worktree" ? { ...base, worktrunk: true } : base;
});
