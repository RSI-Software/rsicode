import type { ProviderReplayTranscript } from "@t3tools/contracts/orchestrationV2";
import {
  forkPullRequestWatch,
  RUNTIME_APP_NAME_FORK,
  THREAD_ARTIFACT_LINKING_INSTRUCTION_FORK,
  THREAD_ISSUE_LINKING_INSTRUCTION_FORK,
  USER_ATTENTION_INSTRUCTION_FORK,
} from "@t3tools/provider-core/server/RuntimeInstructions.fork";

/** In `runtimeInstructions.ts` order, each on its own line before `</pull_request_linking>`. */
const FORK_INSTRUCTIONS = [
  THREAD_ISSUE_LINKING_INSTRUCTION_FORK,
  THREAD_ARTIFACT_LINKING_INSTRUCTION_FORK,
  USER_ATTENTION_INSTRUCTION_FORK,
];

/** Keep recorded prompts exact: every provider's names the fork and its PR watch; Muse's also gain the fork's linking lines. */
export function materializeForkReplayRuntimeInstructions(
  transcript: ProviderReplayTranscript,
): ProviderReplayTranscript {
  const muse = transcript.provider === "muse";
  const rewrite = (value: unknown): unknown => {
    if (typeof value === "string") {
      const named = forkPullRequestWatch(
        value.replace("running in T3 Code through", `running in ${RUNTIME_APP_NAME_FORK} through`),
      );
      if (!muse || !named.includes("<pull_request_linking>")) return named;
      return FORK_INSTRUCTIONS.reduce(
        (text, instruction) =>
          text.includes(instruction)
            ? text
            : text.replace(
                "\n</pull_request_linking>",
                `\n${instruction}\n</pull_request_linking>`,
              ),
        named,
      );
    }
    if (Array.isArray(value)) return value.map(rewrite);
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, rewrite(entry)]));
    }
    return value;
  };
  return {
    ...transcript,
    entries: transcript.entries.map((entry) =>
      entry.type === "runtime_exit" ? entry : { ...entry, frame: rewrite(entry.frame) },
    ),
  };
}
