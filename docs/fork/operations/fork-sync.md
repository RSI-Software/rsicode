# Fork sync

> Runbook for `RSI-Software/rsicode`. Using T3 Code? See [docs/user](../user/).

The `rsi upstream sync` workflow **runs the sync**; a maintainer steps in to **unblock a run** or **set up the repository**.
The [`fork-sync`](../../../.agents/skills/fork-sync/SKILL.md) skill owns the **session**: start, resolve, tip work, hand-off.
This runbook owns the **land run** and the **repository** around it.

## Model

`scripts/fork-sync.ts` rebases `rsi` onto **one upstream release tag** per run.
A session **writes no trunk** or issue; only the land run, **in Actions**, moves `rsi`.

The **lease** is the `origin/rsi` sha the stack replays; the trunk push is **`--force-with-lease=rsi:<lease>`**.
The rebase **never merges** upstream and **never drops** a commit or a PR link; only a `fixup!` moves, beneath its owner.
A commit the **target already carries** is exempt: same patch, or every touched path equal.

Typecheck and tests miss a **dropped hook**, so the driver counts **marked lines per hook**; a tip commit's `Fork-Hook-Retired: domain/name` retires one.

The [report](../../../.agents/skills/fork-sync/SKILL.md#read-the-report) is the **only run authority**.

### Automatic resolution

The driver resolves what it can, then stops on **`manual`** seams.
There is **no "upstream superseded this" rule**: retirement is a traced verdict in [Fork delta](../internals/fork-delta.md).
**Rerere records nothing** for delete/modify; fix that with a driver rule or a pre-adopt commit on `rsi`.
Generated files **regenerate** per `REGENERATION_ROUTES`; a branch that changes a manifest **regenerates the lockfile** before pushing.

## The land run

A push to **`sync/resolution`** dispatches `rsi-upstream-sync.yml`.
The land run takes a **finished marker**, or rebases fresh; a partial marker or a stop **blocks**.
It carries trunk commits since the lease, runs candidate CI, pushes with the lease, then files the [decision issue](#decision-issue).

A marker's **tree is the lease's**, so a push runs trunk workflow files, never the candidate's.
An applied run **cuts the nightly** once `rsi CI` is green on the trunk tip.

### Candidate CI

The land run pushes the trunk directly, so **`sync/candidate` runs `rsi CI`** in place of a pull request.
Only **that green sha** reaches the trunk; on red, **`rsi` stays** and the report names each red job.
`candidateCi` owns **deadlines, reuse, and flake reruns**.

### Repeat runs

rsi-agent's [workflow heartbeat](https://github.com/RSI-Software/rsi/blob/main/apps/rsi-agent/docs/control-plane.md#workflow-heartbeats) **dispatches the sync every 15 min**; the workflow has **no `schedule`**.
Unchanged inputs reach the driver **once per UTC hour**.
A job that **settles without a push** counts as a change, so its retry follows within one dispatch.
`rerun: true` never skips:

```bash
gh workflow run rsi-upstream-sync.yml --ref rsi -f rerun=true
```

### Decision issue

A job decides every seam alone, so each **user-visible call** must outlive the attention issue.
The land run files the marker's decisions as **one `rsi sync landed <tag>` issue**; **a human closes it**, and an answer is a normal follow-up fix.

### Trial run

A trial **replays a past tag** through the tooling under test, on `trial/<name>/*` branches and state; it touches no live branch or issue.
Seed it from an `rsi`-era trunk, which carries `rsi-ci.yml`:

```bash
git push --force origin <old trunk>:refs/heads/trial/<name>/rsi
vp run fork:sync <tag> --land --trial <name>
```

Its candidate is **`release/trial/<name>/candidate`**, so an old trunk's CI runs on it.
The verdict skips **merge-tree and `CI`** (`ci.uncounted`); **delete its branches, candidate, and state** when done.

## Attention issue

Sync issues live in **Linear**: team RSI, **Triage**, `repo` label `RSI-Software/rsicode`.
GitHub holds only the **branches and CI**.

Every **red land run** rewrites **one standing issue**, titled `rsi sync blocked` or `rsi sync failed`; a clean run **closes it**.
A block, or a failure at `carry`, `hooks`, or `ci`, adds **`rsi:fork-sync`**, which starts the skill's [job](../../../.agents/skills/fork-sync/SKILL.md#job).
A missed delivery or recoverable failure **relabels once** per key.
An agent result of **blocked** waits for a different blocker or a human.
After addressing the cause, add **`rsi:fork-sync`** again or push a new marker.
A second miss needs a human.
Linear has **no automatic halt**: an `rsi:agent-halted` label **you add** stops every relabel.
The description's last, hidden line holds the **retry state**; without it, the driver **never labels** that key.

A bot run's **summary page** carries the report; the `Run the sync driver` step log prints it:

```bash
gh run view <run-id> --log-failed -R RSI-Software/rsicode   # failed steps only
```

## Failure handling

- Mirror fails: **check the app key**
- Mirror refused: **someone wrote `main`**
- Lease refused: **rerun**; it carries new commits
- Blocked or red: a **[session](../../../.agents/skills/fork-sync/SKILL.md)**
- **Never `--force`** the trunk or `main`
- **Never move** a published tag

## Workflow copies

Each `rsi-*.yml` copy of an upstream workflow, and each `.rsi-agent/workflows/` or `.rsi/workflows/` conversion of a `.macroscope/check-run-agents/` file, **pins** what it last matched: `# fork-mirror: <path>@<full sha>`.
Convert by rsi-agent's [conversion guide](https://github.com/RSI-Software/rsi/blob/main/apps/rsi-agent/docs/repo-workflows.md#convert-another-bots-definitions).

`fork:scan --mirror-pins` **fails a candidate** when a pinned file **changed upstream since its pin**, a copy or check agent lacks a pin, or a workflow `context:` file is gone.
**Adapt the copy**, or record a one-line no-change reason, in the commit that **moves the pin**.

## Repository setup

Each workflow's `on:` block **owns its triggers**.
GitHub settings below are **applied by hand**; nothing changes them unattended.

### Bot token

Each sync job **mints an hour-long `rsi-software-agent` token** from the `RSI_SYNC_APP_KEY` secret, in the `rsi-sync` environment **only `rsi` deploys** to.
Rulesets **let the app bypass** the PR rule, and only its push starts `rsi CI` on the candidate.
**Never widen** the job's `GITHUB_TOKEN`.

### Linear key

`RSI_SYNC_LINEAR_KEY`, in the **`rsi-sync` environment**, files and closes the sync issues.

- A **personal API key**, from an active full member
- **Never** an app's: rsi-agent ignores its labels
- Scope: **Read and Write**, team **RSI** only

A missing or refused key is a **reported publish error**; landings go on.

### Rulesets

- `rsi`: **pull request**, 0 approvals, **`CI` and `merge-tree`**
- `main`: **pull request**; only the **mirror job** writes
- Both trunks: **admin bypass**
- Both trunks: **no deletion**, no bypass
- `stable tags`: **no delete or update**

`stable tags` matches `v*-rsi.*` and `v*-hyprws.*`.

`CI` **fails unless every other job passed**, or `Changes` skipped it; `rsi-body.yml` is **advisory**.

### Workflows and merge settings

**Only `rsi-*.yml` workflows stay enabled**; a sync can add an upstream one, which **arrives enabled**: disable or [copy](#workflow-copies) it.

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

`rsi-release.yml` **publishes a nightly** per green trunk landing and prunes old nightlies; stable is never pruned.
`rsi-stable.yml` runs after each run that reaches Sync; it cuts the **newest upstream stable**, from the fork nightly on its commit, **unless it has a fork stable**.
A cut files an `rsi refold` issue in Linear, **unless one is open**.

- **Publishing creates the tag**; failures retry
- No nightly on that commit: **no cut**
- Recut the **tip**: `gh workflow run rsi-stable.yml`
- Missing runner tool: **fix the workflow**

**Semver sorts channels together**: `0.0.36-rsi-nightly.20260828.1208` sorts above `0.0.35-rsi.2`.
**Filter by shape first**: `-rsi-nightly.` or `-rsi.<n>`; older tags say `hyprws`.
