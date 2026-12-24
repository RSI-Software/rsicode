import { rsiWatchesPullRequestsFork } from "@t3tools/provider-core/server/RuntimeInstructions.fork";
import * as Context from "effect/Context";
import * as McpSchema from "effect/ai/McpSchema";

const DeclaredVisibility = Context.Service<typeof McpSchema.EnabledWhen.Service>(
  "t3/mcp/DeclaredToolVisibility",
);

export const rememberDeclaredVisibility = (
  annotations: Context.Context<never>,
  declared: typeof McpSchema.EnabledWhen.Service | undefined,
) =>
  declared === undefined ? annotations : Context.add(annotations, DeclaredVisibility, declared);

/** Hide T3's `watch_pull_request` tool while `~/.config/rsi/pr-watcher` selects `rsi`. */
export const isToolEnabledForFork = (
  toolName: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean => toolName !== "watch_pull_request" || !rsiWatchesPullRequestsFork(env);

// The context budget identifies never-advertised tools by their declaration's predicate identity.
export const withDeclaredVisibilityForBudget = <A extends { annotations: Context.Context<never> }>(
  registration: A,
): A => {
  const declared = Context.getOrUndefined(registration.annotations, DeclaredVisibility);
  return declared === undefined
    ? registration
    : {
        ...registration,
        annotations: Context.add(registration.annotations, McpSchema.EnabledWhen, declared),
      };
};
