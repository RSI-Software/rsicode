// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/process-env-in-effect -- toggles ~/.config/rsi/pr-watcher live across materialize calls.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { PULL_REQUEST_LINKING_INSTRUCTIONS } from "@t3tools/provider-core/server/runtimeInstructions";
import { forkPullRequestWatch } from "@t3tools/provider-core/server/RuntimeInstructions.fork";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { PI_T3_MCP_EXTENSION_SOURCE } from "./mcpExtensionSource.ts";
import { materializePiT3McpExtension } from "./mcpInjection.ts";
import { forkPiT3McpExtensionSource } from "./mcpInjection.fork.ts";

describe("materializePiT3McpExtension (fork PR watcher)", () => {
  it.live(
    "materializes rsi pr watch instructions by default and switches live when pr-watcher is t3",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const cacheDir = yield* fs.makeTempDirectoryScoped({ prefix: "rsicode-pi-watcher-" });
          const configHome = yield* Effect.acquireRelease(
            Effect.sync(() => {
              const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rsicode-pi-config-"));
              const previous = process.env.XDG_CONFIG_HOME;
              process.env.XDG_CONFIG_HOME = dir;
              return { dir, previous };
            }),
            ({ dir, previous }) =>
              Effect.sync(() => {
                if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
                else process.env.XDG_CONFIG_HOME = previous;
                NodeFS.rmSync(dir, { recursive: true, force: true });
              }),
          );

          const dest = yield* materializePiT3McpExtension(cacheDir);
          const rsiText = yield* fs.readFileString(dest);
          const expectedRsi = forkPullRequestWatch(PULL_REQUEST_LINKING_INSTRUCTIONS, {
            XDG_CONFIG_HOME: configHome.dir,
          });
          assert.equal(rsiText, forkPiT3McpExtensionSource(PI_T3_MCP_EXTENSION_SOURCE));
          assert.include(rsiText, JSON.stringify(expectedRsi));
          assert.notInclude(rsiText, JSON.stringify(PULL_REQUEST_LINKING_INSTRUCTIONS));

          const watcherFile = NodePath.join(configHome.dir, "rsi", "pr-watcher");
          NodeFS.mkdirSync(NodePath.dirname(watcherFile), { recursive: true });
          NodeFS.writeFileSync(watcherFile, "t3\n");

          yield* materializePiT3McpExtension(cacheDir);
          const t3Text = yield* fs.readFileString(dest);
          assert.equal(t3Text, PI_T3_MCP_EXTENSION_SOURCE);
          assert.include(t3Text, JSON.stringify(PULL_REQUEST_LINKING_INSTRUCTIONS));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
