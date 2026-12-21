import { PULL_REQUEST_LINKING_INSTRUCTIONS } from "@t3tools/provider-core/server/runtimeInstructions";
import { forkPullRequestWatch } from "@t3tools/provider-core/server/RuntimeInstructions.fork";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { PI_T3_MCP_EXTENSION_FILENAME } from "./mcpExtensionSource.ts";

/**
 * Aligns the materialized Pi extension's `<pull_request_linking>` text with `~/.config/rsi/pr-watcher`
 * without editing `mcpExtensionSource.ts`.
 */
export function forkPiT3McpExtensionSource(
  source: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const swapped = forkPullRequestWatch(PULL_REQUEST_LINKING_INSTRUCTIONS, env);
  if (swapped === PULL_REQUEST_LINKING_INSTRUCTIONS) return source;
  return source.replace(JSON.stringify(PULL_REQUEST_LINKING_INSTRUCTIONS), JSON.stringify(swapped));
}

export const materializeForkPiT3McpExtension = Effect.fn("materializeForkPiT3McpExtension")(
  function* (cacheDir: string, dest: string, source: string) {
    const fs = yield* FileSystem.FileSystem;
    const expected = forkPiT3McpExtensionSource(source);
    const existing = yield* fs.readFileString(dest).pipe(Effect.orElseSucceed(() => ""));
    if (existing !== expected) {
      yield* Effect.scoped(
        Effect.gen(function* () {
          const stagingDir = yield* fs.makeTempDirectoryScoped({ directory: cacheDir });
          const staging = `${stagingDir.replace(/\\/g, "/")}/${PI_T3_MCP_EXTENSION_FILENAME}`;
          yield* fs.writeFileString(staging, expected);
          yield* fs.rename(staging, dest).pipe(Effect.retry({ times: 3 }));
        }),
      );
    }
    return dest;
  },
);
