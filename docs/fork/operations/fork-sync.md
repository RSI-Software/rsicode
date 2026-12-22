# Fork sync

> Runbook for `RSI-Software/rsicode`. Using T3 Code? See [docs/user](../user/).

The `rsi upstream sync` workflow **runs the sync**; a maintainer steps in to **unblock a run** or **set up the repository**.
The [`fork-sync`](../../../.agents/skills/fork-sync/SKILL.md) skill owns the **session**: start, resolve, tip work, hand-off.
This runbook owns the **land run** and the **repository** around it.

## Model

`scripts/fork-sync.ts` rebases `rsi` onto **one upstream release tag** per run.
A session **writes no trunk**; only the land run, **in Actions**, moves `rsi`.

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

A push to **`sync/resolution`** or `rsi` dispatches `rsi-upstream-sync.yml`; a marker push sets `rerun`.
The land run takes a **finished marker**, or rebases fresh; a partial marker or a stop **blocks**.
It carries trunk commits since the lease, runs candidate CI, pushes with the lease, then [reports](#report-and-issues).

A marker's **tree is the lease's**, so a push runs trunk workflow files, never the candidate's.
An applied run **cuts the nightly** once `rsi CI` is green on the trunk tip.

### Candidate CI

The land run pushes the trunk directly, so **`sync/candidate` runs `rsi CI`** in place of a pull request.
Only **that green sha** reaches the trunk; on red, **`rsi` stays** and the report names each red job.
`candidateCi` owns **deadlines, reuse, and flake reruns**.

### Repeat runs

rsi-agent's [workflow heartbeat](https://github.com/RSI-Software/rsi/blob/main/apps/rsi-agent/docs/control-plane.md#workflow-heartbeats) **dispatches the sync every 15 min**; the workflow has **no `schedule`**.
Unchanged inputs reach the driver **once per UTC hour**, or **once per 6 hours** after a block or a local `fork:ci` refusal.
`rerun: true` never skips:

```bash
gh workflow run rsi-upstream-sync.yml --ref rsi -f rerun=true
```

A run whose report never uploaded **counts as no run**: the next dispatch tries again.

### Trial run

A trial **replays a past tag** through the tooling under test, on `trial/<name>/*` branches and state; it touches no live branch and **uploads no report**.
Seed it from an `rsi`-era trunk, which carries `rsi-ci.yml`:

```bash
git push --force origin <old trunk>:refs/heads/trial/<name>/rsi
vp run fork:sync <tag> --land --trial <name>
```

Its candidate is **`release/trial/<name>/candidate`**, so an old trunk's CI runs on it.
The verdict skips **merge-tree and `CI`** (`ci.uncounted`); **delete its branches, candidate, and state** when done.

## Report and issues

The sync **holds no issue access**.
Each driver run that ends by itself uploads one **`fork-sync-report`** artifact, a caught crash included.
[rsibot](https://github.com/RSI-Software/rsi/blob/main/products/rsibot/service/docs/control-plane.md#fork-sync) reads it when the run ends, and owns the **Linear issues** in team RSI:

- Red: **one standing issue**, rewritten each run
- Clean: that issue **closes**
- Decisions: **one issue** per landing, closed by hand
- Stable cut: **one refold issue**; a landing closes it

A block, or a failure at `carry`, `hooks` or `ci`, **starts the skill's [job](../../../.agents/skills/fork-sync/SKILL.md#job) by itself**; no label does.
The report's `failure.key` names **the same failure**: each key gets **one job and one retry**.
A job that ends **blocked**, or a second miss, **waits for a human**: fix the cause, then push a marker or [rerun](#repeat-runs).

A killed driver or a failed setup step **leaves no report**, so no issue changes: read the red run.
A cut whose **Refold job** is red asked for nothing: [fold in a session][fold].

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

Each `rsi-*.yml` copy of an upstream workflow, and each `.rsi-agent/workflows/` or `.rsi/workflows/` conversion of a `.macroscope/check-run-agents/` file, **pins** each upstream file it copies, one line per file: `# fork-mirror: <path>@<full sha>`.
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

### Rulesets

- `rsi`: **pull request**, 0 approvals, **`CI` and `merge-tree`**
- `main`: **pull request**; only the **mirror job** writes
- Both trunks: **admin bypass**
- Both trunks: **no deletion**, no bypass
- `stable tags`: **no delete or update**

`stable tags` matches `v*-rsi.*` and `v*-hyprws.*`.

`CI` **fails unless every other job passed**, or `Changes` skipped it; a trunk push skips server tests its PR passed on the **same tree**; `rsi-body.yml` is **advisory**.

### Workflows and merge settings

**Only `rsi-*.yml` workflows stay enabled**; a sync can add an upstream one, which **arrives enabled**.
The sync report **lists each new one**: disable or [copy](#workflow-copies) it.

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
A cut names its tag in that run's [report](#report-and-issues), which **asks for the refold**.

- **Publishing creates the tag**; failures retry
- No nightly on that commit: **no cut**
- Recut the **tip**: `gh workflow run rsi-stable.yml`
  - No report, so **no refold issue**
  - Want the fold? **[Fold in a session][fold]**
- Missing runner tool: **fix the workflow**

[fold]: ../../../.agents/skills/fork-sync/SKILL.md#fold

**Semver sorts channels together**: `0.0.36-rsi-nightly.20260828.1208` sorts above `0.0.35-rsi.2`.
**Filter by shape first**: `-rsi-nightly.` or `-rsi.<n>`; older tags say `hyprws`.
