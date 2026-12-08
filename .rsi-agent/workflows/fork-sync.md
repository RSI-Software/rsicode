---
name: Fork sync
on: [issue-label]
context: [.agents/skills/fork-sync/SKILL.md]
needs: [checkout, push]
outputs: { branch: sync/resolution }
trust: { bots: ["github-actions[bot]"] }
timeout: 45
---

# Fork sync resolution

This issue is the **`rsi` sync attention issue**, from a red land run, or an **`rsi refold` issue** after a stable cut.
Its title names the step and tag; its body, the details.

The **`fork-sync` skill owns every step and rule**: follow its procedure and its Job section.
**Partial progress is safe** on `sync/resolution`: hand off before the budget ends.
