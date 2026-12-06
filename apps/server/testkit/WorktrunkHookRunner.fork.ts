import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as WorktrunkHookRunner from "../src/worktrunk/WorktrunkHookRunner.ts";

const skipHook = () => Effect.succeed({ status: "skipped", reason: "missing-config" } as const);

export const makeWorktrunkHookRunnerLayer = (
  overrides: Partial<WorktrunkHookRunner.WorktrunkHookRunner["Service"]> = {},
) =>
  Layer.succeed(WorktrunkHookRunner.WorktrunkHookRunner, {
    isWorktrunkWorktree: () => Effect.succeed(false),
    runCreateHooks: skipHook,
    runPreRemoveHook: skipHook,
    runPostRemoveHook: skipHook,
    ...overrides,
  });
