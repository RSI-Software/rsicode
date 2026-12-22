---
name: Fork sync
on: [sync-job]
context: [.agents/skills/fork-sync/SKILL.md, AGENTS.fork.md]
needs: [checkout, push]
outputs: { branch: sync/resolution }
timeout: 45
---

# Fork sync resolution

This Linear issue is the **`rsi sync` issue** of a red land run, or an **`rsi refold` issue** after a stable cut.

The **`fork-sync` skill owns every step and rule**: follow its procedure and its Job section.
**Partial progress is safe** on `sync/resolution`: hand off before the budget ends.
