import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type { Project } from "@t3tools/contracts/project";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerSettings from "../../../serverSettings.ts";
import { withWorktrunkLaunchFork } from "./worktrunkLaunch.fork.ts";

const projectId = ProjectId.make("project-wt");
const worktree = Effect.succeed({ type: "worktree" as const, baseRef: "main" });

it.effect("an outside launch in a wt.toml repo starts in Worktrunk unless a mode is named", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const cases = [
      { name: "wt.toml", t3Json: null, projectMode: false, expected: true },
      {
        name: "t3.json mode",
        t3Json: { defaultThreadEnvMode: "local" },
        projectMode: false,
        expected: false,
      },
      { name: "project setting", t3Json: null, projectMode: true, expected: false },
      { name: "named workspace", t3Json: null, projectMode: false, expected: false },
    ] as const;
    for (const { name, t3Json, projectMode, expected } of cases) {
      const named = name === "named workspace" ? { type: "root" as const } : undefined;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-wt-launch-" });
      yield* fileSystem.makeDirectory(`${root}/.config`);
      yield* fileSystem.writeFileString(`${root}/.config/wt.toml`, "");
      if (t3Json !== null)
        yield* fileSystem.writeFileString(`${root}/t3.json`, JSON.stringify(t3Json));
      const project = { id: projectId, workspaceRoot: root } as unknown as Project;
      const strategy = yield* withWorktrunkLaunchFork(named, named, project, worktree).pipe(
        Effect.provide(
          ServerSettings.ServerSettingsService.layerTest(
            projectMode
              ? { projectSettingsOverrides: { [projectId]: { defaultThreadEnvMode: "local" } } }
              : {},
          ),
        ),
      );
      expect(strategy !== undefined && "worktrunk" in strategy, name).toBe(expected);
    }
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer))),
);
