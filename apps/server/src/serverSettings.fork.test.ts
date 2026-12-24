import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ServerConfig from "./config.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import * as ServerSettingsModule from "./serverSettings.ts";
import * as ManagedPolicy from "./policy/ManagedPolicy.ts";
const makeServerSettingsLayer = () =>
  ServerSettingsModule.layer.pipe(
    Layer.provide(ServerSecretStore.layer),
    Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
    Layer.provideMerge(
      Layer.fresh(
        ServerConfig.layerTest(process.cwd(), {
          prefix: "t3code-server-settings-test-",
        }),
      ),
    ),
  );
it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, ManagedPolicy.layerTest()))(
  "server settings",
  (it) => {
    it.effect("loads legacy settings and keeps unknown project override keys", () =>
      Effect.gen(function* () {
        const serverConfig = yield* ServerConfig.ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        yield* fileSystem.writeFileString(
          serverConfig.settingsPath,
          `{
          // Legacy settings still accept comments and trailing commas.
          "terminalSessionMode": "zmux",
          "followExternalWorkspaceSymlinks": true,
          "keepAwakeWhileAgentsWork": false,
          "responseStreamingMode": "token",
          "defaultThreadEnvMode": "worktrunk",
          "projectSettingsOverrides": {
            "project-a": { "responseStreamingMode": "token", "addedByNewerServer": 3 },
          },
        }`,
        );
        const settings = yield* serverSettings.getSettings;
        assert.strictEqual(settings.responseStreamingMode, "paragraph");
        assert.strictEqual(settings.keepAwakeWhileAgentsWork, false);
        assert.ok(!("followExternalWorkspaceSymlinks" in settings));
        assert.strictEqual(settings.defaultThreadEnvMode, "worktree");
        assert.strictEqual(settings.defaultThreadEnvModeFork, "worktrunk");
        const projectId = ProjectId.make("project-a");
        yield* serverSettings.updateSettings({
          projectSettingsOverrides: {
            [projectId]: {
              ...settings.projectSettingsOverrides[projectId],
              defaultAutoPull: false,
            },
          },
        });
        const persisted = JSON.parse(yield* fileSystem.readFileString(serverConfig.settingsPath));
        assert.deepEqual(persisted.projectSettingsOverrides, {
          [projectId]: {
            responseStreamingMode: "paragraph",
            defaultAutoPull: false,
            addedByNewerServer: 3,
          },
        });
      }).pipe(Effect.provide(makeServerSettingsLayer())),
    );
    it.effect("folds a legacy worktrunk project row as the wire env-mode pair", () =>
      Effect.gen(function* () {
        const serverConfig = yield* ServerConfig.ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;
        const sql = yield* SqlClient.SqlClient;
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        const worktrunkProject = ProjectId.make("project-worktrunk");
        yield* sql`
        INSERT INTO projection_projects (
          project_id, title, workspace_root, default_model_selection_json,
          default_thread_env_mode, auto_pull, scripts_json, created_at, updated_at
        )
        VALUES (
          ${worktrunkProject}, ${"Project"}, ${`/tmp/${worktrunkProject}`}, ${null},
          ${"worktrunk"}, ${0}, ${"[]"},
          ${"2026-08-25T00:00:00.000Z"}, ${"2026-08-25T00:00:00.000Z"}
        )
      `;
        yield* fileSystem.writeFileString(serverConfig.settingsPath, "{}");

        const settings = yield* serverSettings.getSettings;
        assert.deepEqual<ServerSettings["projectSettingsOverrides"]>(
          settings.projectSettingsOverrides,
          {
            [worktrunkProject]: {
              defaultThreadEnvMode: "worktree",
              defaultThreadEnvModeFork: "worktrunk",
            },
          },
        );
      }).pipe(Effect.provide(makeServerSettingsLayer())),
    );
  },
);
