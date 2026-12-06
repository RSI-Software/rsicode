import * as Context from "effect/Context";
import { McpSchema } from "effect/ai";

const DeclaredVisibility = Context.Service<typeof McpSchema.EnabledWhen.Service>(
  "t3/mcp/DeclaredToolVisibility",
);

export const rememberDeclaredVisibility = (
  annotations: Context.Context<never>,
  declared: typeof McpSchema.EnabledWhen.Service | undefined,
) =>
  declared === undefined ? annotations : Context.add(annotations, DeclaredVisibility, declared);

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
