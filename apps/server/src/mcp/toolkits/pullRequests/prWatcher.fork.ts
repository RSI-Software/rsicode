import { rsiWatchesPullRequestsFork } from "@t3tools/provider-core/server/RuntimeInstructions.fork";
import * as Effect from "effect/Effect";

import { PullRequestNothingToDoError } from "./tools.ts";

export const RSI_PR_WATCH_REFUSAL_FORK =
  "This machine watches PRs through `rsi pr watch <PR>` (see `~/.config/rsi/pr-watcher`). Run `rsi pr watch <PR>` in the background instead of `watch_pull_request`, or switch with `rsi pr watcher t3`.";

export const refuseWatchWhenRsiWatchesFork = (
  env: NodeJS.ProcessEnv = process.env,
): Effect.Effect<void, PullRequestNothingToDoError> =>
  rsiWatchesPullRequestsFork(env)
    ? Effect.fail(new PullRequestNothingToDoError({ detail: RSI_PR_WATCH_REFUSAL_FORK }))
    : Effect.void;
