// oxlint-disable effecttsgo/node-builtin-import -- synchronous temp pr-watcher fixture.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import { isToolEnabledForFork } from "../../McpToolVisibility.fork.ts";
import { refuseWatchWhenRsiWatchesFork, RSI_PR_WATCH_REFUSAL_FORK } from "./prWatcher.fork.ts";

function makeTempConfigHome(watcher: "absent" | "rsi" | "t3"): {
  readonly env: NodeJS.ProcessEnv;
  readonly cleanup: () => void;
} {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rsicode-pr-watcher-handler-"));
  if (watcher !== "absent") {
    const path = NodePath.join(dir, "rsi", "pr-watcher");
    NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
    NodeFS.writeFileSync(path, `${watcher}\n`);
  }
  return {
    env: { XDG_CONFIG_HOME: dir },
    cleanup: () => NodeFS.rmSync(dir, { recursive: true, force: true }),
  };
}

describe("PR watch refusal when rsi watches PRs (fork)", () => {
  it.effect("refuses watch_pull_request when pr-watcher is absent or rsi", () =>
    Effect.gen(function* () {
      for (const mode of ["absent", "rsi"] as const) {
        const { env, cleanup } = makeTempConfigHome(mode);
        try {
          assert.isFalse(isToolEnabledForFork("watch_pull_request", env));
          assert.isTrue(isToolEnabledForFork("unwatch_pull_request", env));
          const exit = yield* Effect.exit(refuseWatchWhenRsiWatchesFork(env));
          assert.isTrue(Exit.isFailure(exit));
          if (Exit.isFailure(exit)) {
            assert.include(String(exit.cause), RSI_PR_WATCH_REFUSAL_FORK);
          }
        } finally {
          cleanup();
        }
      }
    }),
  );

  it.effect("allows watch_pull_request when pr-watcher is t3", () =>
    Effect.gen(function* () {
      const { env, cleanup } = makeTempConfigHome("t3");
      try {
        assert.isTrue(isToolEnabledForFork("watch_pull_request", env));
        assert.isTrue(isToolEnabledForFork("unwatch_pull_request", env));
        yield* refuseWatchWhenRsiWatchesFork(env);
      } finally {
        cleanup();
      }
    }),
  );
});
