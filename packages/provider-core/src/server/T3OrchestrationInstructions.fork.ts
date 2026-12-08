import { FORK_APP_NAME, FORK_MACHINE_NAME } from "@t3tools/shared/forkIdentity";

// Fork-owned delegated rounds guidance (RSI-Software/rsicode#1652),
// interpolated before the upstream review-round bullet. A fresh task stays the
// default; continuing is for rounds that need the child's own context.
export const DELEGATED_ROUNDS_INSTRUCTION_FORK =
  "- To keep one child's context across rounds (brief, findings, reply, ruling), call `delegate_task` with `continueTaskId` set to its `taskId` and only the new round's message as `task`. The same task reopens and its result wakes you like a new one; `task_status` and `task_cancel` follow the current round. Archive the child thread to release it. A fresh task stays the default for an independent second opinion.";

// RSI-1858: everything an agent sees says T3 Code, so name the fork once for "RSI Code" asks.
export const FORK_IDENTITY_INSTRUCTION_FORK = `${FORK_APP_NAME} (\`${FORK_MACHINE_NAME}\`) is RSI's fork of T3 Code: when the user says ${FORK_APP_NAME} or ${FORK_MACHINE_NAME}, they mean this app, and these T3 tools and names manage it.`;
