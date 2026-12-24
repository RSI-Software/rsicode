import type { AgentNoteFork } from "@t3tools/contracts/agentNote.fork";
import { replaceThreadLinks } from "@t3tools/shared/threadLinks";

/** The queue shows plain text, so joined agent notes name their senders instead of raw links. */
export const queuedAgentNotesFork = (
  message: { readonly agentNoteFork?: AgentNoteFork | undefined } | undefined,
  previewText: string,
): { readonly previewText?: string } =>
  message?.agentNoteFork?.parts
    ? { previewText: replaceThreadLinks(previewText, (link, label) => label ?? link.threadId) }
    : {};
