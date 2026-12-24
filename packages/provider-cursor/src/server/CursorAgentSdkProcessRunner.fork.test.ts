import { expect, it } from "@effect/vitest";
import { ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as PlatformError from "effect/PlatformError";
import type * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as CursorAgentSdkProcessRunner from "./CursorAgentSdkProcessRunner.ts";

it.effect("Grok Build starts its SDK worker without foreign harness identity", () =>
  Effect.gen(function* () {
    let workerEnv: ChildProcess.StandardCommand["options"]["env"];
    const runner = yield* CursorAgentSdkProcessRunner.makeCursorAgentSdkProcessRunner({
      resolveLaunch: Effect.succeed({ command: "sdk-worker", args: [] }),
      protocolLoggerFor: () => undefined,
    }).pipe(
      Effect.provideService(HostProcess.Environment, {
        CLAUDECODE: "1",
        GROK_SESSION_ID: "legacy-acp-session",
        CURSOR_API_KEY: "test-key",
        T3CODE_THREAD_ID: "t3-thread",
      }),
      Effect.provideService(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make((command) => {
          if (command._tag === "StandardCommand") workerEnv = command.options.env;
          return Effect.fail(PlatformError.badArgument({ module: "test", method: "spawn" }));
        }),
      ),
    );
    yield* Effect.result(
      runner.open({
        operation: "create",
        options: {},
        threadId: ThreadId.make("grok-build-test"),
        providerSessionId: ProviderSessionId.make("grok-build-test"),
      }),
    );
    expect(workerEnv).toEqual({
      CURSOR_API_KEY: "test-key",
      T3CODE_THREAD_ID: "t3-thread",
      ELECTRON_RUN_AS_NODE: "1",
    });
  }),
);
