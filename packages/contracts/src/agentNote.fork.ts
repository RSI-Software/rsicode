import * as Schema from "effect/Schema";

/** Marks another agent's message that may share one queued turn with other agents' messages. */
export const AgentNoteFork = Schema.Struct({
  /** The sender as Markdown: its thread's link. */
  from: Schema.String,
  /** The text already holds several notes, each under its own sender line. */
  joined: Schema.optional(Schema.Literal(true)),
});
export type AgentNoteFork = typeof AgentNoteFork.Type;
