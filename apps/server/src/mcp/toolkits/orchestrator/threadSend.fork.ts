/** An unmarked send waits its turn at another agent's busy thread; steering is for what is urgent. */
export const threadSendTextFork: { readonly description?: string } = {
  description:
    "Message a thread whose modes are within yours; if `readOnly`, message its parent. Omit `mode`: starts an idle thread, steers your own task, waits its turn at any other. Urgent: `steer`, read between tool calls; `restart`, interrupts. A send to a finished child thread starts a new task; returns its `taskId`. In your reply, name it as its `link` verbatim.",
};
