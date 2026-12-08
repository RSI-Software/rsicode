# Collaborator sharing

Share a thread with a collaborator's own T3 Code app.
They follow it live; their messages **run on your machine**, with your agents, marked with their name.
In their sidebar, the card shows **your face and name** where the machine was.
A card's bottom-right shows **who else is in it**: green ring viewing, grey away, **…** typing.
Hover a card to see who has it and which machine hosts it.
Above the composer, each of you sees **the other's unsent draft** live, read-only; attachments and other context show by name only.
Passages either of you cites stay **marked in the transcript** in that person's colour, with their initial; hover one to read whose it is and their comment.

## Share a thread

1. **Right-click** the thread in the sidebar
2. Choose **Share with collaborator** or **Someone new…**
3. Type their **name** and choose **Share**
4. **Send them** the link

The link opens in their desktop app or browser; unopened, it **expires after 24 hours**.
Once they open it, their access **does not expire**; it lasts until you stop sharing or remove their device.
To share another thread with someone you shared with before, pick their name under **Shared before**; no new link is needed.
A name you type is always **a new person**, even when it matches someone's.

A share link **shares that one thread only**: it saves no colleague and opens no team project.

## Save each other as colleagues

You **invite a colleague on purpose**, in one of two ways:

- Tick **Also save as colleague** when sharing
- **Invite colleague** in Settings: **no thread**

They open the link in **their own T3 Code app**: from the desktop app, or pasted into **Settings → Environments → Add environment**.
You each save the other as a **colleague**, and both apps say so: **Saved Jordan as a colleague**.
The sharer's app names them by **the name they typed**; theirs names the sharer by **their git `user.name`**, else by their machine.
Your app saves them on **this computer's server**, in the app or its **Background service**; with none and several machines of yours, it **asks which one**.
A machine you **pick wins** on later saves; switch it with **Save new colleagues here → Use this machine** in **Settings → Sharing & access**.
Colleagues saved on **any of your machines** connect, once those machines **know each other**:

1. On each, open **Settings**, then **Labs**
2. Turn on **Linked environments**
3. **Link each** to the other: **Full access**
4. On each link, tick **<machine> is my machine**

Each machine then **brings over the other's colleagues**, with no new invite.
In a browser with no T3 Code of its own, they stay a **one-time guest**.

A saved colleague **reads**:

- Every thread of your **team projects**
- The threads you **share with them**

To share with a saved colleague, right-click the thread, then **Share with → their name**: **one click**, no link.
The share dialog and command palette offer the same; a thread you share **appears live** in their sidebar.
Or **@ mention** them in your own thread: **sending** shares it, and it shows in their inbox as a mention.

**Settings → Sharing & access → Colleagues** lists each colleague with **your team projects** and the threads you share with them.
A colleague shows **once**, with each of their machines **Online** or **Offline**: whether your app reaches it now.
Their name says **Active now** while an app of theirs is open on your machine; otherwise **Last active**, with when one last closed here.
Their machines show **only here**, not under **Environments**: each has an **on/off switch** and **Remove from this device**, which keeps it off this device until **Add back**.
**Remove** ends their access to **the machine you picked**, on both sides; if their machine is unreachable, it **drops you once it is back**.
Your **other machines** that saved them **keep sharing** until you remove them there too.
A machine going **offline never drops** a colleague; their **Remove** does, as does their **Revoke** of that machine's **Colleague … server** client.
A drop after their **Revoke**, or after a **Remove while you were offline**, needs **both machines updated**: while either runs an **older T3 Code**, the colleague **stays listed** there.

**GitHub account**, in the same section, is optional: **Use this account** links the GitHub account your machine is signed in to, and colleagues see **its picture** beside your name.
**Unlink** removes it for them too.

## Team projects

Turn on **Team** in a project's settings, or run **Mark as team project** from the command palette.
Only **someone with sharing rights** on that machine sees these controls; an agent marks a project only for such a person.

Every saved colleague then **reads all its threads**, past and **archived** ones included, with no share.
A thread they read **only** through it shows **Team project** on hover; their messages there **wait for your approval**.
They **Join** a thread from its banner, or by **sending** there, and then show in your **Collaborators**, where you can **raise them** to Can send.
**Leave**, on the banner, card, or menu, takes them off the list; they still read the thread.
You each see **who is typing** there; the draft itself shows once they join.
A thread they joined, or you share by hand, follows **that share's access**.
Turning **Team** off ends their access at once, **except** to threads they **joined** or you shared; **Stop sharing** ends those.

## Ask your agent what colleagues are doing

Your agents read **what a saved colleague lets you read**: their team project threads and the threads they share with you.
Ask, for example: "What is Alex working on?" or "Has Alex already fixed the login timeout?"
These reads **never send, run, or change** anything on their machine.

Your agent also **sends** where you may send: "Tell Alex in the login thread that the fix is merged."
It sends **as you**, marked as your agent:

- It **waits** until **your app** is open and reaches theirs
- Under **Needs approval**, it waits for **Alex** too
- A thread you may **only read** refuses it

## Switch inbox

**Switch inbox** at the top of the sidebar picks what the list shows:

| View         | Shows                                                                       |
| ------------ | --------------------------------------------------------------------------- |
| **My inbox** | your threads, and those **shared with you**                                 |
| **Shared**   | **you shared**, links too, or **shared with you**; no drafts                |
| **All**      | the team board: everyone's **team project** threads, and any **shared** one |
| **Alex**     | every thread of theirs **you can read**, on any machine                     |

**All** leaves out your other threads and drafts; they stay in **My inbox**.

In **Alex**, their threads open **read-only**; a thread they shared with you **still sends** as that share allows.

## Approve their messages

A colleague you share with **Can send**.
A **link guest**, or a colleague who **joins** a team thread, **Needs approval**: their messages **wait for you** at the end of the thread, with **Send**, **Reply** and **Dismiss**.
**Reply** answers them from your composer: the agent reads it as said to them, so it usually stays quiet.
Until you answer, the thread's card reads **Requested by** their name and **comes back** from Settled or a snooze.
Switch them to **Can send** to let messages **reach the agent** at once.
Change it beside their name in the share dialog, or under **Collaborators** in the thread details.

**Can send** is **full access to that thread**: they also approve or deny the agent's permission prompts, answer its questions, switch the model, and stop a turn.

While approval is on, their **images and files** wait with the message, so you see them before you send.
They can **Withdraw** a waiting message; a dismissed one's files are deleted.
They can also **Ask for Can send**, from the notice above their composer; the ask waits with their messages.
**Grant** switches them to Can send on that thread; **Decline** leaves them as they are, and they see which.
A message sent with **Ask the agent** waits marked **Asks the agent**; once you send it, the agent **answers it**.
They see which you did: **Sent by the host** under a sent message, **Replied to** their name above your reply, or **Dismissed by the host** on a dismissed one until they clear it.

## Mention a person

In a shared thread, type **@** and **pick a person**.
In your own thread, a colleague not yet shared reads **Invite**; **sending** shares the thread with them.
Their thread card **shows the mention**; opening the card jumps to the message.
**Seeing the message** clears it **for them only**.
The **agent** mentions you too when it **needs your answer**; its mention opens **where the agent was**.

## Quiet replies

In a shared thread, the agent **stays quiet** when people talk to each other; it answers what is asked of it.
Its slot reads **Agent stayed quiet**; choose **Ask the agent** to get an answer anyway.

## Send while they are offline

A message to a colleague's thread while their machine is offline **waits on yours**, marked **Sends when Alex is back**.
It goes **once they are back**, in order, while **your app is open**.
Its **images and files** wait with it; to change one, **Withdraw** the message and send it again.
**Withdraw** works until any of your windows **starts sending** it.
If they stop sharing first, it reads **Not sent: no longer shared**, with **Copy** and **Remove**.

## Stop sharing

Choose **Stop sharing** beside their name, under **Collaborators** in the thread details or in **Share with collaborator**.
For a saved colleague, **pick their checked name** under **Share with** again.
This ends only the **direct share**: in a **team project**, they keep access through the project.
Their waiting messages are dropped. Outside a team project, their copy **freezes**, marked **Disconnected from host**.
That copy stays **only where they opened the thread before**; any other device or browser shows **No copy on this device**.
Sharing again brings it back to live, at their **first** access: Can send, or Needs approval for a link guest.

A colleague can **Leave** a thread you share with them, from its card in place of Settle, or its menu.
It leaves their inbox and your **Collaborators**; only you can share it again.
The thread then **shows who left**, such as "Sam left this thread.", on each of your devices.
In a **team project**, they can also **Join** it again themselves.

To **cut all access**, revoke their session in **Settings → Connections**.
For a saved colleague, **Remove** them under **Colleagues** instead: **every machine** of theirs goes, for good.
Revoking one colleague machine's session drops **only that machine**; their others keep access.

## What they can reach

- **Only threads** you shared
- A colleague: **team project** threads too
- **Diffs and search** in those threads
- **You**, and who you **share** it with, in its details
- **No terminals**, files, or settings
- **Only their own** queued messages to edit or remove

## Reachability

Your collaborator must **reach your server** from their network.
A colleague's machine must **reach yours too**: when it can't, their save says **Saved Jordan, but they can't reach you**, with **Retry**.
While yours is offline, their app **still opens your shared threads** from its own copy, saying **when it last synced**; the copy catches up once you are back.
They can **Fork to my machine** from the thread menu: it copies the thread into **their own project**, even while yours is offline, and links back to yours.
While yours answers, it copies **images and files** too; offline, the new thread **names the ones it lacks**.
The link uses your Cloudflare Tunnel hostname or public T3 Code address when you have one; otherwise a local address that **works only on your network**, and the dialog warns you.
