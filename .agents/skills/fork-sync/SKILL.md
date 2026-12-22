---
name: fork-sync
description: Sync RSI-Software/rsicode with upstream: rebase onto a release tag, resolve its seams by hand, and hand the tip to the land run through the sync/resolution marker. One procedure for a human session and the rsi-agent job.
---

# Fork sync

A human session and an rsi-agent job follow one procedure; only the [hand-off](#hand-off) differs.
A session rebases; the [land run](../../../docs/fork/operations/fork-sync.md#the-land-run) lands, after `rsi CI` passes on `sync/candidate`.
**Stopped? A rerun of the same command is always the next move.**

## Run

```bash
vp run fork:sync [<tag>] [--refold] [--trial <name>]
```

- Tag: **name one** only when the user does
- `--land`: **workflow only**; never a session
- `--refold`: a tag the trunk has; see [fold](#fold)
- `--trial`: on **every rerun** of a [trial](#trial)

**Target:** the named tag, else the kept worktree's or a marker's tag the trunk lacks (marker under 24 hours old), else the newest upstream release tag.

**Start:** the first that applies.

1. Kept worktree: **same tag**, live lease
2. A **usable [marker](#hand-off)'s** tip
3. Fresh: **`origin/rsi` rebased** onto the tag

The kept worktree is the main checkout's `.t3/fork-sync/worktree/`.
To drop it, delete `.t3/fork-sync/worktree.json` there and rerun.
A moved trunk keeps the lease: the run carries new trunk commits at the end.

## Read the report

`.t3/fork-sync/<tag>.json` in the main checkout is the **only run authority**; `ForkSyncReport` owns its fields, and printed Markdown is output.

| Outcome           | Exit | Next                                              |
| ----------------- | ---- | ------------------------------------------------- |
| `already-applied` | 0    | nothing                                           |
| `rebased`         | 0    | [tip work](#tip-work), then [hand off](#hand-off) |
| `blocked`         | 1    | [resolve](#resolve) the seams                     |
| `failed` `carry`  | 1    | [resolve](#resolve) the pick                      |
| `failed` `hooks`  | 1    | restore or retire each; rerun                     |
| `failed` `check`  | 1    | fix it as [tip work](#tip-work), rerun            |
| `failed` other    | 1    | fix the remote, tag, or `error`; rerun            |

## Procedure

1. **Run** `vp run fork:sync [<tag>]`
2. Stopped: **[resolve](#resolve)**, then rerun
3. `rebased`: **commit [tip work](#tip-work)**, record [decisions](#decisions), rerun once
4. **[Hand off](#hand-off)** the marker

**Never** `git rebase --continue`, `git cherry-pick --continue`, or script a resolver: the rerun applies every automatic resolver.

## Resolve

`decision` names the worktree, the paths, and the resume commands.
Resolve each path there by verdict, then `git add` it.

| Verdict | Seam                 | Resolve                 |
| ------- | -------------------- | ----------------------- |
| Keep    | Only upstream moved  | upstream; hook verbatim |
| Reshape | Fork side moved too  | minimally; adapt at tip |
| Retire  | Upstream owns it now | `git rm`; own commit    |

**Resolve minimally:**

- Upstream's text: **stands**
- Marked fork hook: **back verbatim**
- Net-zero fork edit: **upstream's delete** stands
- Replayed commit: **no line** its original lacked
- A broken build is **tip work**, not resolution
- Generated files: **regenerate** on rerun

Before keeping an upstream deletion, **grep the old trunk** (`git grep <name> <lease sha>`): later fork commits are not replayed yet.

**Second block:** the same seam stops a second sync because its owner is **not a pure insertion**.
Reshape it in a tip `fixup!` to **[marked insertions only][hook]**; the next sync may stop once more, then folds it.

[hook]: ../../../docs/fork/internals/fork-delta.md#marking-a-hook

## Tip work

Adaptation the candidate needs (build or test fixes, ports) **commits at the tip** of the kept worktree.

- One **`fixup! <owner subject>`** per owner
  - It **copies the owner's trailers**
  - No single owner: **one `upstream-fixes`** commit
  - A retirement is **its own commit**, never a fixup
  - Autosquash **drops its body**; keep reasons elsewhere
- Owner: **newest fork commit** on those lines
  - Find it: **`vp run fork:fixup-fold`**
- Iterate: **amend** that owner's fixup
  - The guard reads **each commit alone**
- Comment-only line: **never** in an upstream file
  - Move the code into a **`.fork.ts` helper**
- Fork copy: **`vp run fork:i18n --write`**
  - **Never** edit upstream's `i18n/translations`
- Unmarked fork line: the **fixup marks** it
  - Replayed commit: **[replay fresh](#replay-fresh)**
- Lost hook: **restore it** at the tip
  - Target carries it: **drop** its leftovers
  - Target deleted its code: **retire** it
  - Trailer: **`Fork-Hook-Retired: domain/name`**
- Merge-tree: **move hook lines** off upstream's
- New environment or project list: **mine only**
  - `AGENTS.fork.md`'s **colleague rule** decides
- Mirror: **adapt the [copy][copies]**, or note why
  - New check agent: **convert it**, pinned
- Recheck: **`vp run fork:ci --only <steps>`**
  - Focused tests: **`vp test run`**, inside the package

[copies]: ../../../docs/fork/operations/fork-sync.md#workflow-copies

**Fix every red step**, recheck, then rerun once so the marker covers the tip work.

## Replay fresh

A `fork:ci` hook finding in a replayed commit means its resolution adapted it; only a new replay clears it.
The new replay resolves that seam with **the original's lines only**.

- Past the marker: **drop the kept worktree**; rerun
- In the marker: **also delete** `sync/resolution`
  - Job: **report it**; never hand off
- Job: **one fresh replay**; a second one reports

```bash
git merge-base --is-ancestor <sha> origin/sync/resolution   # exit 0: in the marker
git push origin --delete sync/resolution                     # in the marker, session only
rm .t3/fork-sync/worktree.json                               # main checkout
```

## Decisions

**Land, then ask:** a product call never stalls the sync; it lands on the default, and a human answers after.
Record a call **only when an app user would notice it**, as one line in `.t3/fork-sync/<tag>.decisions.md` in the main checkout:

- **A fork feature** retired, or its behaviour changed
- **An upstream feature** the fork drops or alters

**Never record** behaviour-kept work, dev-only changes, cosmetic changes, or upstream code the fork had no stake in.

**One line** in a user's words, naming no component or symbol; fork refs in **full form**, upstream in code spans:

```md
- Branch picker: now blocked during a running turn, was allowed; alternative: allow it again
```

The next marker carries them; the landing turns them into one Linear issue.

## Fold

**Only on an `rsi refold` Linear issue**, or when a human asks: fold the stack in the kept worktree per [fork-fold](../fork-fold/SKILL.md).
A sync fix **never folds** unasked: the refold after each stable cut tidies the stack.

**Trunk already has the tag:** run with **`--refold`** both times; the land run takes a refold marker, same tree as its lease.
That issue follows each stable cut in a sync run, **not a manual recut**: refold with the whole budget, or hand off nothing when no fold earns it.

## Hand off

The run writes `refs/fork-sync/resolution`: **partial** at a rebase block, **finished** after carry, with decisions as `Fork-Sync-Decision` trailers.
An earlier failure **keeps the old marker**: hand off only when it matches the report's `marker.commit`.
A rerun cut before its report: check the marker's parent, `refs/fork-sync/resolution^`, is your tip.
It **predates `hooks` and `check`**: hand it off after a green run, or red when the budget ends.
The land run **refuses a red tip** or a partial marker, and the next session resumes from it.

**Session:**

```bash
git push --force origin refs/fork-sync/resolution:refs/heads/sync/resolution
```

**Job:** point `HEAD` at the marker and report `committed`, with the tag's commit as the one prerequisite; rsi-agent pushes `HEAD` to `sync/resolution`.

```bash
git update-ref --no-deref HEAD refs/fork-sync/resolution
git rev-parse '<tag>^{commit}'   # prerequisites: ["<sha>"]
```

### Trial

A [trial](../../../docs/fork/operations/fork-sync.md#trial-run) job's brief names **`--trial <name>`**: pass it to every `fork:sync`, and touch no `rsi` or `sync/*`.
Its report and marker sit under **`trial/<name>/`**: `.t3/fork-sync/trial/<name>/<tag>.json`, `refs/fork-sync/trial/<name>/resolution`; point `HEAD` there, and rsi-agent pushes it to `trial/<name>/resolution`.
Candidate CI judges; there is no local `fork:ci`.
Before every trial hand-off, **`vp run typecheck`** and test each package your resolutions or tip work touched: a red candidate costs a whole fix round.

## Red candidate

The Linear issue **names each red job** instead of a seam.

1. **Run the session**; it adopts the finished marker
2. Read each: **`gh run view --job <id> --log-failed`**
3. **Reproduce** with `vp test run` inside its package
4. **Fix at the tip** per [Tip work](#tip-work), rerun, hand off

- Other flake: **`gh run rerun --failed`**; rerun sync
- Never started: **check the sync app key**
- **Never** weaken a check

## Job

It **starts by itself** on the Linear issue of a red land run or an `rsi refold`; no label does.
It gets **one retry** per failure; after that, a human fixes the cause and [reruns the sync](../../../docs/fork/operations/fork-sync.md#repeat-runs) with `rerun=true`.
**No human reviews it**: candidate CI gates the landing.

```bash
mkdir -p /tmp/fork-bin && ln -sf "$PWD/node_modules/.bin/vp" /tmp/fork-bin/vp
PATH=/tmp/fork-bin:$PATH vp run fork:sync <tag>
```

**Foreground only:** a live background process holds the job open and can rewrite the marker after the bundle.

**Decide every seam.** Uncertainty never blocks a job:

- Default: **upstream stands**; port at the tip
- Port fails its checks: **Retire it**
- Behaviour changed: **one [decision](#decisions)**
- Blocked: **only a driver** or setup failure

**Lost hooks first,** in one batch before any type or test work:

1. List: the **`hooks` error** names each key
2. Find: **`git grep -n 'fork-hook: <key>' <trunk>`**
3. **Group** by upstream file; fix a group at once
4. **Rerun once**, after the whole batch

**Memory:** scratch lives **in RAM** (`sandbox.size` in `.rsi-agent/config.yml`).
The kept worktree is **the only other checkout**; never clone, copy, add one, or run a second install (`fork:fold apply`'s rebase worktree excepted).

**Budget:** the `timeout` in `.rsi-agent/workflows/fork-sync.md`; **a killed job saves nothing**.

- Clock: **`date -u`** at start and at every stop
- Green marker handed off: **stop**; else work on
- Steer, or 10 minutes left: **wrap up**
  1. **Commit** tip work; record [decisions](#decisions)
  2. **One rerun**; it writes the marker before `check`
  3. **Hand off**, even if the cut stops that rerun
- After the steer: **no tests**, typecheck, or amend
- No progress: **one retry**, then a human

## Never

- **Post** to `pingdotgg/t3code`
- **Merge** upstream into `rsi`, or **push** `rsi`
- **Move** published tags
- **Force** past a refused lease: inspect, rerun
- **Edit** a report; a comment decides nothing
