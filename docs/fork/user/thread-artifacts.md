# Thread artifacts

Ask the agent to **link a file** it wrote, such as a plan or an HTML page, to the thread.
It stays in the thread's **Artifacts** tab, and its preview **reloads on each edit** while the thread is **not archived**.
To undo, choose **Unlink from thread** in its menu.

RSI Code **never creates, moves, or deletes** the files; a deleted one shows **Missing**.
**Network paths** cannot be linked.

HTML artifacts get **no theme variables**, unlike [HTML renders](../../user/html-renders.md): give each its own CSS, with fallbacks such as `var(--foreground, #171717)`.
