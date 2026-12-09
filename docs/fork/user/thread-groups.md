# Thread groups

RSI Code uses [thread groups](../../user/thread-sidebar.md#thread-groups-beta) and **turns them on** for each machine once; **Settings → Labs → Thread groups** turns them off.
Groups older RSI Code builds stored on the server **carry over** with their names, in **one pass** at the first start with groups on; groups saved only in a browser do not.
That pass skips threads already in a group, writes that fail, and unreadable groups, and never runs again.
The old groups stay **untouched** on the server as a backup.

**Drag a thread** under another and **push it right** to group them:

- Both **start a group**, named by AI
- Or it **joins** that thread's group

In menus:

- Group: **Regenerate name** asks AI again
- Thread: **Reset order** restores automatic order

AI names use the **thread title** text-generation model, and only when all the group's threads are on **one machine**, so no title leaves it.
