# RSI Code fork rules

This checkout is `RSI-Software/rsicode`.
RSI Code (`rsicode`) is RSI's fork of T3 Code, not another app: T3 names, tools, and docs here mean RSI Code too.
These rules override `AGENTS.md`, which stays byte-identical to upstream apart from one marked pointer hook.
[Fork development](docs/fork/internals/fork-development.md) and [Fork delta](docs/fork/internals/fork-delta.md) own the detailed procedures and domain boundaries.

**Every change must satisfy all three priorities:**

- Limit sync conflicts: **isolate fork code**
- Easy retirement: **separable implementations**
- Maintainability: **simple across many syncs**

Judge each design by: **How hard is the next sync? How cleanly can we remove this? What must we keep maintaining?**
Correctness and client compatibility remain the baseline.

**Fork rules:**

- `main`: **mirrors `upstream/main`**, no fork commits
- Base: **freshly fetched `origin/rsi`**
- Topology: **rebase onto release tags**; never merge
- Every commit: **`Fork-Domain`, `Fork-Tier`**
- Bugfixes: **also `Fork-Upstreamable`**, `yes` or `no`
- PR gate: **`vp run fork:ci --body <file>`** before every PR
- Non-trivial PR: **load `second-opinion`** first
- Desktop: **one window**, as upstream
- Upstream citations: **code spans** or fences
- Fork citations: **full `owner/repo#N` form**

Rebase targets are **stable or nightly tags**, never an untagged commit; never base on stale local `rsi`.
Upstream edits stay **narrow extension hooks**; `fork:ci` **overrides the upstream restriction** on repo-wide checks.

**Colleagues are people, not machines.**
You pair with a person; their environments are **theirs, never yours**.
Upstream has no colleagues, so a synced list that reads raw atoms **shows theirs**; make it mine:

- Lists and pickers: **`useEnvironments()`**
- Project pickers: **`useProjects().filter(useMineFork())`**
- Outside a render: **`isMineFork`**
- Raw atoms: **`myEnvironmentPresentationsFork`**
- Full configs: **`myServerConfigsAtomFork`**
- **Shared threads** only: `useWithColleaguesFork`

**Fork copy:** web keys live in `apps/web/src/i18n/fork-translations`; run `vp run fork:i18n --write`, never `i18n:generate` in `apps/web`.

**PRs:** the RSI `pr` skill decides who opens and watches PRs; it overrides AGENTS.md Pull requests.

**Mobile:** we ship no mobile build; skip `apps/mobile` in the surface walk.
Fork server and contract changes must stay usable from the stock upstream app, which simply lacks fork features.

**Dev data:** default to a fresh `.t3` (`--no-seed`) with fixture projects on scratch repos, plus copied settings and secrets except `cloud-*`.
Worktree dev servers give Claude and Codex agents **only your sign-in**, no MCP servers: see [Development](docs/operations/00_development.md#running-dev-servers).
Use real projects and threads only when the task needs them, such as reproducing or debugging a real-data issue; this overrides Test data in `AGENTS.md`.
GitHub captures, in issues and PRs, always come from fixture data.
Pick each test thread's model before sending; never inherit the default.
Use `Replay (dev)` unless the task needs a real agent session; then Claude Haiku or Sonnet, or Codex Luna or Terra.

**Nothing is posted upstream.**
Reads of `pingdotgg/t3code` are allowed; no PR, issue, comment, review, or reaction.
Only the human may lift this rule; it holds until at least 2026-11-27 and may be permanent.
`Fork-Upstreamable` tracks retirement only; it never authorizes contributing.

**Browser checks:** verify with a browser or Electron autonomously **only** when a skill or method provides a path that does not interfere with the user's windows or Hyprland workspaces.
Use the available isolated verification paths.
