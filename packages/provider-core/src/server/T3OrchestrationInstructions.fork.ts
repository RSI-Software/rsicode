import { FORK_APP_NAME, FORK_MACHINE_NAME } from "@t3tools/shared/forkIdentity";

// Fork-owned delegated rounds guidance (RSI-Software/rsicode#1652),
// interpolated before the upstream review-round bullet. A fresh task stays the
// default; continuing reopens the same task ID.
export const DELEGATED_ROUNDS_INSTRUCTION_FORK =
  "- If the task ID must stay the same, reopen a finished task with `delegate_task`: set `continueTaskId` to its `taskId` and `task` to just the new message. This keeps the child's context. `t3_thread_send` keeps the thread but starts a new task after completion. Each round wakes you on completion; `task_status` and `task_cancel` follow the current round. Archive the child thread to release it.";

// RSI-1858: runtime_info names the fork; this maps "rsicode" asks to T3's tools, and reaches Pi.
export const FORK_IDENTITY_INSTRUCTION_FORK = `${FORK_APP_NAME} (\`${FORK_MACHINE_NAME}\`) is RSI's fork of T3 Code: these T3 tools and names manage it.`;
