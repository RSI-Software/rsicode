# Fork development

> How `RSI-Software/rsicode` changes stay **cheap to sync and easy to retire**.

[`AGENTS.fork.md`](../../../AGENTS.fork.md) owns the **fork rules**.
[Fork delta](./fork-delta.md) owns each **domain**; [Fork sync](../operations/fork-sync.md) owns the **sync**.

## Before adding to the fork

Run **`vp run fork:scan --no-typecheck`**, and prefer **one adapter boundary** over scattered edits.

The fork **never adds**:

- A **second window** or window kinds
- A **desktop-only copy** of the web app
- **Workspace policy** inside T3 Code
- **Removal** of remote, web, or the upstream app
- **Rewrites** for fork flavour

## Wire compatibility

The **stock upstream app** must keep working against a fork server:

- A **scoped ref resolves** in every mode
- A **project ID** is never globally unique, never local
- Fork **fields are optional**; upstream drops them
- Fork **capabilities are optional** flags
- An **absent capability** means unsupported
- **No fork event type** on an upstream-decoded stream
- **No fork literal** in an upstream slot
- A **`...Fork` sibling key** holds fork literals

`scripts/upstream-client-compat.fork.test.ts` **decodes fork payloads** with the upstream contracts.

## Repository model

| Remote     | Repository             | Purpose                       |
| ---------- | ---------------------- | ----------------------------- |
| `upstream` | `pingdotgg/t3code`     | Canonical history, fetch only |
| `origin`   | `RSI-Software/rsicode` | Fork branches, published      |

`rsi` is the **single trunk**: every domain in one rebased stack.
**Domains are not branches**: a commit declares one with `Fork-Domain`.

With `upstream` present, `gh` picks `pingdotgg/t3code`; install **pins the default to the fork** (`scripts/fork-gh-default.ts`).
Install skipped? Run **`gh repo set-default RSI-Software/rsicode`** once per checkout.

### Branch bases

```bash
git fetch origin rsi
wt switch --create <branch> --base origin/rsi      # fork-specific work
wt switch --create <branch> --base upstream/main   # no fork dependencies
```

An `upstream/main` base keeps a commit **removable**, never a route upstream.
**Base on the fetched ref**: each sync **force-pushes** `origin/rsi`, and worktree setup **refuses a HEAD** no remote-tracking ref contains.
Local `rsi` cannot fast-forward after a land run; **reset it** in the canonical checkout, with `rsi` checked out, then rerun whatever refused:

```bash
git fetch origin rsi && git reset --hard origin/rsi
```

### Stack order

**Superseded-upstream first**, fork-specific last:

1. `upstream-fixes`: **generic fixes**, no product domain
2. `fork-meta`: docs and tooling
3. Product domains, **commits contiguous**

New commits **land on top**; a sync moves only a `fixup!`, beneath its owner.
**Reorder only on a clean stack**; publish with a lease.

A squash lists each member under **`Squashes:`**: one `- <sha> <subject>` line plus **every PR reference** it carried.
The rebase scan reads them as **replay counterparts**, so a refold **keeps every link**, bare `(#N)` included.

### Extracting a domain

```bash
git switch -c extract/github-issues upstream/main
git cherry-pick $(node scripts/fork-delta.ts --domain github-issues --shas)
```

A conflict means the domain **shares code with another**: resolve it there, and record the seam in that domain's rebase scan.
This holds only with **one domain per commit**, new code **in its own files**, and **contiguous commits**.

### Landing

Land onto `rsi` **by squash**; a merge commit breaks the stack and voids a sync's lease.

- A **pull request** when one is open or due
- **`wt merge rsi`** for an explicit local landing
- **Direct to `rsi`** for `fork-meta` chores
- **Never** raw `git merge`

`gh pr merge --squash` defaults to the commit messages; pass **`--body` with the PR body**, so **end the body with trailers**.
[Required checks](../operations/fork-sync.md#required-checks) gate the merge.

## Upstream citations

A **live cross-repo reference posts a backlink** on the upstream thread, the moment the item is created; nothing withdraws it.

- Inline upstream item: a **code span**
- Pasted upstream survey: **one fenced block**
- Fork item: **full** `RSI-Software/rsicode#108`
- Bare `#108`: **upstream** when the fork lacks it

**Gate every body before publishing** with `vp run fork:upstream-refs <file>`, or `vp run fork:ci --body <file>`.
`rsi-body.yml` re-runs it on PR bodies as a **backstop**: it only reports a backlink that already fired.

The guard **masks fences, code spans, and HTML comments**, and errs toward a finding:

- A **bare number**: fork numbers are unknown offline
- **Link text**, though GitHub links only the URL
- **Indented code** and **quoted fences**

CI **never sees** titles, issue bodies, comments, or PRs off `rsi` and `release/**`; for those, the local run is the **only gate**.

## Commit discipline

A seam commit carries **one small intent**; the intent re-derives the resolution.

- **One concern** per conventional commit
- **Refactors apart** from behavior changes
- **No drive-by** formatting, renames, or bumps
- **Prefer** upstream extension points
- **Upstream vocabulary**; new terms for new ideas
- **Tests beside behavior**, so a resolution checks
- **`vp i --frozen-lockfile`**; bumps in their own commit

Fork-only paths need **no granularity curation**.

### Fold to stay tight

**Fold ahead commits to one PR-sized intent each**: a seam then conflicts once per replay, not once per commit.
Fold commits that **share one owning intent or cancel each other's upstream hunks**, never only because they share a domain.
The [`fork-fold`](../../../.agents/skills/fork-fold/SKILL.md) skill runs it **inside a sync session**.

`fork:ci` refuses two shapes that pass at the tip but **block the next sync**:

- An upstream line **deleted, then restored**
- A `fixup!` that **misses its owner**

[`fork:stale-delete`](../../../scripts/lib/fork-stale-delete.ts) and [`fork:fixup-fold`](../../../scripts/fork-fixup-fold.ts) own them.

### Fork tests live in fork-owned files

Fork tests go in **`<name>.fork.test.ts`**, never appended upstream, where every upstream append would conflict.
A browser test **keeps its infix**: `<name>.fork.browser.test.tsx`, so the browser project still runs it.
`scripts/lib/fork-additive-gate.ts` judges against the target tree:

- A fork commit **only appends** to an upstream test
- A **dropped line** in the replay is a finding
- An **opener the target has** is no fork block

### Diverging from an upstream expectation

An inconvenient test is **not divergence**.
**Genuine divergence** is a sibling declaration, never an edit to the upstream assertion:

```ts
// In the sibling, never in the upstream file:
import { forkSupersedes } from "../../../../../scripts/lib/fork-supersedes.ts";

forkSupersedes({
  upstream: "<upstream path> > <test name>",
  reason: "<why fork behavior differs>",
  commit: "<fork-commit-sha>",
});
```

The import is a **typed no-op**; `fork:scan` reads the declaration as text.
**Never `it.skip`**, comment out, or edit in place: the assertion vanishes unnoticed.

`fork:scan` judges each declaration:

- A **missing field** fails the scan
- A **test the target lacks** fails it
- An **undeclared contradicting sibling**: finding
- A **declared upstream case**: superseded
- An **upstream case matching the fork**: retire

**Retire by deleting** the declaration and its sibling case together.

### Extend an upstream export, do not replace it

An upstream export **stays where upstream declares it**; re-declaring it drops every later upstream edit.
**Import it into a fork-owned sibling**, compose there, and export under a fork-owned name.
