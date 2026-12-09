---
name: fork-fold
description: Fold the RSI-Software/rsicode ahead commits to one PR-sized intent each: list the stack, write a plan, replay it, prove it, hand it off through the fork-sync marker. Use inside a fork-sync session after a green run, or when fork-sync points here.
---

# Fork fold

Fold ahead commits by the [fold rule](../../../docs/fork/internals/fork-development.md#fold-to-stay-tight).
The agent picks the folds; `scripts/fork-fold.ts` only lists, applies, and proves.
It never writes `rsi`: the fold lands through the [fork-sync](../fork-sync/SKILL.md) marker.
`fixup!` commits are not this skill's: `fork:sync` folds them at the next rebase.

## Run

In the fork-sync kept worktree, after a green `vp run fork:sync <tag>`:

```bash
vp run fork:fold list --base <tag> --head HEAD
vp run fork:fold apply ../fold.tsv --base <tag> --head HEAD
vp run fork:fold prove --base <tag> HEAD <tip>
git checkout --detach <tip>
```

1. List: **domains, files**, stack positions
2. Plan: **`../fold.tsv`**; see [plan](#plan)
3. Apply: **prints `<tip>`**; moves no ref
4. Prove: **`<old>`** is the unfolded `HEAD`
5. Move: **detach** the kept worktree at `<tip>`
6. **Rerun** the sync, then **[hand off][handoff]**

[handoff]: ../fork-sync/SKILL.md#hand-off

The fold is **tree-equal**, so it needs no retest and the move changes nothing on disk.
`apply` stops only on **upstream-owned conflicts**; resolve in the worktree it names and rerun the same command.
**An apply stop or failed proof moves nothing**: hand off the unfolded marker.

For JSON, run `node scripts/fork-fold.ts list --json`; `vp run` prints a banner first.

## Plan

One line per output commit: member shas, tab-separated, in stack order.

```text
# a comment
9e2656daeb	4f7a0802b5	fix(fork): optional subject override
25bf181b2a	RSI-Software/rsicode#395
3e2627b692	Fork-Domain: voice-input
```

- Coverage: **every ahead commit**, exactly once
- Order: **line order** is the new stack order
- One bare member: message **kept verbatim**
- Fold: **lead prose**, merged trailers
- A `RSI-Software/rsicode#N` field: **backfills a link**
- A `Fork-Domain:` field: **sets the domain**
- Mixed-domain line: **needs `Fork-Domain`**

A fix folds with its retire commit.
A partial plan is fine: each sync tightens the stack further.
