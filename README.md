<p align="center">
  <img src="./assets/rsi/prod/icon-192.png" width="80" height="80" alt="RSI Code logo" />
</p>

<h1 align="center">RSI Code</h1>

<p align="center">RSI's unofficial fork of <a href="https://github.com/pingdotgg/t3code">T3 Code</a>.</p>

<p align="center">
  <a href="https://github.com/RSI-Software/rsicode/releases/latest"><strong>Download</strong></a> ·
  <a href="https://github.com/RSI-Software/rsicode/releases">Nightly</a> ·
  <a href="./docs/fork/user/install-and-update.md">Docs</a> ·
  <a href="https://github.com/pingdotgg/t3code">Upstream</a>
</p>

https://github.com/user-attachments/assets/98ab22f8-54da-48d6-a767-2df00a473dc4

I hate reading agent yap in a terminal.
T3 Code fixes that.
Love it.

Then I wanted my team in the same thread.
Now a colleague joins from their own app, and their messages run on my agents with their name on them.
We see each other type, and the agent knows who said what.
No T3 Connect, just a link.

## Install RSI Code

RSI Code runs on **Linux x64**, plus a **Windows x64** desktop app.

| Build   | Download                                      |
| ------- | --------------------------------------------- |
| Linux   | [`rsicode-x86_64.AppImage`][appimage]         |
| Windows | [`rsicode-<version>-x64.exe`][latest]         |
| Nightly | [`rsicode-nightly-x86_64.AppImage`][releases] |

[appimage]: https://github.com/RSI-Software/rsicode/releases/latest/download/rsicode-x86_64.AppImage
[latest]: https://github.com/RSI-Software/rsicode/releases/latest
[releases]: https://github.com/RSI-Software/rsicode/releases

The command line installs `rsicode` on Linux and runs it as a background service:

```bash
curl -fsSL https://raw.githubusercontent.com/RSI-Software/rsicode/rsi/scripts/install.sh | sh
rsicode service install
```

It runs **beside stock T3 Code**; for nightly, pipe to `T3CODE_CHANNEL=nightly sh`.
[Install and update](docs/fork/user/install-and-update.md) covers **your data, updates, and channels**.

## What the fork adds

| Adds                                      | Why I wanted it                          |
| ----------------------------------------- | ---------------------------------------- |
| [Colleague sharing][collaborator-sharing] | My team in one thread                    |
| [Cited passages][citation-annotations]    | See who quoted what                      |
| [Thread group extras][thread-ordering]    | Drag to group; AI group names            |
| [Fork a thread][thread-fork]              | Try another path with its context        |
| [Delegated rounds][delegated-rounds]      | One child keeps its context              |
| [Custom agents][custom-agents]            | My own agent runs the thread             |
| [Thread artifacts][thread-artifacts]      | Plans and trackers beside the thread     |
| [Issue chips][github-issues]              | Issue links read as titles               |
| [Rich Markdown][markdown-editing]         | Edit docs as docs                        |
| [Workspace files][workspace-files]        | See agent files Git ignores              |
| [Browser bookmarks][browser]              | My pages, one tab away                   |
| [Worktrunk worktrees][worktrunk-hooks]    | My `wt` hooks run, like the CLI          |
| [Remote voice][voice-input]               | Dictate with any OpenAI-compatible model |
| [PR watch step][pr-watch-step]            | `rsi pr watch` wakes like T3             |
| [Thread watch][thread-watch]              | Pinged when any thread ends a turn       |
| [Linux builds][install-and-update]        | Nightly AppImage of all this             |
| [Upstream fixes][upstream-fixes]          | Bugs I couldn't wait on                  |

[collaborator-sharing]: docs/fork/user/collaborator-sharing.md
[citation-annotations]: docs/fork/internals/fork-delta.md#citation-annotations
[thread-ordering]: docs/fork/user/thread-groups.md
[thread-fork]: docs/fork/internals/fork-delta.md#thread-fork
[delegated-rounds]: docs/fork/internals/fork-delta.md#delegated-rounds
[custom-agents]: docs/fork/internals/fork-delta.md#custom-agents
[thread-artifacts]: docs/fork/user/thread-artifacts.md
[github-issues]: docs/fork/internals/fork-delta.md#github-issues
[markdown-editing]: docs/fork/user/markdown-editing.md
[workspace-files]: docs/fork/user/workspace-files.md
[browser]: docs/fork/user/browser.md
[worktrunk-hooks]: docs/fork/internals/fork-delta.md#worktrunk-hooks
[voice-input]: docs/fork/internals/fork-delta.md#voice-input
[pr-watch-step]: docs/fork/internals/fork-delta.md#pr-watch-step
[thread-watch]: docs/fork/internals/fork-delta.md#thread-watch
[install-and-update]: docs/fork/user/install-and-update.md
[upstream-fixes]: docs/fork/internals/fork-delta.md#upstream-fixes

**Change the fork** with [Fork development](docs/fork/internals/fork-development.md); **sync it** with [Fork sync](docs/fork/operations/fork-sync.md).

---

> [!NOTE]
> **Below is upstream T3 Code's README, unchanged.**
> RSI Code carries it verbatim, so rebases onto [upstream](https://github.com/pingdotgg/t3code) stay easy.
> RSI Code is unofficial and not affiliated with T3 Tools, Inc.

---

<p align="center">
  <a href="https://t3.codes">
    <img src="./assets/prod/t3-black-web-icon-192x192.png" width="80" height="80" alt="T3 Code logo" />
  </a>
</p>

<h1 align="center">T3 Code</h1>

<p align="center">The open-source control plane for coding agents.</p>

<p align="center">
  <a href="https://t3.codes/download"><strong>Download</strong></a> ·
  <a href="https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824">iOS</a> ·
  <a href="https://play.google.com/store/apps/details?id=com.t3tools.t3code">Android</a> ·
  <a href="https://app.t3.codes">Web</a> ·
  <a href="./docs/user/README.md">Docs</a> ·
  <a href="https://discord.gg/jn4EGJjrvv">Discord</a>
</p>

<p align="center">
  <a href="https://t3.codes">
    <img src="./.github/readme/hero.webp" width="100%" alt="T3 Code on desktop with a finished Claude thread, next to the phone app asking to approve a command from Codex" />
  </a>
</p>

T3 Code runs the coding agents on your machine and gives them one fast interface. Start a thread at your desk, then approve the next step from your phone.

Use your existing agent subscription or API key. T3 Code is free and open source.

## Install

### Desktop app

[Download T3 Code](https://t3.codes/download) for macOS, Windows, or Linux. See [package managers, WSL and AppImage](./docs/user/install.md#desktop-app).

### Command line

This installs the `t3` command. Run `t3` to start the server and open the web app.

```bash
curl -fsSL https://t3.codes/install.sh | sh
```

On Windows, in PowerShell:

```powershell
irm https://t3.codes/install.ps1 | iex
```

To try it once without an install, run `npx t3@latest`.

### Phone

Get the app from the [App Store](https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824) or [Google Play](https://play.google.com/store/apps/details?id=com.t3tools.t3code). Then follow [remote access](./docs/user/remote-access.md) to connect it to your computer.

### Sign in to an agent

On the machine with your code, choose **Set up** on the Welcome page or open [Settings → Providers](./docs/user/install.md#providers). Sign in to one agent, open a folder and start a [new thread](./docs/user/thread-sidebar.md).

## Documentation

[All user guides](./docs/user/README.md#documentation-index) · [Permissions](./docs/user/permission-modes.md) · [Source control](./docs/user/source-control.md) · [Outside agents](./docs/user/outside-agents.md) · [FAQ](./docs/user/faq.md) · [Contributor docs](./docs/README.md#working-on-t3-code)

## Contributing

We have limited review capacity. Small, focused fixes are the most likely to be merged. Features need an approved discussion first.

- Read [CONTRIBUTING.md](./CONTRIBUTING.md) before you report a bug or open a pull request.
- Put feature requests in [Ideas](https://github.com/pingdotgg/t3code/discussions/categories/ideas).
- Build from source with the [development runbook](./docs/operations/00_development.md#first-checkout). The [architecture overview](./docs/internals/01_architecture.md) explains how it works.
- Get help in [Discord](https://discord.gg/jn4EGJjrvv).

## License

The source code in this repository is licensed under the [MIT License](./LICENSE).

## Trademarks and forks

The MIT license applies **only to the source code**. It does not grant any rights to T3 Tools, Inc.'s trademarks, branding, or trade dress, including the **T3 Code** name, wordmark, logos, and application icons.

If you fork, redistribute, or build on T3 Code's source code:

- **Use your own branding.** Replace the T3 Code name, wordmark, logos, and application icons in any public fork, redistributed build, website, package, or app store listing.
- **Be explicitly clear that your project is unofficial.** Do not use the T3 Code name, wordmark, logo, or branding in your own projects without making it unmistakably clear that your project is unofficial and not affiliated with or endorsed by T3 Tools, Inc.

Using our name, wordmark, logo, or branding in a way that suggests official status or affiliation is trademark infringement and unlawful. **Any project indicating or implying that it is an official version of T3 Code when it is not will be pursued to the full extent of the law.**

See [TRADEMARK.md](./TRADEMARK.md) for the full trademark and branding policy.
