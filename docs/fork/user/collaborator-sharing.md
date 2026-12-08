# Collaborator sharing

Share a thread with someone's **own RSI Code app**.
They follow it live, and their messages **run on your machine**, with your agents, marked with their name.
You each see **who is in the thread**, who is typing, and the other's **unsent draft**.

## Share a thread

1. **Right-click** the thread in the sidebar
2. Choose **Share with collaborator…** or **Someone new…**
3. Type their **name** and choose **Share**
4. **Send them** the link

They open it in their desktop app or browser.
An unopened link **expires after 24 hours**; once opened, access lasts until you **stop sharing**.
A link shares **that one thread only**.

## Save each other as colleagues

A colleague gets threads from you **without a new link**.
Invite one by ticking **Also save as colleague** when sharing, or with **Invite colleague** in **Settings → Sharing & access**.
They open the link **in their own app**, and you each save the other.
This needs **each machine** to **reach the other**.

Then:

- Share with → their name shares in **one click**
- An **@ mention** in your thread **shares it** with them
- Your agents can **read what they share** with you

Ask your agent, for example, "What is Alex working on?" or "Tell Alex in the login thread that the fix is merged."
Reads **never change** anything on their machine; a send goes **as you**, where you may send.

**Settings → Sharing & access → Colleagues** lists each one, their machines, and what you share.
**Remove** there ends their access.

### Several machines of your own

Turn on **Linked environments** in **Settings → Labs** on each machine.
Then **link** them **both ways** in **Settings → Environments**, with **Full access**, and tick **<machine> is my machine** on each link.
Each then **brings over the other's colleagues**, with no new invite.

## Team projects

Turn on **Team** in a project's settings, or run **Mark as team project** from the command palette.
Every colleague then **reads all its threads**, archived ones too.

- They **Join** a thread to talk in it
- Their messages **wait for your approval**
- **Leave** takes them off a thread
- **Team** off keeps **joined** and **shared** threads

## Switch inbox

**Switch inbox**, at the top of the sidebar, picks what the list shows:

| View         | Shows                                         |
| ------------ | --------------------------------------------- |
| **My inbox** | your threads and those **shared with you**    |
| **Shared**   | threads **you shared** or **shared with you** |
| **All**      | every **team project** and **shared** thread  |
| A colleague  | every thread of theirs **you can read**       |

## Who may send

| Access             | Their messages              |
| ------------------ | --------------------------- |
| **Can send**       | reach the agent **at once** |
| **Needs approval** | **wait for you**            |

A colleague you share with **Can send**.
A **link guest**, or a colleague who joins a team thread, **Needs approval**.
Change it beside their name under **Collaborators** in the thread details.

**Can send** also lets them answer **permission prompts**, switch the **model**, and **stop a turn**.

A waiting message offers **Send**, **Reply** and **Dismiss**.
They can **Withdraw** it, or **Ask for Can send**.

In a shared thread, the agent **stays quiet** while people talk to each other; choose **Ask the agent** for an answer anyway.

## Stop sharing

Choose **Stop sharing** beside their name under **Collaborators**.
Their copy **freezes**, marked **Disconnected from host**; in a team project, they keep access through the project.

A colleague can **Leave** a thread you share; outside team projects, only you can share it again.
To cut **all** their access, **Remove** them under **Colleagues** on **each machine** that shares with them.
A **link guest** is revoked under **Settings → Sharing & access → Authorized clients**.

## What they can reach

- **Only threads** you share
- **Team projects**, for colleagues
- **Diffs and search** in those threads
- **No terminals**, settings, or **file browsing**

## When a machine is offline

Your collaborator must **reach your server** from their network.
The share dialog **warns you** when your link works only on your local network.

While yours is offline, they still **read their copy**, marked with when it last synced.
**Fork to my machine**, in the thread menu, copies the thread into **their own project**.
It copies **what their device has**, **without** images or files.

A message to an offline colleague **waits on your machine**, marked **Sends when Alex is back**, and goes while **your app is open**.
**Withdraw** it until it **starts sending**.
