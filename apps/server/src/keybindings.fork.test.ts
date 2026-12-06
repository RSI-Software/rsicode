import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "./config.ts";
import * as Keybindings from "./keybindings.ts";

it.layer(NodeServices.layer)("fork keybinding config migration", (it) => {
  it.effect("drops removed commands' bindings and keeps the active one after a comment", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      yield* fs.writeFileString(
        keybindingsConfigPath,
        `[
  // { "key": "mod+alt+f", "command": "projectFilter.choose" }
  { "key": "mod+alt+9", "command": "terminal.toggle" },
  { "key": "mod+alt+f", "command": "projectFilter.choose", "when": "!terminalFocus" },
  { "key": "mod+alt+p", "command": "project.openWindow" },
  { "key": "mod+alt+o", "command": "window.openProject", "when": "!terminalFocus" },
  { "key": "mod+shift+w", "command": "window.new" },
]`,
      );

      const configState = yield* Effect.gen(function* () {
        const keybindings = yield* Keybindings.Keybindings;
        return yield* keybindings.loadConfigState;
      });

      assert.deepEqual(configState.issues, []);
      assert.isTrue(
        configState.keybindings.some(
          (entry) => entry.command === "terminal.toggle" && entry.shortcut.key === "9",
        ),
      );
      assert.isFalse(configState.keybindings.some((entry) => entry.command.startsWith("window.")));
    }).pipe(
      Effect.provide(
        Keybindings.layer.pipe(
          Layer.provideMerge(
            Layer.fresh(
              ServerConfig.layerTest(process.cwd(), { prefix: "t3code-keybindings-fork-test-" }),
            ),
          ),
        ),
      ),
    ),
  );
});
