# Thread artifacts

Ask the agent to **link a file** it wrote, such as a plan, notes, or an HTML page, to the thread.
The file stays **one click away**, and its open preview **reloads on each edit** while the thread is **not archived**.

Find a thread's artifacts in:

- The **badge** on its sidebar row and branch toolbar
- The **Thread details** panel
- The **Artifacts** tab, under **+** in the right panel

Any file **on the host** links; **network paths** do not.
To unlink one, use **Unlink from thread** in its menu on the Artifacts tab.

RSI Code **never creates, moves, or deletes** the files:

- A deleted file shows as **Missing**
- Deleting a thread removes **only its links**

HTML artifacts get **no T3 Code theme variables**, unlike [HTML renders](../../user/html-renders.md) in chat.
Give each file its own CSS, with fallbacks such as `var(--foreground, #171717)`.
