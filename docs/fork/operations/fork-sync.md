# Fork sync

> Runbook for `RSI-Software/rsicode`. Using T3 Code? See [docs/user](../user/).

The `rsi upstream sync` workflow **runs the sync**; a maintainer steps in to **unblock a run** or **set up the repository**.
This runbook owns the **driver, its report, and the land run**.
The [`fork-sync`](../../../.agents/skills/fork-sync/SKILL.md) skill owns the **session procedure**: start, resolve, tip work, hand-off.

## Model

`scripts/fork-sync.ts` syncs `rsi` to **one upstream release tag** per run, with one exit code and one [report](#the-report).

- `fork:sync [<tag>]`: a **session**; rebases only
- `fork:sync --land`: the **[land run](#the-land-run)**

A session **writes no trunk** or issue; a live `--land` **refuses outside Actions**.

The **lease** is the `origin/rsi` sha the stack replays; the trunk push is **`--force-with-lease=rsi:<lease>`**.

The rebase **never merges** upstream and **never drops** a commit:

- Only a **`fixup!` moves**, beneath its owner
- A fixup **names exactly one** fork commit
- A squash's ` (#N)` **counts** in that name
- The owner's `Squashes:` **gains the fixup's PR link**
- A tip that **drops a PR link** is refused

The link guard **exempts a commit the target carries**: patch-identical, or every touched path identical to the target.
Typecheck and tests miss a dropped hook, so the `hooks` step **counts marked lines per key**; a tip commit's **`Fork-Hook-Retired: domain/name`** retires one.

| Step    | Does                                           | Fails when               |
| ------- | ---------------------------------------------- | ------------------------ |
| fetch   | `upstream` tags, `origin/rsi`, the marker      | fetch error              |
| target  | named, kept, marker's, or newest tag           | not a release tag        |
| rebase  | `git rebase -i --autosquash <tag>`             | a seam no resolver fixes |
| carry   | cherry-picks trunk commits since the lease     | a pick conflicts         |
| hooks   | each trunk hook keeps its marked lines         | a hook lost lines        |
| check   | session: `vp run fork:ci --sync-candidate`     | the battery is red       |
| ci      | land: [candidate CI](#candidate-ci) on the tip | the run is not green     |
| push    | land: the leased trunk push                    | lease refused            |
| blocked | land: the [attention issue](#attention-issue)  | `gh` refuses the write   |
| report  | `.t3/fork-sync/<tag>.json`, before any post    |                          |

**Kept sync worktree:** the main checkout's `.t3/fork-sync/worktree/`, whichever checkout runs the sync.
Its **`t3.json` setup** installs dependencies, and the gate **reinstalls the frozen lockfile**.
It keeps every stop's rows between runs; a land run's marker **beats it**, unless it adopted that marker.

## The report

The typed report is the **only run authority**; `ForkSyncReport` in `scripts/fork-sync.ts` **owns its fields**.
Printed Markdown and issue comments are **projections**: never parse one, and an edit to one **decides nothing**.

| Outcome           | Exit | Run     | Means                                 |
| ----------------- | ---- | ------- | ------------------------------------- |
| `already-applied` | 0    | both    | the trunk contains the tag            |
| `rebased`         | 0    | session | finished marker; tip passes `fork:ci` |
| `applied`         | 0    | land    | trunk moved to a green candidate      |
| `blocked`         | 1    | both    | manual seam; partial marker written   |
| `failed`          | 1    | both    | any other red step; see `error`       |

## Automatic resolution

Conflict resolution is **machine-owned**, in this order:

1. **Rerere** replays this checkout's earlier resolutions
2. A **net-zero fork edit** takes upstream's delete
3. **Hook re-apply** puts marked hooks back **verbatim**
4. [Regenerable files](#regenerable-files) **regenerate**, last
5. Anything left is **`manual`** and stops the run

**Net-zero** means the trunk blob equals the base blob.
There is **no "upstream superseded this" rule**: retirement is a traced verdict in [Fork delta](../internals/fork-delta.md).
**Rerere records nothing** for a delete/modify conflict; fix that with a driver rule or a pre-adopt commit on `rsi`.

## Regenerable files

On a conflict, the driver **resolves each path** in table order; a **generator** reruns from the path's `HEAD` copy.
The package-name merge **keeps both sides**: upstream's order, then the fork's additions.
A **failed resolver** leaves a `manual` row.

| Path                               | Resolver                            | Runs from                    |
| ---------------------------------- | ----------------------------------- | ---------------------------- |
| `pnpm-lock.yaml`                   | `vp install --lockfile-only`        | The sync worktree            |
| `third-party-licenses.config.json` | merge by package name               | The driver, then `vp fmt`    |
| `apps/web/src/routeTree.gen.ts`    | `vp run fork:regenerate-route-tree` | The trunk checkout's install |

`REGENERATION_ROUTES` in `scripts/fork-sync.ts` **owns the rows**; a test fails when this table drifts, or a **generated path goes unrouted**.
On a branch that changes a package manifest, **regenerate the lockfile before pushing**.

## Resolution marker

A session hands its tip to the land run as **one marker commit**, `refs/fork-sync/resolution`, pushed to **`sync/resolution`**.

- Its **parent** is the rebased tip
- Its **tree is the lease's**: a push runs trunk files
- Finished: `fork-sync finished <tag>`
- Partial: `fork-sync partial <tag>: N commits left`
- A **partial body** holds the remaining todo
- **`Fork-Sync-Decision`** trailers, one per item
- Then **`Fork-Sync-Tag`, `Fork-Sync-Lease`**
- An **unchanged rerun reuses** it

A marker that **cannot start the run** is ignored with a printed reason, and the run rebases fresh (`usableMarker` in `scripts/fork-sync.ts`).
With no tag named, a usable marker **pins its target for 24 hours** while the trunk lacks it; the kept worktree still beats it.

A push to `sync/resolution` runs `rsi-sync-resolution.yml`, which **dispatches `rsi-upstream-sync.yml`** with `rerun`.
An rsi-agent **sticky that settles without a push** dispatches it too.

### The land run

1. **Fetch**, read the marker, pick the target
2. Trunk has the tag: **close stale sync issues**
3. A **partial marker** marks the issue blocked; exit 1
4. A **finished marker** opens a worktree at its tip
5. With **no marker**, a fresh rebase; a stop blocks
6. **Carry** new trunk commits; link guard
7. [Candidate CI](#candidate-ci), then the **lease push**
8. **Close** the attention issues
9. **File** the [decision issue](#decision-issue)

An applied run **cuts the nightly**: `rsi-release.yml` follows a **green `rsi CI`** on the trunk tip.

### Candidate CI

The land run pushes the trunk directly, so **`sync/candidate` runs `rsi CI`** in place of a pull request.

- A sha with a candidate run **reuses it**
- A new sha **passes local `fork:ci`** first
- The driver **waits out the whole run**
- A **known flake** reruns its failed jobs **once**
- Only **that green sha** reaches the trunk
- An `rsi` push of it skips all but **`Changes` and `CI`**

A **second attempt** never reruns; a red **reused run** gets the same one rerun.
On red, **`rsi` stays** and `ci.jobs` names each red job.

`candidateCi` in `scripts/fork-sync.ts` owns the **deadlines and flake signatures**.
`--sync-candidate` **skips budget**: no candidate runs the budget job.
Stale-delete **skips a rebased range**: every commit is a replay.

### Repeat runs

rsi-agent's [workflow heartbeat](https://github.com/RSI-Software/rsi/blob/main/apps/rsi-agent/docs/control-plane.md#workflow-heartbeats) **dispatches the sync every 15 min**; the workflow has **no `schedule`**.
The same inputs (**upstream tags, `rsi`, `sync/resolution`**) reach the driver **once per UTC hour**; a repeat skips Sync and the stable cut.
`rerun: true` **never skips**:

```bash
gh workflow run rsi-upstream-sync.yml --ref rsi -f rerun=true
```

### Decision issue

A job decides every seam alone, so each **user-visible call** must outlive the attention issue.
The land run files the marker's `Fork-Sync-Decision` trailers as **one `rsi sync landed <tag>` issue**, a task per item.

- **A human closes it**, never a sync run
- **An answer** is a normal follow-up fix
- **A refused post** fails into the report's `error`

The skill's [decisions](../../../.agents/skills/fork-sync/SKILL.md#decisions) own what gets recorded.

### Trial run

A trial **replays a past tag** through a checkout of the tooling under test.
Seed it from an `rsi`-era trunk: the land run reads `rsi-ci.yml`, which older trunks lack.

```bash
git push --force origin <old trunk>:refs/heads/trial/<name>/rsi
vp run fork:sync <tag> --land --trial <name>   # land run
vp run fork:sync <tag> --trial <name>          # session, as a fix
```

`--trial` swaps each branch and the local state for its own:

| Live                        | Trial                                    |
| --------------------------- | ---------------------------------------- |
| `rsi`                       | `trial/<name>/rsi`                       |
| `sync/candidate`            | `release/trial/<name>/candidate`         |
| `sync/resolution`           | `trial/<name>/resolution`                |
| `refs/fork-sync/resolution` | `refs/fork-sync/trial/<name>/resolution` |
| `.t3/fork-sync/`            | `.t3/fork-sync/trial/<name>/`            |

- **`release/**`**: an **old trunk's CI** runs on it
- Runs **no local `fork:ci`**; merge-tree is red
- Verdict: **`ci.uncounted`** holds merge-tree and `CI`
- **Files**, edits, and closes **no issue**
- Lands **outside Actions** too
- **Delete** its branches and state when done

## Attention issue

Every **red land run** rewrites **one standing attention issue**, after writing its report.
Its title names the **step and target**; it adopts the newest open `ci` issue titled `rsi sync blocked` or `rsi sync failed`.

- **Older matches close**, pointing at the kept one
- A **new one files** only when none match
- A **clean run closes** every match
- A **refused write** or close **fails the run**

A block, or a failure at **`carry`, `hooks`, or `ci`**, adds **`rsi:fork-sync`**, which starts rsi-agent's [`fork-sync`](../../../.agents/skills/fork-sync/SKILL.md#job) job.
It labels on create or a **new key line** (`sync-failure` or `blocking-sha`).
The same key **relabels once**, when the job's sticky settles or past `AGENT_RETRY_AFTER_MS`; a **second miss waits for a human**.
Under **`rsi:agent-halted`** the driver adds no label, and the body says a human must act.

One driver comment, `<!-- rsi:sync-driver -->`, **tracks each step**; it never starts a job.

## Reading a bot run

```bash
gh run list --workflow rsi-upstream-sync.yml --limit 1 -R RSI-Software/rsicode
gh run view <run-id> [--log-failed] -R RSI-Software/rsicode
```

The **Sync job summary** carries the report; **conflict tables** live in the attention issue.

## Failure handling

- **Check the app key** when the mirror fails
- A **refused mirror** means someone wrote `main`
- A **refused lease**: rerun; it carries new commits
- A **blocked or red run**: a [session](../../../.agents/skills/fork-sync/SKILL.md)
- A **failed stable release**: fix and rerun
- **Never `--force`** the trunk or `main`
- **Never move** a published tag

## Workflow copies

Each `rsi-*.yml` copy of an upstream workflow **pins** the file and commit it last matched: `# fork-mirror: <path>@<full sha>`.
Each `.rsi-agent/workflows/` conversion of a `.macroscope/check-run-agents/` file **pins the same way**; one without a pin is fork-only.
Convert by rsi-agent's [conversion guide](https://github.com/RSI-Software/rsi/blob/main/apps/rsi-agent/docs/repo-workflows.md#convert-another-bots-definitions).

On a candidate, **`fork:scan --mirror-pins` fails**:

- A copy whose **upstream file changed** since its pin
- An `rsi-*.yml` copy with **no pin**
- An upstream check agent with **no pinned copy**
- A workflow **`context:` file** gone from the tip

**Adapt the copy**, or **record a one-line no-change reason**, in the commit that **moves the pin** to the target.
No pin sees upstream move a **`context:` file**; the sync follows renames in one tip commit, and a deletion still fails.

## Repository setup

Each workflow's `on:` block and comments **own its triggers**.

### Bot token

Each sync job **mints an hour-long `rsi-software-agent` token**: Contents and Workflows write; the Sync job's adds Actions for the flake rerun.
The key is the **`HYPRWS_SYNC_APP_KEY` secret** of the `hyprws-sync` environment, which **only `rsi` deploys** to.

- Rulesets **let the app bypass** the PR rule
- **Only its push** starts `rsi CI` on the candidate
- A `sync/resolution` push **runs only trunk files**
- **Never widen** the job's `GITHUB_TOKEN`

### Required checks

The `rsi` ruleset requires **two `rsi-ci.yml` contexts**: `CI` and `merge-tree`.
`CI` **fails unless every other job passed**, or `Changes` skipped it.
`rsi-body.yml` checks trailers and citations, **advisory only**.

### Rulesets

Applied **by hand** in Settings > Rules > Rulesets, all `active`; **nothing changes them unattended**.

- `rsi`: **pull request**, 0 approvals, both checks
- `main`: **pull request**; only the **mirror job** writes
- Both trunks: **admin bypass**, no force-push rule
- `no trunk deletion`: both trunks, **no bypass**
- `stable tags`: **block delete and update**
- `stable tags`: **`v*-rsi.*`**, **`v*-hyprws.*`**
- `stable tags`: **excludes nightlies**

### Workflows and merge settings

**Only `rsi-*.yml` workflows stay enabled**; the rest expect upstream secrets and runners.
A sync can add an upstream workflow, which **arrives enabled**: `gh workflow disable` it, or adapt it as a [copy](#workflow-copies).
`upstream-ci-hosted.yml` lives **only on `contrib/ci-base`**, for `contrib/*` previews.

```bash
gh repo edit RSI-Software/rsicode \
  --enable-squash-merge --enable-rebase-merge=false --enable-merge-commit=false \
  --delete-branch-on-merge
gh api -X PATCH repos/RSI-Software/rsicode \
  -f squash_merge_commit_title=COMMIT_OR_PR_TITLE \
  -f squash_merge_commit_message=COMMIT_MESSAGES
```

T3 Connect **stays dark** unless every `T3CODE_RELAY_URL` and `T3CODE_CLERK_*` **repository variable** `rsi-release.yml` reads exists.

## Releases

`rsi-release.yml` **publishes a nightly** per green trunk landing, with a **scheduled fallback**, and **prunes old nightlies**; stable is never pruned.

`rsi-stable.yml` **cuts stable** after every run that [reaches Sync](#repeat-runs):

1. **Newest upstream stable** without a fork stable
2. **Fork nightly on exactly its commit**, newest first
3. **Dispatch** the release from the trunk
4. **File** an `rsi refold` issue, unless one is open

**Publishing creates the tag**, so a failed release retries on the next run.
No nightly on that commit means **no cut**: **recut** with `gh workflow run rsi-stable.yml`.
The trunk tip becomes the **next `.N`** of the newest upstream stable it contains.
The release gate takes an **older stable sha only with a fork nightly tag** on it.
A missing runner tool is a **workflow task**, never a reason to patch the build script.

**Semver sorts channels together**: `0.0.36-rsi-nightly.20260828.1208` sorts above `0.0.35-rsi.2`.
**Filter by shape first**: `-rsi-nightly.` or `-rsi.<n>`; older tags say `hyprws`.
