import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "./config.ts";
import * as Keybindings from "./keybindings.ts";
import { DEFAULT_KEYBINDINGS } from "@t3tools/shared/keybindings";

// Fork-owned coverage for the window bindings. Upstream removed the default-assignment snapshot
// this assertion used to ride on; a fork sibling keeps upstream churn in the shared test file
// from ever taking the fork default with it.
describe("fork keybinding defaults", () => {
  const defaultsByCommand = new Map(
    DEFAULT_KEYBINDINGS.map((binding) => [binding.command, binding.key] as const),
  );

  it("ships the window bindings", () => {
    assert.equal(defaultsByCommand.get("window.new"), "mod+shift+w");
    assert.equal(defaultsByCommand.get("window.openProject"), "mod+alt+o");
  });

  it("gives New Window a chord no other default uses", () => {
    const owners = DEFAULT_KEYBINDINGS.filter((binding) => binding.key === "mod+shift+w").map(
      (binding) => binding.command,
    );
    assert.deepEqual(owners, ["window.new"]);
  });
});

it.layer(NodeServices.layer)("fork keybinding config migration", (it) => {
  it.effect("drops a removed command's binding and keeps the active one after its comment", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      yield* fs.writeFileString(
        keybindingsConfigPath,
        `[
  // { "key": "mod+alt+f", "command": "projectFilter.choose" }
  { "key": "mod+alt+9", "command": "terminal.toggle" },
  { "key": "mod+alt+f", "command": "projectFilter.choose", "when": "!terminalFocus" },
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

  it.effect("loads a saved binding for a renamed command without an invalid-entry issue", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      yield* fs.writeFileString(
        keybindingsConfigPath,
        `[{ "key": "mod+alt+p", "command": "project.openWindow", "when": "!terminalFocus" }]`,
      );

      const configState = yield* Effect.gen(function* () {
        const keybindings = yield* Keybindings.Keybindings;
        return yield* keybindings.loadConfigState;
      });

      assert.deepEqual(configState.issues, []);
      assert.isTrue(
        configState.keybindings.some(
          (entry) => entry.command === "window.openProject" && entry.shortcut.key === "p",
        ),
      );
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
