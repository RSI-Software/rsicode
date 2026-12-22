import * as Schema from "effect/Schema";

import { EnvironmentId, ThreadId } from "./baseSchemas.ts";

/** Who sent a note, as a message names it; empty for an agent outside T3 Code. */
export const AgentNoteSender = Schema.Struct({
  senderThreadId: Schema.optional(ThreadId),
  linkedSender: Schema.optional(
    Schema.Struct({ environmentId: EnvironmentId, threadId: ThreadId, title: Schema.String }),
  ),
});
export type AgentNoteSender = typeof AgentNoteSender.Type;

/** One agent's note inside a shared message. */
export const AgentNotePart = Schema.Struct({
  ...AgentNoteSender.fields,
  /** The line above it in the shared text: who sent it, and when. */
  heading: Schema.String,
  text: Schema.String,
});
export type AgentNotePart = typeof AgentNotePart.Type;

/** Marks another agent's message that may share one queued turn with other agents' messages. */
export const AgentNoteFork = Schema.Struct({
  /** The sender as Markdown: its thread's link. */
  from: Schema.String,
  /** The notes the text holds, oldest first, once a second one joined. */
  parts: Schema.optional(Schema.Array(AgentNotePart)),
});
export type AgentNoteFork = typeof AgentNoteFork.Type;

/** The agent acting on another thread's queue. A person, or the thread itself, leaves it out. */
export const agentNoteActorFieldsFork = { agentNoteActor: Schema.optional(AgentNoteSender) };
