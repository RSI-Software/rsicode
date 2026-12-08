# Fork delta

Each fork domain: **why it exists**, its **traps**, when it **retires**, and the **upstream paths** it touches.
[Fork development](./fork-development.md) owns the discipline.

```bash
vp run fork:delta --check   # exit 1 on a missing or invalid trailer
vp run fork:scan            # every domain's rebase scan against upstream/main
```

## Rebase scans

Each domain's **Rebase scan** table lists the **upstream paths** its commits touch; `fork:scan` parses it.

- **Fails** on an **unlisted path** upstream also changed
- One **code span** in the Path cell is **one pattern**
- `*` stays inside a segment; `**` spans them
- **Blocks** every push, at the merge base
- On `sync/candidate`, it pins the **target tag**

## Tiers

| Tier     | Meaning                                  | On retirement                       |
| -------- | ---------------------------------------- | ----------------------------------- |
| `core`   | The domain does not work without it      | Deleted with the domain             |
| `qol`    | Polish; the domain works without it      | Reassess individually               |
| `bugfix` | A defect fix; note upstream reproduction | Dropped once upstream supersedes it |

A `bugfix` upstream reproduces is a **retire candidate**: drop it at the rebase after upstream's fix.
Every signalled commit gets **one retirement outcome** per rebase.
The **retire commit** records it; no ledger does.

## Trailers

| Trailer             | Values                  | Required on       |
| ------------------- | ----------------------- | ----------------- |
| `Fork-Domain`       | A `FORK_DOMAINS` value  | Every fork commit |
| `Fork-Tier`         | `core`, `qol`, `bugfix` | Every fork commit |
| `Fork-Upstreamable` | `yes`, `no`             | Every `bugfix`    |

`FORK_DOMAINS` lives in [`scripts/lib/fork-trailers.ts`](../../../scripts/lib/fork-trailers.ts).
`Fork-Upstreamable: yes` **tracks retirement only**; it never authorizes posting upstream; `AGENTS.fork.md` owns that rule.
A PR's squash trailers come from the **PR body's last paragraph**; a trailer **only on a branch commit** does not count.

## Carry cost

Each commit is **retired, reshaped, automated, or accepted**; no gate carries a numeric cap.
**Accept is never "as-is"**: fork code sits in **fork-only files**, and upstream files carry only **marked hook lines** the sync re-applies.

### Marking a hook

A statement takes a **trailing marker**: `// fork-hook: <domain>/<name>` or `/* fork-hook: … */`.
Multi-line JSX takes a **marker pair**: `{/* fork-hook: <domain>/<name> */}` and `{/* fork-hook-end */}`.
Markdown takes an **HTML comment pair**: `<!-- fork-hook: <domain>/<name> -->` and `<!-- fork-hook-end -->`; the guard does not parse it.

A hook is **exactly one construct**: one import, one call, one `const` from a single fork call, one JSX element, one fork-named property or spread, or one re-export.
A hook **never removes or modifies an upstream line**, not even to re-indent it.
`reapplyHooks` in `scripts/fork-sync.ts` accepts **only a pure insertion**; any other shape **stops every sync** touching the file, and the hook guard misses it.
Move such logic into a **`*.fork.ts` sibling** and leave one marked call.

A trailing marker **covers the whole statement** it closes.
`statementStartLine` in `scripts/lib/fork-hooks.ts` walks back from the marker; at the statement's own depth, the line above:

- **Continues** it inside an open bracket or literal
- **Stops** it ending in `;`, `{`, `,`, or `}`
- **Stops** it when blank or comment-only

The hook guard **refuses every added line** outside the span, so comment placement decides:

| Comment                   | Guard   |
| ------------------------- | ------- |
| Above the hook            | refuses |
| Between `=>` and the body | refuses |
| Inside the call arguments | accepts |

## Domains

A domain is **a reason the fork exists**, not a feature area.
Every domain **with commits on the stack** needs a section below, or `fork:scan` fails.

## browser-bookmarks

Upstream's browser has **no durable bookmarks**; the fork adds global and per-project ones.
They live **only in a client store**: no server contract, no IPC.

**Retires when** upstream ships durable bookmarks in both scopes, with equivalent address-field controls, consistent across windows.

### Rebase scan

| Path                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Why it matters                                     |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `apps/web/src/browserBookmarkStore.ts`, `apps/web/src/components/preview/PreviewBookmarkCard.tsx`, `apps/web/src/components/preview/PreviewBookmarkMenu.tsx`, `docs/fork/user/browser.md`                                                                                                                                                                                                                                                                 | Fork-only; a conflict means upstream took the path |
| `apps/web/src/browserBookmarkStore.test.ts`, `apps/web/src/browserHistoryStore.ts`, `apps/web/src/components/preview/PreviewBookmarkMenu.test.tsx`, `apps/web/src/components/preview/PreviewChromeRow.tsx`, `apps/web/src/components/preview/PreviewEmptyState.tsx`, `apps/web/src/components/preview/PreviewEmptyState.fork.test.tsx`, `apps/web/src/components/preview/PreviewView.tsx`, `apps/web/src/components/preview/PreviewView.browser.test.tsx` | Shared web surfaces                                |
| `README.md`, `docs/README.md`                                                                                                                                                                                                                                                                                                                                                                                                                             | Shared tooling, workflows, and docs                |

## github-issues

Upstream owns the **Issues page**, panel, links, and MCP tools; the fork adds **titled chat chips** and keeps **Linear reads** inside the hourly quota.

- `issues.summaryFork` **batches** Linear reads
- A **startup rewrite** fixes retired fork issue links

**Retires when** upstream ships titled chat chips backed by a **batched summary read**; link settings and agent instructions then move to `upstream-fixes` or go.

### Rebase scan

| Path                                                                                                                                                                                                                                                                                                                                                                                                                                 | Why it matters                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------- |
| `packages/contracts/src/clientRpcPermissions.ts`, `packages/contracts/src/environment.ts`, `packages/contracts/src/index.ts`, `packages/contracts/src/orchestrationV2.ts`, `packages/contracts/src/rpc.ts`, `packages/contracts/src/settings.ts`                                                                                                                                                                                     | Summary RPC, settings, link schemas |
| `apps/server/src/issue/IssueService.ts`, `apps/server/src/auth/RpcAuthorization.ts`, `apps/server/src/observability/RpcInstrumentation.ts`, `apps/server/src/environment/ServerEnvironment.ts`, `apps/server/src/mcp/McpHttpServer.ts`, `apps/server/src/server.ts`, `apps/server/src/ws.ts`, `apps/server/src/settingsSecrets.ts`                                                                                                   | Summary read, Linear key, wiring    |
| `apps/server/src/orchestration-v2/Orchestrator.ts`, `apps/server/src/orchestration-v2/ProjectionStore.ts`, `apps/server/src/orchestration-v2/legacy/LegacyV1ThreadImporter.ts`, `apps/server/src/orchestration-v2/testkit/OrchestratorScenario.ts`, `apps/server/src/orchestration-v2/testkit/ReplayRuntimeInstructions.ts`                                                                                                          | Thread links and instructions       |
| `packages/issue-tracker-linear/src/server/LinearApi.ts`, `packages/issue-tracker-linear/src/server/LinearIssueTracker.ts`, `packages/source-control-core/src/server/IssueTracker.ts`, `packages/source-control-core/src/server/IssueTrackerHost.ts`                                                                                                                                                                                  | Linear read cache and summaries     |
| `packages/provider-core/package.json`, `packages/provider-core/src/server/runtimeInstructions.ts`, `packages/provider-core/src/server/subagentProjection.ts`, `packages/shared/src/promptLinks.ts`                                                                                                                                                                                                                                   | Agent instructions, prompt links    |
| `apps/web/src/components/ChatMarkdown.tsx`, `apps/web/src/components/ChatView.tsx`, `apps/web/src/components/chat/TraitsPicker.tsx`, `apps/web/src/components/chat/useComposerSend.ts`, `apps/web/src/components/chat/useMultipleModelSend.ts`, `apps/web/src/components/chat/RightPanelSurfaceContent.tsx`, `apps/web/src/components/RightPanelTabs.tsx`, `apps/web/src/rightPanelStore.ts`, `apps/web/src/rightPanelStore.test.ts` | Chips, sends, right panel           |
| `apps/web/src/components/CommandPalette.tsx`, `apps/web/src/components/BranchToolbarBranchSelector.tsx`, `apps/web/src/components/sidebar/SidebarChrome.tsx`, `apps/web/src/components/sidebar/SidebarThreadRow.tsx`, `apps/web/src/composerDraftStore.test.ts`, `apps/web/src/reopenClosedView.ts`, `apps/web/src/threadRoutes.test.ts`, `apps/web/src/routeTree.gen.ts`, `apps/web/src/routes/_chat.issues.tsx`                    | Palette, sidebar, routes            |
| `apps/web/src/components/pullRequest/PullRequestDetailCrumbs.tsx`, `apps/web/src/components/pullRequest/PullRequestSummaryTab.tsx`, `apps/web/src/lib/openPullRequestLink.ts`                                                                                                                                                                                                                                                        | Link destinations                   |
| `apps/web/src/components/settings/SourceControlSettings.tsx`, `apps/web/src/components/settings/settingsSearch.ts`, `apps/web/src/components/settings/useAvailableSettingsSearchItems.ts`, `apps/desktop/src/settings/DesktopClientSettings.test.ts`                                                                                                                                                                                 | Link settings                       |
| `packages/client-runtime/package.json`, `packages/client-runtime/src/state/models.ts`, `packages/client-runtime/src/state/sharedSettings.ts`                                                                                                                                                                                                                                                                                         | Shared client state                 |
| `docs/user/source-control.md`                                                                                                                                                                                                                                                                                                                                                                                                        | User docs                           |

## thread-artifacts

Upstream cannot **keep agent-written documents** by their thread, at any host path, live as they change.

- T3 **never creates or deletes** the files
- **Empty `artifacts` is omitted** for stock clients
- **Only the server** sends `observe`; it never bumps `updatedAt`
- Watches **parent directories**, for rename-on-save
- HTML previews are **served raw**

**Retires when** a tagged upstream release links agent-written documents to threads and keeps them current.

### Rebase scan

| Path                                                                                                                                                                                                                                                                                                                                            | Why it matters                                     |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `packages/contracts/src/orchestrationV2.ts`, `packages/contracts/src/index.ts`, `packages/client-runtime/src/state/models.ts`                                                                                                                                                                                                                   | Command unions and thread shell field              |
| `apps/server/src/orchestration-v2/Orchestrator.ts`, `apps/server/src/orchestration-v2/ProjectionStore.ts`, `apps/server/src/orchestration-v2/testkit/OrchestratorScenario.ts`                                                                                                                                                                   | Dispatch and projection seams                      |
| `apps/server/src/server.ts`, `apps/server/src/mcp/McpHttpServer.ts`, `packages/provider-core/src/server/runtimeInstructions.ts`                                                                                                                                                                                                                 | Watcher layer, toolkit, instruction line           |
| `apps/web/src/rightPanelStore.ts`, `apps/web/src/rightPanelStore.test.ts`, `apps/web/src/components/RightPanelTabs.tsx`, `apps/web/src/components/chat/RightPanelSurfaceContent.tsx`, `apps/web/src/components/ChatView.tsx`, `apps/web/src/components/sidebar/SidebarThreadRow.tsx`, `apps/web/src/components/BranchToolbarBranchSelector.tsx` | Shared web surfaces                                |
| `packages/provider-core/src/server/RuntimeInstructions.fork.ts`, `apps/server/src/provider/agentContextOverhead.fork.ts`, `apps/server/src/provider/RuntimeInstructions.fork.test.ts`, `apps/server/src/orchestration-v2/testkit/ReplayRuntimeInstructions.fork.ts`, `apps/server/src/orchestration-v2/ConversationFork.fork.test.ts`           | Fork files shared with other domains               |
| `packages/contracts/src/threadArtifacts.fork.ts`, `apps/server/src/orchestration-v2/ThreadArtifacts.fork*.ts`, `apps/server/src/artifacts/**`, `apps/server/src/mcp/toolkits/artifacts/**`, `apps/web/src/components/threadArtifacts/**`, `docs/fork/user/thread-artifacts.md`                                                                  | Fork-only; a conflict means upstream took the path |

## custom-agents

Upstream **exposes models only**; the fork runs a provider's **custom agent** as the main thread.
The two `*AgentOptions.fork.ts` declare each provider's `agent` option.

- Claude: the **`--agent` launch argument**
- Codex: a **config layer** on thread start, resume
- A **change restarts** the provider session

**Retires when** upstream selects provider-native main-thread agents for Claude and Codex, persisted across new and resumed sessions.

### Rebase scan

| Path                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Why it matters                        |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `packages/contracts/src/model.ts`, `packages/shared/src/model.ts`, `packages/contracts/src/environmentHttp.ts`, `packages/contracts/src/providerRuntime.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Shared contracts and wire schemas     |
| `apps/server/src/provider/ClaudeProvider.ts`, `apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts`, `apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts`, `apps/server/src/provider/Drivers/CodexAgents.ts`, `apps/server/src/provider/CodexProvider.ts`, `apps/server/package.json`, `pnpm-lock.yaml`, `apps/server/src/checkpointing/CheckpointDiffQuery.test.ts`, `apps/server/src/project/ProjectSetupScriptRunner.test.ts`, `apps/server/src/provider/Drivers/CodexDriver.ts`, `apps/server/src/provider/ClaudeCapabilitiesProbe.test.ts`, `apps/web/src/keybindings.fork.test.ts`, `apps/web/src/uiStateStore.fork.test.ts`, `apps/server/src/serverRuntimeStartup.test.ts`, `apps/server/src/project/AgentSessionScanner.test.ts` | Shared server and orchestration seams |
| `apps/web/src/components/chat/ChatComposer.tsx`, `apps/web/src/components/ChatView.tsx`, `apps/web/src/rightPanelStore.ts`, `apps/web/src/components/chat/MessagesTimeline.tsx`, `apps/web/src/rightPanelStore.test.ts`, `apps/web/src/components/chat/composerProviderState.test.tsx`, `apps/web/src/connection/runtime.ts`, `apps/web/src/providerModels.ts`                                                                                                                                                                                                                                                                                                                                                                                              | Shared web surfaces                   |
| `packages/client-runtime/package.json`, `packages/client-runtime/src/state/orchestration.ts`, `packages/client-runtime/src/state/subagentRuntime.ts`, `packages/client-runtime/src/state/subagentRuntime.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Shared packages                       |
| `docs/user/providers-codex.md`, `docs/user/providers-claude.md`, `README.md`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Shared tooling, workflows, and docs   |

## markdown-editing

Upstream previews Markdown or shows its source; the fork adds **rich editing** that saves Markdown.

- A fork test **pins the `@milkdown/*` set**
- `@milkdown/react` **pulls in Vue**: never use it
- Editor imports **stay out of `FilePreviewPanel`**
- A lockfile repair: **derive it with `vp i`**

**Retires when** upstream ships rich Markdown editing with safe frontmatter and MDX boundaries, on the existing save path, with no editor bundle during ordinary browsing.

### Rebase scan

| Path                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Why it matters                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `apps/web/src/components/files/MarkdownRichEditor.tsx`, `apps/web/src/components/files/markdown-rich-editor.css`, `packages/shared/src/markdownStyledHtml.fork.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Fork-only; a conflict means upstream took the path |
| `apps/web/src/components/chat/ChatComposer.tsx`, `apps/web/src/components/files/fileSaveCoordinator.ts`, `apps/web/src/components/files/fileSaveSessions.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Shared web surfaces                                |
| `apps/web/src/components/files/FilePreviewPanel.tsx`, `apps/web/src/components/files/RichMarkdownPreviewBoundary.tsx`, `apps/web/src/components/files/RichMarkdownPreviewBoundary.fork.test.ts`, `apps/web/src/components/files/markdownPipeline.ts`, `apps/web/src/components/files/markdownPipeline.browser.test.ts`, `apps/web/src/components/files/markdownEditorPresentation.ts`, `apps/web/src/components/files/richMarkdownEditorLinks.ts`, `apps/web/src/components/files/richMarkdownEditorLinks.fork.test.ts`, `apps/web/src/components/files/markdownFrontmatter.ts`, `apps/web/src/components/files/markdownSerializerFixes.ts`, `apps/web/src/components/files/richMarkdownDependencies.fork.test.ts`, `apps/web/package.json`, `apps/web/src/components/ChatMarkdown.tsx`, `apps/web/src/components/files/FileMarkdownPreview.tsx`, `packages/shared/package.json` | Shared web surfaces                                |
| `docs/README.md`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Shared tooling, workflows, and docs                |
| `pnpm-lock.yaml`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Other shared paths                                 |

## fork-meta

The **fork's own docs, conventions, and tooling**, kept out of feature domains.
It owns the fork sections of `README.md` and `docs/README.md`, [`AGENTS.fork.md`](../../../AGENTS.fork.md) with its `fork-meta/agents-fork` pointer hook in `AGENTS.md`, the `docs/fork/` pages, `scripts/fork-*.ts`, `showreel/`, the `fork-sync` skill, and the `rsi-*` meta workflows.

- **Fork copy** lives in `fork-translations`
- Upstream catalogs **stay untouched**
- Upstream-mirrored `.rsi-agent/workflows/` are **pinned copies**
- Rebased-code workflows **scrub credentials**

See [workflow copies](../operations/fork-sync.md#workflow-copies).

**Retires** with the fork.

### Rebase scan

| Path                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Why it matters                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `packages/contracts/src/settings.test.ts`, `apps/web/src/components/ChatView.logic.test.ts`, `apps/web/src/components/Sidebar.logic.test.ts`                                                                                                                                                                                                                                                                                                                                                                                    | Shared contracts and wire schemas                                    |
| `apps/server/src/pullRequest/PullRequestService.test.ts`, `apps/server/src/serverRuntimeStartup.ts`, `apps/server/src/provider/ClaudeCapabilitiesProbe.test.ts`, `apps/server/src/project/RepositoryIdentityResolver.test.ts`, `apps/server/src/workspace/WorkspaceFileSystem.test.ts`, `packages/source-control-github/src/server/GitHubPullRequestApi.ts`, `apps/server/src/workspace/WorkspaceEntries.test.ts`, `apps/server/package.json`, `apps/server/src/usage/UsageService.ts`                                          | Shared server and orchestration seams                                |
| `apps/web/src/components/RightPanelTabs.test.tsx`, `apps/web/src/keybindings.test.ts`, `apps/web/src/rightPanelStore.test.ts`, `apps/web/src/uiStateStore.test.ts`, `apps/web/src/components/CommandPalette.tsx`, `apps/web/src/components/Sidebar.tsx`, `apps/web/src/routes/_chat.pull-requests.tsx`, `apps/web/src/routes/__root.tsx`, `apps/web/src/components/Sidebar.logic.ts`                                                                                                                                            | Shared web surfaces                                                  |
| `apps/desktop/src/preview/Manager.test.ts`, `apps/desktop/src/updates/DesktopUpdates.test.ts`, `apps/desktop/src/preview/Manager.ts`, `apps/desktop/src/app/DesktopEnvironment.test.ts`, `apps/desktop/src/app/DesktopEnvironment.ts`                                                                                                                                                                                                                                                                                           | Shared desktop and Electron seams                                    |
| `README.md`, `AGENTS.md`, `CLAUDE.md`, `docs/README.md`, `package.json`, `vite.config.ts`, `docs/internals/00_glossary.md`, `scripts/*.ts`, `.github/workflows/rsi-upstream-sync.yml`, `.github/pull_request_template.md`, `docs/operations/03_release.md`, `docs/operations/00_development.md`, `docs/user/source-control.md`, `docs/user/thread-sidebar.md`, `docs/user/keybindings.md`, `apps/web/src/index.css`, `apps/desktop/src/ssh/DesktopSshPasswordPrompts.test.ts`, `apps/desktop/src/updates/updatesTestHarness.ts` | Shared tooling, workflows, and docs                                  |
| `apps/server/src/provider/AgentContextBudget.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Exact context accounting for the existing fork footprint             |
| `pnpm-lock.yaml`, `third-party-licenses.config.json`                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Other shared paths                                                   |
| `apps/desktop/src/app/DesktopAppIdentity.ts`, `apps/desktop/src/app/DesktopClerk.test.ts`, `apps/desktop/src/app/DesktopConfig.ts`, `apps/desktop/src/ipc/methods/preview*.ts`, `apps/desktop/src/window/*.ts`, `apps/*/vite.config.ts`, `apps/web/src/components/ChatView.tsx`, `apps/web/src/hooks/useThreadActions.ts`, `apps/web/src/state/shell.ts`, `apps/web/src/state/issues.ts`, `apps/web/src/lucideOptimizer.test.ts`                                                                                                | Dev desktop and window seams                                         |
| `apps/web/src/i18n/translations/*.json`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Older commits' catalog keys; `fork-translations` now holds fork copy |
| `apps/web/src/i18n/initializeI18n.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Loads fork catalogs beside upstream's                                |

## device-auth

The fork's device grant and external MCP server are **retired**; older builds **left their tables** behind.
`ForkSchema.ts` **drops them**; its `Migrations.ts` hooks keep this tag but run the **fork schema pass for every domain**.

**Retires when** every install has run a build that drops the tables.

### Rebase scan

| Path                                                                                                                                             | Why it matters                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| `apps/server/src/persistence/Migrations.ts`, `apps/server/src/persistence/ForkSchema.ts`                                                         | Fork schema pass and hooks                                     |
| `apps/server/src/server.ts`, `apps/server/src/serverRuntimeStartup.ts`                                                                           | Retired route and startup commits, until a sync folds them out |
| `apps/server/src/mcp/OrchestratorMcpService.ts`, `apps/server/src/mcp/McpHttpServer.ts`, `apps/server/src/mcp/toolkits/orchestrator/handlers.ts` | Retired MCP commits, until a sync folds them out               |
| `packages/contracts/src/orchestratorMcp.ts`, `packages/contracts/src/orchestrationV2.ts`                                                         | Retired MCP contract commits, until a sync folds them out      |

## distribution

Upstream **releases ship upstream code** on runners the fork lacks; the fork builds and updates **RSI Code** itself.

- Fork names: **fork release versions only**
- Upstream tests **keep T3 Code's names**
- Agents **always hear RSI Code**
- Upstream workflows stay **untouched and disabled**
- `rsi-release.yml` **omits `queue: max`**
- Pre-RSI nightlies read a **`hyprws-nightly` bridge**
- **No T3 Connect** in fork builds
- **Background service** replaces the local switch
- Two shims **fold saved data** from old windows

**Retires** with the fork, or when upstream publishes builds the fork can ship unchanged.
The saved-data shims, `keybindings.fork.ts` and `draftBucketMigration.fork.ts`, go **a release after** the fold that dropped `multi-window`.

### Rebase scan

| Path                                                                                                                                                                                                                                                                                                                                                                      | Why it matters                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `apps/desktop/src/updates/updateChannels.fork.ts`                                                                                                                                                                                                                                                                                                                         | Fork-only; a conflict means upstream took the path |
| `packages/shared/src/forkVersion.ts`, `apps/web/src/versionSkew.fork.ts`, `apps/web/src/versionSkew.fork.test.ts`, `packages/shared/src/cliRelease.fork.test.ts`, `packages/ssh/src/tunnel.fork.test.ts`, `scripts/install.fork.test.ts`, `apps/server/src/cliHelpCopy.fork.ts`, `apps/server/src/cloud/servicePreflight.fork.ts`, `docs/fork/user/install-and-update.md` | Fork-only; a conflict means upstream took the path |
| `apps/web/src/versionSkew.ts`, `apps/server/src/cloud/servicePreflight.ts`, `apps/server/src/cli/install.ts`, `apps/server/src/binCli.ts`, `apps/server/src/startupAccess.ts`, `packages/shared/src/cliRelease.ts`, `packages/shared/src/cliRelease.test.ts`, `packages/ssh/src/tunnel.ts`, `packages/ssh/src/tunnel.test.ts`                                             | Shared server and orchestration seams              |
| `apps/desktop/src/updates/DesktopUpdates.fork.test.ts`, `apps/desktop/src/updates/DesktopUpdates.ts`, `apps/desktop/src/updates/updatesTestHarness.ts`                                                                                                                                                                                                                    | Shared desktop and Electron seams                  |
| `apps/desktop/src/app/DesktopApp.ts`, `apps/desktop/src/backend/DesktopLocalEnvironmentAuth.ts`, `apps/desktop/src/ipc/methods/window.ts`, `apps/desktop/src/ipc/DesktopIpcHandlers.ts`, `apps/desktop/src/main.ts`, `apps/desktop/src/preload.ts`, `apps/web/src/components/settings/ConnectionsSettings.tsx`, `packages/contracts/src/ipc.ts`, `knip.jsonc`             | Server mode: start, primary, bearer, setting row   |
| `apps/desktop/src/backend/DesktopHomeOwner.ts`                                                                                                                                                                                                                                                                                                                            | Server mode: home lock check                       |
| `.github/workflows/ci.yml`, `.github/workflows/release.yml`, `scripts/install.sh`, `scripts/resolve-nightly-release.ts`, `scripts/build-desktop-artifact.ts`, `scripts/build-desktop-artifact.test.ts`, `scripts/update-release-package-versions.ts`, `package.json`, `README.md`, `docs/README.md`, `docs/user/install.md`, `docs/user/updating.md`                      | Shared tooling, workflows, and docs                |
| `scripts/lib/brand-assets.fork.ts`, `apps/web/src/components/RsiCodeLogo.fork.tsx`, `assets/rsi/**`                                                                                                                                                                                                                                                                       | Fork-only; a conflict means upstream took the path |
| `scripts/lib/brand-assets.ts`, `scripts/export-brand-icons.ts`, `apps/web/src/components/T3Wordmark.tsx`, `apps/web/src/components/sidebar/SidebarChrome.tsx`, `apps/web/src/components/ui/standalone-page.tsx`                                                                                                                                                           | Brand icon and wordmark hooks                      |
| `apps/server/src/keybindings.fork.ts`, `apps/web/src/draftBucketMigration.fork.ts`                                                                                                                                                                                                                                                                                        | Fork-only; a conflict means upstream took the path |
| `apps/server/src/keybindings.ts`, `apps/web/src/composerDraftStore.ts`                                                                                                                                                                                                                                                                                                    | Saved-data shim hooks                              |
| `apps/server/src/cloud/pinnedRuntime.test.ts`                                                                                                                                                                                                                                                                                                                             | Authenticated release test fixture                 |

## workspace-files

Agents write artifacts into **ignored or shared scratch**; upstream hides gitignored paths with no way to show them.

- A **client-local preference** reveals them
- It **never changes ignore rules**
- File-read **containment holds**
- Mobile keeps it in **one fork module**

**Retires when** upstream reveals ignored paths on demand and safely reads trusted artifact links shared across worktrees.

### Rebase scan

| Path                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Why it matters                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `packages/contracts/src/project.ts`, `packages/contracts/src/settings.ts`, `packages/contracts/src/settings.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                    | Shared contracts and wire schemas                           |
| `apps/server/src/workspace/WorkspaceEntries.ts`, `apps/server/src/vcs/GitVcsDriver.ts`, `apps/server/src/workspace/WorkspaceFileSystem.ts`, `apps/server/src/server.ts`, `apps/server/src/workspace/WorkspaceEntries.test.ts`                                                                                                                                                                                                                                                                                                                           | Shared server and orchestration seams                       |
| `apps/web/src/components/files/FileBrowserPanel.tsx`, `apps/web/src/components/settings/SettingsPanels.tsx`, `apps/web/src/components/files/projectFilesQueryState.ts`, `apps/web/src/components/settings/settingsSearch.ts`                                                                                                                                                                                                                                                                                                                            | Shared web surfaces                                         |
| `apps/desktop/src/settings/DesktopClientSettings.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Shared desktop and Electron seams                           |
| `apps/web/src/components/files/useDirectoryEntries.ts`, `apps/mobile/src/features/files/useFileTreeEntries.ts`, `apps/mobile/vite.config.ts`                                                                                                                                                                                                                                                                                                                                                                                                            | Directory requests, visibility invalidation, and test setup |
| `apps/mobile/src/features/files/ignoredWorkspaceFileListing.ts`, `apps/mobile/src/features/files/ignoredWorkspaceFileListing.fork.test.ts`, `apps/mobile/src/features/files/ThreadFilesRouteScreen*.tsx`, `apps/mobile/src/features/files/thread-file-navigator-pane.tsx`, `apps/mobile/src/features/files/FileTreeBrowser.tsx`, `apps/mobile/src/features/files/fileTree.ts`, `apps/mobile/src/features/files/fileTree.fork.test.ts`, `apps/mobile/src/features/settings/SettingsRouteScreen.tsx`, `apps/mobile/src/persistence/mobile-preferences.ts` | Shared mobile surfaces                                      |
| `README.md`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Shared tooling, workflows, and docs                         |

## thread-ordering

Upstream's `activeOrderKey` **has no groups**; the fork groups active threads and returns them to automatic order.

- Groups live **server-side** in `fork_thread_groups`
- **Collapsed state** stays per client
- Groups need the **`threadGroupsFork` capability**
- Upstream clients **never call** the fork RPCs

**Retires when** upstream ships named server-side thread groups agents can edit, plus a return to automatic order.

### Rebase scan

| Path                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Why it matters                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `packages/contracts/src/environmentHttp.ts`, `packages/contracts/src/rpc.ts`, `packages/contracts/src/environment.ts`, `packages/contracts/src/clientRpcPermissions.ts`, `packages/contracts/src/orchestratorMcp.ts`, `packages/contracts/src/index.ts`                                                                                                                                                                                                                                                                    | Shared contracts and wire schemas           |
| `apps/server/src/orchestration-v2/ThreadGroupTitles.ts`, `apps/server/src/orchestration-v2/http.ts`, `apps/server/src/server.ts`, `apps/server/src/auth/RpcAuthorization.ts`, `apps/server/src/environment/ServerEnvironment.ts`, `apps/server/src/observability/RpcInstrumentation.ts`, `apps/server/src/persistence/ForkSchema.ts`                                                                                                                                                                                       | Shared server and orchestration seams       |
| `apps/server/src/mcp/McpHttpServer.ts`, `apps/server/src/mcp/OrchestratorMcpService.ts`, `apps/server/src/mcp/toolkits/orchestrator/handlers.ts`, `apps/server/src/mcp/toolkits/project/handlers.ts`, `apps/server/src/mcp/toolkits/project/tools.ts`                                                                                                                                                                                                                                                                      | Group toolkit and launch `group` hooks      |
| `apps/web/src/components/Sidebar.drag.ts`, `apps/web/src/components/Sidebar.logic.ts`, `apps/web/src/components/Sidebar.logic.test.ts`, `apps/web/src/components/Sidebar.logic.fork.test.ts`, `apps/web/src/components/Sidebar.tsx`, `apps/web/src/components/SidebarThreadGroup.tsx`, `apps/web/src/components/SidebarRenameInput.tsx`, `apps/web/src/state/threadGroups.ts`, `apps/web/src/uiStateStore.ts`, `apps/web/src/uiStateStore.test.ts`, `apps/web/src/connection/runtime.ts`, `apps/web/src/routes/__root.tsx` | Shared web surfaces                         |
| `packages/client-runtime/src/state/threadGroups.ts`, `packages/client-runtime/src/state/threadGroupTitleHttp.ts`, `packages/client-runtime/package.json`, `packages/client-runtime/src/rpc/client.ts`                                                                                                                                                                                                                                                                                                                      | Shared packages                             |
| `apps/server/src/provider/AgentContextBudget.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Registration of fork group-tool definitions |
| `docs/user/thread-sidebar.md`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Shared tooling, workflows, and docs         |

## thread-fork

Upstream forks **only from an assistant message**; the fork adds **Fork thread** to the thread menus.
It dispatches upstream's `thread.fork` from `latest_stable`; `decideForkExecution` picks **native or portable**.

**Retires when** a tagged upstream release ships a thread-level fork entry in the thread menu.

### Rebase scan

| Path                                                                                                                                                                             | Why it matters                                  |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `apps/web/src/state/threadFork.fork.ts`, `apps/web/src/components/threadActionMenu.logic.fork.ts`, `apps/web/src/components/threadActionMenu.logic.ts`                           | Command and menu state                          |
| `apps/web/src/hooks/useThreadActionMenu.ts`, `apps/web/src/hooks/useThreadActionMenu.fork.ts`, `apps/web/src/components/Sidebar.tsx`, `apps/web/src/contextMenuFallback.fork.ts` | Shared web surfaces                             |
| `apps/server/src/orchestration-v2/CommandPolicy.ts`, `apps/server/src/orchestration-v2/Orchestrator.ts`                                                                          | Upstream fork policy and `latest_stable` source |

## upstream-fixes

Fixes that **belong to no domain**, at the stack bottom so each **drops alone**.

- **One upstream-native commit** per fix
- `bugfix`, **`Fork-Upstreamable: yes`**
- **Branched from `upstream/main`**; no fork dependencies
- **No helpers** shared across fixes

### Terminal focus contract

Three fixes **share one contract**; a rebase that drops one **re-checks the other two**:

- **Jump, previous/next, palette** keys leave a terminal
- Other keys **stay in the terminal**
- Thread navigation **lands in the composer**
- Terminal focus **only on explicit request**
- **Return and close** land in the composer
- The focused pane shows a **static ring**

Proof: `ThreadTerminalDrawer.test.ts`, `ChatView.logic.test.ts`, and a **Chrome pass**.

### MCP thread work

`/mcp` thread reads add **`work`**: background work and native subagent turns that run status misses.
`until=work` **waits for that work** and refuses a `runId`; a pinned `runId` wait keeps its run outcome.
Thread waits also **return once input is needed**.

### Retirement condition

**Per commit**: upstream ships the fix, and the next rebase drops it.
The domain retires **when empty**.

### Rebase scan

| Path                                  | Why it matters                                                                                                         |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `native/libghostty-vt/VERSION`        | Moved: rebuild `ghostty-sprite.wasm` with `apps/web/scripts/build-libghostty-wasm.sh`                                  |
| `apps/server/src/cloud/selfUpdate.ts` | Launcher repoint runs after the handoff is accepted; retire once a client update repoints `install.sh`'s `t3` upstream |
| `apps/server/src/cli/update.ts`       | `repointLauncher` and its ownership rule are reused, not copied                                                        |
| `**`                                  | Other shared paths                                                                                                     |

## worktrunk-hooks

Upstream **calls Git directly**; the fork runs a project's `.config/wt.toml` hooks on **create and remove**, as `wt switch --create` does.

- `worktrunk` stays out of upstream fields: `defaultThreadEnvModeFork` carries it
- A **gitdir marker** holds the mode, not thread state
- Without `wt` or `wt.toml`, it **degrades to `worktree`**
- Worktree **paths stay T3 Code's**
- Setup **runs once**, from either config
- A future column uses **`ForkSchema.ts`**

**Retires when** upstream worktree lifecycle exposes create and remove hooks a project can bind commands to.

### Rebase scan

| Path                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Why it matters                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| `apps/server/src/worktrunk/**`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Fork-only; a conflict means upstream took the path |
| `packages/contracts/src/environment.ts`, `packages/contracts/src/orchestrationV2.ts`, `packages/contracts/src/settings.ts`, `packages/contracts/src/settings.test.ts`, `packages/contracts/src/git.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Shared contracts and wire schemas                  |
| `apps/server/src/provider/Drivers/AntigravityDriver.ts`, `apps/server/src/serverSettings.ts`, `apps/server/src/orchestration-v2/ProjectStore.ts`, `apps/server/src/orchestration-v2/ThreadLaunchService.ts`, `apps/server/src/ws.ts`, `apps/server/src/server.ts`, `apps/server/src/git/GitWorkflowService.ts`, `apps/server/src/git/GitManager.ts`, `apps/server/src/git/GitManager.test.ts`, `apps/server/src/terminal/Manager.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Shared server and orchestration seams              |
| `apps/web/src/hooks/useHandleNewThread.ts`, `apps/web/src/components/BranchToolbar.logic.ts`, `apps/web/src/components/BranchToolbarEnvModeSelector.tsx`, `apps/web/src/components/BranchToolbarBranchSelector.tsx`, `apps/web/src/components/BranchToolbar.tsx`, `apps/web/src/components/ChatView.tsx`, `apps/web/src/components/ChatView.logic.ts`, `apps/web/src/composerDraftStore.ts`, `apps/web/src/lib/chatThreadActions.ts`, `apps/web/src/components/settings/SettingsPanels.tsx`, `apps/web/src/components/settings/settingsSearch.ts`, `apps/web/src/components/settings/settingsSearch.test.ts`, `apps/web/src/components/settings/ProjectSettingsPanel.tsx`, `apps/web/src/components/GitActionsControl.tsx`, `apps/web/src/components/settings/SettingInheritance.tsx`, `apps/web/src/components/settings/scopedSettings.ts`, `apps/web/src/components/settings/scopedSettings.test.ts` | Shared web surfaces                                |
| `apps/mobile/src/features/threads/new-task-flow-provider.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Shared mobile surfaces                             |
| `packages/shared/src/threadEnvMode.fork.ts`, `packages/shared/src/serverSettings.ts`, `packages/shared/src/projectSettings.ts`, `packages/shared/src/projectSettings.test.ts`, `packages/shared/package.json`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Shared packages                                    |

## delegated-rounds

Upstream cannot give a finished delegated child **a new round**; the fork **continues the same child** across rounds with `continueTaskId`, keeping its context.

- Each round **reopens the turn item**
- **Archiving the child releases** it
- Policy is **one instruction bullet**
- Tool descriptions **stay upstream**

**Retires when** upstream delivers a follow-up to a finished child as its own result, with status, parent wake, and cancel (`pingdotgg/t3code#15004`, `pingdotgg/t3code#13490`).
Retention and release stay fork scope until upstream keeps one task across rounds.

### Rebase scan

| Path                                                                                                                                                                  | Why it matters                                     |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `apps/server/src/orchestration-v2/delegatedRounds.fork.ts`, `packages/provider-core/src/server/T3OrchestrationInstructions.fork.ts`                                   | Fork-only; a conflict means upstream took the path |
| `apps/server/src/orchestration-v2/Orchestrator.ts`, `apps/server/src/mcp/OrchestratorMcpService.ts`, `packages/provider-core/src/server/orchestrationInstructions.ts` | Shared server and orchestration seams              |
| `packages/contracts/src/orchestrationV2.ts`, `packages/contracts/src/orchestratorMcp.ts`                                                                              | Shared contracts and wire schemas                  |

## voice-input

Upstream has **no configurable remote transcription**; the fork adds an **OpenAI-compatible remote model** and speaker ducking.

- **One more model** on upstream `SpeechService`
- Stock servers read **`fork/remote` as default**
- Its settings stay in the **`fork-voice-input` secret**
- `CloudSpeechProvider` stays **untouched**
- **Mobile is upstream-owned** and still uses it
- The host needs **upstream local speech support**
- Restore **waits for an in-flight duck**, or speakers stay low

**Retires when** upstream supports a configurable OpenAI-compatible transcription service; ducking stays until upstream lowers speakers while recording.

### Rebase scan

| Path                                                      | Why it matters             |
| --------------------------------------------------------- | -------------------------- |
| `apps/server/src/speech/SpeechService.ts`                 | Wrapped service shape      |
| `apps/server/src/server.ts`                               | Layer wrap and route mount |
| `apps/web/src/speech/browserPcmCapture.ts`                | Ducking start and stop     |
| `apps/web/src/components/settings/VoiceSettingsPanel.tsx` | Fork settings sections     |
| `packages/contracts/src/index.ts`                         | Fork contract export       |
| `packages/contracts/src/environment.ts`                   | Custom service capability  |
| `apps/server/src/environment/ServerEnvironment.ts`        | Capability advertised      |
| `packages/client-runtime/src/rpc/index.ts`                | Settings HTTP export       |
| `packages/contracts/src/ipc.ts`                           | Speaker bridge contract    |
| `apps/desktop/src/main.ts`                                | Desktop ducking lifetime   |
| `apps/desktop/src/app/DesktopApp.ts`                      | Await speaker restoration  |
| `apps/desktop/src/preload.ts`                             | Speaker control bridge     |
| `apps/desktop/src/ipc/DesktopIpcHandlers.ts`              | Speaker control handlers   |

## colleague-collab

Upstream guests need **approval per message**, over T3 Connect, for 24 hours; the fork shares threads with **colleagues' own servers**, saves them, and opens **team projects**.
Code says **collaborator**; the subject prefix, tables, and this domain id **keep `colleague`**.
[Collaborator sharing](../user/collaborator-sharing.md) owns the behavior.

**Access:**

- `canRead` is the **one read gate**
- It passes a **hand share** or **team access**
- Team: a **saved colleague**, a **team project**
- **Hand shares win**; team threads are `approve`
- `guardRpc` **allows a closed RPC set**
- HTTP: tickets, shared reads, **signed assets only**
- Media needs a **linked artifact**, or a visible agent reply that **embeds it** by its exact **canonical path**, whole or from the root
- **No `filesystem:read`**, ever
- **Only the server** sets `context.collaboratorFork`
- Frames **recheck committed rows** before they leave

**Saving:**

- **Every save** needs an **invite token**
- A token **binds to one machine**
- `add-machine` **probes**: the only invite-free save
- A save **never widens** the calling session's grant
- `person_id` is **never proof**
- A **removal record** refuses later saves
- **Only a removal or lapse** drops a machine
- A plain 401 or 403, a 500, or silence **drops nothing**
- A 401 or 403 marked `removed`, from an address that answers as that machine, drops it after a recheck under the lock
- Drop and revoke run in **one uninterruptible step**

**Drafts and agents:**

- Drafts are **in memory only**: text and labels
- Team viewers see **who types, never drafts**
- Mentions stay **out of provider text**
- Agent sends need a **run the user drove**
- The `agent` claim can **only lower** the author

Colleague machines **never route** work: `useOwnEnvironmentFork`, `useOwnCandidatesFork`.

### Retirement condition

Each feature retires **on its own**, once a tagged upstream release covers it:

| Feature                     | Upstream ships                               |
| --------------------------- | -------------------------------------------- |
| Thread sharing, quiet turns | guests **sending unapproved**, no T3 Connect |
| Saved colleagues            | a saved **peer server**                      |
| Team projects               | a peer reading a **whole project**           |
| Offline queue               | sends to a **disconnected peer**             |
| Agent reads                 | agents reading a **peer's threads**          |

The other four ride the **collaborator grant**: retiring sharing first means **rebuilding them on guests** or retiring them too.

A stock server honours a collaborator session's **read and operate scopes**, with **no expiry**, so **revoke first**, on the fork build:

1. **Remove** every saved colleague in Settings
2. **Revoke** every `colleague:` session
3. **Revoke** every unspent collaborator link
4. **Delete** the fork modules and hooks
5. **Regenerate** the web catalogs

```bash
t3 auth session list          # 2: each session whose subject starts colleague:
t3 auth session revoke <id>
t3 auth pairing list          # 3: each link labelled Collaborator or Colleague
t3 auth pairing revoke <id>
vp run fork:i18n --write      # 5: drops the fork's copy keys
```

Fork tables then go **inert**, and stored fork fields need **no migration**: upstream decoding drops them.

### Rebase scan

| Path                                                                                                                                                                                                                                                                                                                                                                                                                    | Why it matters                                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server/src/ws.ts`                                                                                                                                                                                                                                                                                                                                                                                                 | Handler wrapper and RPC guard                                                                                                               |
| `apps/server/src/auth/RpcAuthorization.ts`, `apps/server/src/observability/RpcInstrumentation.ts`, `packages/contracts/src/clientRpcPermissions.ts`                                                                                                                                                                                                                                                                     | Scopes and spans for the share RPCs                                                                                                         |
| `apps/server/src/orchestration-v2/http.ts`                                                                                                                                                                                                                                                                                                                                                                              | HTTP thread guards                                                                                                                          |
| `apps/server/src/http.ts`                                                                                                                                                                                                                                                                                                                                                                                               | Two raw routes refuse a collaborator                                                                                                        |
| `apps/server/src/auth/http.ts`, `apps/server/src/speech/stream.ts`, `packages/contracts/src/environmentHttp.ts`                                                                                                                                                                                                                                                                                                         | HTTP allowlist and media refusal                                                                                                            |
| `apps/server/src/auth/utils.ts`                                                                                                                                                                                                                                                                                                                                                                                         | Forwarded client address                                                                                                                    |
| `apps/server/src/auth/EnvironmentAuth.ts`, `apps/server/src/auth/SessionStore.ts`                                                                                                                                                                                                                                                                                                                                       | Collaborator session lifetime                                                                                                               |
| `packages/contracts/src/orchestrationV2.ts`, `packages/contracts/src/composerContext.ts`, `packages/client-runtime/src/state/models.ts`, `packages/client-runtime/src/userMessage.ts`                                                                                                                                                                                                                                   | Shell access and message author                                                                                                             |
| `packages/contracts/src/environment.ts`, `apps/server/src/environment/ServerEnvironment.ts`, `packages/client-runtime/src/rpc/client.ts`                                                                                                                                                                                                                                                                                | Capability and message stream                                                                                                               |
| `apps/web/src/components/ChatView.tsx`                                                                                                                                                                                                                                                                                                                                                                                  | Collaborator chat state, composer, waiting messages, typing, no-copy notice                                                                 |
| `apps/web/src/components/chat/ChatComposer.tsx`, `apps/web/src/components/chat/useComposerSend.ts`                                                                                                                                                                                                                                                                                                                      | Send menu; an offline queue takes the submit first; a shared thread's send skips the inbox veto                                             |
| `apps/server/src/server.ts`, `apps/server/src/persistence/ForkSchema.ts`                                                                                                                                                                                                                                                                                                                                                | Layer, routes, and tables                                                                                                                   |
| `packages/contracts/src/project.ts`, `packages/contracts/src/orchestrationProject.ts`, `packages/contracts/src/applicationEvent.ts`                                                                                                                                                                                                                                                                                     | Team-project mark on client and agent update, event, and project                                                                            |
| `apps/server/src/orchestration-v2/ProjectCommands.ts`, `apps/server/src/orchestration-v2/ProjectStore.ts`, `apps/server/src/project/ProjectService.ts`, `apps/server/src/project/ProjectMutation.ts`                                                                                                                                                                                                                    | Team-project mark: mutation, plan, projection, reads                                                                                        |
| `packages/contracts/src/settings.ts`, `apps/server/src/mcp/toolkits/project/handlers.ts`                                                                                                                                                                                                                                                                                                                                | Team mark takes sharing rights, by client or agent                                                                                          |
| `apps/web/src/hooks/useProjectGroupUpdate.ts`, `apps/web/src/components/settings/ProjectSettingsPanel.tsx`, `apps/web/src/components/CommandPalette.tsx`, `packages/client-runtime/src/operations/commands.ts`                                                                                                                                                                                                          | Team switch, palette toggle, and client update                                                                                              |
| `apps/web/src/components/CommandPaletteThreadActions.tsx`                                                                                                                                                                                                                                                                                                                                                               | Fork to my machine icon in the palette                                                                                                      |
| `packages/contracts/src/rpc.ts`, `packages/contracts/src/index.ts`                                                                                                                                                                                                                                                                                                                                                      | RPC group; team-project helper export                                                                                                       |
| `apps/web/src/components/desktop/DesktopWebLinkCoordinator.tsx`                                                                                                                                                                                                                                                                                                                                                         | Collaborator link branch: prompt, pair, open thread                                                                                         |
| `apps/web/src/components/settings/AddEnvironmentDialog.tsx`                                                                                                                                                                                                                                                                                                                                                             | A collaborator link takes the link branch once its code is whole                                                                            |
| `apps/web/src/routes/pair.tsx`                                                                                                                                                                                                                                                                                                                                                                                          | Browser landing: open in app or continue                                                                                                    |
| `apps/web/src/components/PermissionUpdateNotice.ts`                                                                                                                                                                                                                                                                                                                                                                     | No re-pair nag for a share link's session                                                                                                   |
| `apps/web/src/components/Sidebar.tsx`, `apps/web/src/components/sidebar/SidebarThreadRow.tsx`, `apps/web/src/components/threadActionMenu.logic.ts`, `apps/web/src/hooks/useThreadActionMenu.ts`                                                                                                                                                                                                                         | Thread menu entry; host-only row controls hidden; team-project chooser mark; Requested card                                                 |
| `apps/web/src/hooks/useThreadActionMenu.test.ts`                                                                                                                                                                                                                                                                                                                                                                        | Mocks the share module the menu imports                                                                                                     |
| `apps/web/src/components/settings/ArchivedThreadsPanel.tsx`                                                                                                                                                                                                                                                                                                                                                             | Archived rows read-only for a collaborator                                                                                                  |
| `apps/web/src/components/chat/ThreadDetailsPanel.tsx`, `apps/web/src/components/chat/threadDetailsItems*.ts`                                                                                                                                                                                                                                                                                                            | Collaborators section and its show toggle; host-only rows hidden from a collaborator, who keeps artifacts                                   |
| `apps/web/src/components/chat/ThreadAutomationsPanel.tsx`                                                                                                                                                                                                                                                                                                                                                               | Automations query only for a host session                                                                                                   |
| `apps/web/src/components/chat/TimelineUserMessageRow.tsx`                                                                                                                                                                                                                                                                                                                                                               | "Sent by the host" under a message; the host's name above theirs; no rewind or automations query for a collaborator                         |
| `apps/web/src/components/chat/TimelineRowParts.tsx`                                                                                                                                                                                                                                                                                                                                                                     | The host's message heading names the host on a collaborator's copy                                                                          |
| `apps/server/src/orchestration-v2/ProviderEventIngestor.ts`, `apps/web/src/components/chat/TimelineAssistantRows.tsx`                                                                                                                                                                                                                                                                                                   | Quiet turn: the reply's mark and its muted row                                                                                              |
| `apps/web/src/components/chat/QueuedRunsControl.tsx`, `packages/client-runtime/src/state/threadWorkflows.ts`                                                                                                                                                                                                                                                                                                            | "Sent by the host" on a queued message; a collaborator's own words there, which the host cannot rewrite; read-only queue for a collaborator |
| `apps/web/src/routes/__root.tsx`                                                                                                                                                                                                                                                                                                                                                                                        | Dialog host, message notices, colleague sync                                                                                                |
| `apps/web/src/components/settings/ConnectionsSettings.tsx`, `apps/web/src/components/settings/settingsSearch.ts`                                                                                                                                                                                                                                                                                                        | Colleagues section and its search entry                                                                                                     |
| `apps/web/src/components/chat/TimelineWorkEntryRow.tsx`                                                                                                                                                                                                                                                                                                                                                                 | "Open original" on a forked thread's notice                                                                                                 |
| `packages/client-runtime/package.json`, `packages/client-runtime/src/state/colleagueThreadRead.fork.ts`                                                                                                                                                                                                                                                                                                                 | Fork-only history read the web dialog imports                                                                                               |
| `apps/server/integration/wireTransferBenchmark.integration.test.ts`                                                                                                                                                                                                                                                                                                                                                     | Reuses the fork WS test harness for the benchmark                                                                                           |
| `apps/web/src/components/BranchToolbar.tsx`, `apps/web/src/components/BranchToolbarEnvironmentSelector.tsx`, `apps/web/src/components/settings/SavedEnvironmentRows.tsx`                                                                                                                                                                                                                                                | Colleague avatars in environment rows; rename starts with the machine's name                                                                |
| `apps/server/src/wsRpcHandlers.fork.ts`, `apps/server/src/wsRpcHandlers.fork-test-harness.ts`, `packages/contracts/src/rpc.fork.ts`, `apps/web/src/components/threadActionMenu.logic.fork.ts`                                                                                                                                                                                                                           | Fork files shared with other domains                                                                                                        |
| `apps/server/src/mcp/McpHttpServer.ts`, `evals/mcp-tool-use/run.ts`                                                                                                                                                                                                                                                                                                                                                     | Colleague thread tools: registration and evals                                                                                              |
| `evals/package.json`, `evals/README.md`                                                                                                                                                                                                                                                                                                                                                                                 | Quiet-turn eval script and its index row                                                                                                    |
| `apps/web/src/i18n/translations/*.json`                                                                                                                                                                                                                                                                                                                                                                                 | Older commits' catalog keys; `fork-translations` now holds fork copy                                                                        |
| `README.md`                                                                                                                                                                                                                                                                                                                                                                                                             | Collaborator sharing showcase                                                                                                               |
| `apps/server/src/collaborator/**`, `apps/server/src/auth/forwardedAddress.fork.ts`, `apps/web/src/components/collaborator/**`, `packages/contracts/src/collaborator.fork.ts`, `packages/contracts/src/colleagueThreads.fork.ts`, `apps/server/src/mcp/toolkits/colleague/**`, `packages/contracts/src/teamProject.fork.ts`, `packages/client-runtime/src/userMessage.fork.ts`, `docs/fork/user/collaborator-sharing.md` | Fork-only; a conflict means upstream took the path                                                                                          |
| `apps/web/src/state/session.ts`                                                                                                                                                                                                                                                                                                                                                                                         | Inbox veto on operate                                                                                                                       |
| `apps/web/src/components/settings/LoadBalancingSettings.tsx`, `apps/web/src/components/settings/PullRequestRoutingSettings.tsx`, `apps/web/src/components/chat/useDraftEnvironmentRouting.ts`, `apps/web/src/hooks/useAddProjectTargets.ts`                                                                                                                                                                             | Only my machines balance load and share PRs                                                                                                 |
| `apps/web/src/assets/assetUrls.ts`                                                                                                                                                                                                                                                                                                                                                                                      | Chat media skips the file-read block                                                                                                        |
| `packages/client-runtime/src/state/assets.ts`                                                                                                                                                                                                                                                                                                                                                                           | A flag lets the host decide chat media                                                                                                      |

## citation-annotations

Upstream **leaves cited passages unmarked** in the transcript; the fork marks them with numbered, editable comments.

- Highlights add **no markdown DOM**
- Edits **rewrite the composer draft**
- Repaints run **once per frame**, never continuously

**Retires when** upstream keeps cited passages marked in the transcript, with each comment readable and editable there.

### Rebase scan

| Path                                                                                                                                          | Why it matters                                                      |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `apps/web/src/components/chat/MessagesTimeline.tsx`                                                                                           | Overlay mount beside the selection toolbar                          |
| `apps/web/src/components/chat/useQueuedRunEdit.ts`                                                                                            | Re-exports the queued-edit store for draft target                   |
| `apps/web/src/lib/assistantTextSelection.ts`, `packages/shared/src/assistantCitations.ts`                                                     | Range resolution and citation format                                |
| `apps/web/src/components/chat/AssistantCitationCommentEditor.tsx`, `apps/web/src/components/chat/AssistantCitationChip.tsx`                   | Reused editor; chip attribute the numbers count                     |
| `apps/web/src/components/chat/AssistantCitationAnnotations.fork.tsx`, `apps/web/src/components/chat/assistantCitationAnnotationModel.fork.ts` | Fork-only; a conflict means upstream took the path                  |
| `apps/web/src/components/collaborator/CollaboratorChat.fork.tsx`                                                                              | `useCollaboratorCitationsFork`: others' drafts and waiting messages |

## pr-watch-step

`rsi pr watch` must wake by **T3 Code's rule**, which upstream runs **only inside the server**.
Hidden **`t3 pr-watch-step`** runs one pass, JSON in and out, through `evaluatePullRequestWatch` and `changeLines` **unchanged**.

- The caller **keeps `next`** between passes
- `exhausted`: deliver, then **drop `next`**

**Retires when** upstream exposes the PR watch evaluator to callers outside the server.

### Rebase scan

| Path                                                                                                                                           | Why it matters                                     |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `apps/server/src/cli/prWatch.fork.ts`                                                                                                          | Fork-only; a conflict means upstream took the path |
| `apps/server/src/binCli.ts`                                                                                                                    | Command registration hooks                         |
| `apps/server/src/orchestration-v2/Orchestrator.ts`                                                                                             | Start watch the command's `startWatch` mirrors     |
| `apps/server/src/orchestration-v2/pullRequestWatch.ts`, `packages/contracts/src/pullRequest.ts`, `packages/contracts/src/threadPullRequest.ts` | Evaluator, `changeLines` export hook, wire shapes  |

## Adding a domain

A new domain needs a section like those above and a **`FORK_DOMAINS` entry**.
Answer:

1. What does **upstream not do**, as behavior?
2. What would upstream **ship to delete it**?
3. Which **upstream paths** does it touch?

"Many files across unrelated systems" is **probably a bugfix** under `upstream-fixes`.
Keep its code **in its own files**; see [Extracting a domain](./fork-development.md#extracting-a-domain).
