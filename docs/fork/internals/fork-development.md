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
- Fork **fields and capabilities are optional**
- An **absent capability** means unsupported
- **No fork event type** on an upstream-decoded stream
- Fork literals go in a **`...Fork` sibling key**

`scripts/upstream-client-compat.fork.test.ts` **decodes fork payloads** with the upstream contracts.

## Trunk

`rsi` is the **single trunk**: every domain in one rebased stack.
**Domains are not branches**: a commit declares one with `Fork-Domain`.

With an `upstream` remote, **`gh` defaults to `pingdotgg/t3code`**; install pins the fork, else run `gh repo set-default RSI-Software/rsicode`.

Base on **`origin/rsi`**, or **`upstream/main`** for work with no fork dependency; that keeps it removable, never a route upstream.
Each sync **force-pushes `origin/rsi`**, so local `rsi` cannot fast-forward; reset it in the canonical checkout, with `rsi` checked out:

```bash
git fetch origin rsi && git reset --hard origin/rsi
```

### Stack order

**Superseded-upstream first**, fork-specific last:

1. `upstream-fixes`: **generic fixes**, no product domain
2. `fork-meta`: docs and tooling
3. Product domains, **commits contiguous**

New commits **land on top**; a sync moves only a `fixup!`, beneath its owner.

### Extracting a domain

Contiguous, **one-domain commits** with new code in its own files cherry-pick cleanly:

```bash
git switch -c extract/github-issues upstream/main
git cherry-pick $(node scripts/fork-delta.ts --domain github-issues --shas)
```

A conflict means the domain **shares code with another**: resolve it there, and record the seam in that domain's rebase scan.

### Landing

Land onto `rsi` **by squash**, through a PR or `wt merge rsi`; a merge commit **breaks the stack**.
`gh pr merge --squash` takes `--body`, so **end the PR body with trailers**.

A squash lists each member under **`Squashes:`**, as one `- <sha> <subject>` line plus every PR reference it carried; the rebase scan reads them, so a refold **keeps every link**.

## Upstream citations

A **live cross-repo reference posts a backlink** on the upstream thread the moment it is created; nothing withdraws it.
A bare `#N` means **upstream** when the fork lacks that number.

**Gate every body before publishing** with `vp run fork:upstream-refs <file>`.
`rsi-body.yml` re-checks PR bodies only **after** the backlink fired, and never sees titles, issues, or comments: the local run is the **real gate**.

## Commit discipline

A seam commit carries **one small intent**; the intent re-derives the resolution.

- **One concern** per conventional commit
- **Refactors apart** from behavior changes
- **No drive-by** formatting, renames, or bumps
- **Upstream vocabulary**; new terms for new ideas
- **Tests beside behavior**, so a resolution checks

Fork-only paths need **no granularity curation**.

### Fold to stay tight

**Fold ahead commits to one PR-sized intent each**: a seam then conflicts once per replay, not once per commit.
Fold commits that **share one owning intent or cancel each other's upstream hunks**, never only because they share a domain.
[`fork-fold`](../../../.agents/skills/fork-fold/SKILL.md) runs it inside a sync session.

`fork:ci` refuses an upstream line **deleted then restored**, and a `fixup!` that **misses its owner**: both pass at the tip but block the next sync.

### Fork tests

Fork tests go in **`<name>.fork.test.ts`** (`.fork.browser.test.tsx` for browser tests); an append to an upstream test conflicts on every upstream append.

An inconvenient test is **not divergence**.
**Genuine divergence** is a sibling declaration, never an edit, skip, or comment-out of the upstream assertion:

```ts
import { forkSupersedes } from "../../../../../scripts/lib/fork-supersedes.ts";

forkSupersedes({
  upstream: "<upstream path> > <test name>",
  reason: "<why fork behavior differs>",
  commit: "<fork-commit-sha>",
});
```

`fork:scan` judges each declaration and flags one **upstream now matches**; **retire by deleting** the declaration and its sibling case together.

### Extend an upstream export

An upstream export **stays where upstream declares it**; re-declaring it drops every later upstream edit.
**Import it into a fork-owned sibling**, compose there, and export under a fork-owned name.
