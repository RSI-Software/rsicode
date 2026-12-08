# Install and update RSI Code

RSI Code is the rsi build; install and update it from this repository, not `t3.codes`.
It supports **Linux x64**; the desktop app also ships for **Windows x64**.

## Install the server

```bash
curl -fsSL https://raw.githubusercontent.com/RSI-Software/rsicode/rsi/scripts/install.sh | T3CODE_CHANNEL=nightly sh
rsicode service install
```

This installs `rsicode` and runs it as a [background service](../../user/background-service.md).
It runs **beside stock T3 Code**, with its own command, service, links and folders.
Beside an old rsi build's `t3code.service`, it **stops and disables** that service first, then takes over its drop-ins, network reach and port.
The **desktop app** stops and disables that service when it starts, keeps its port, then serves in-app.

## Your data

On first start, RSI Code **copies** your T3 Code data **once**:

| From                  | To                  |
| --------------------- | ------------------- |
| `~/.t3`               | `~/.rsicode`        |
| `~/.config/t3code-v2` | `~/.config/rsicode` |

- A **large database** makes the first start slow
- Stock T3 Code stays a **separate environment**
- An old rsi build's **environment moves over**

Apps **stay paired** only when the old build:

- Is **stable 0.1.13** or later
- Or is a **nightly from 2026-11-12** on
- Has its **server stopped**; the app does this

## Desktop app

Download `rsicode-nightly-x86_64.AppImage` from [Releases](https://github.com/RSI-Software/rsicode/releases), make it executable, and run it.

On Windows, run `rsicode-<version>-x64.exe` from the same release; it installs to `%LOCALAPPDATA%\Programs\rsicode`.
It is **unsigned**, so SmartScreen warns first: choose **More info**, then **Run anyway**.
`rsicode` commands are **Linux only**; the Windows CLI zip still holds `t3.exe`.

### Keep agents running after the app closes

In **Settings → Environments**, turn on **Background service**.
The app restarts and installs the service itself; no terminal needed.

- It stays **"This machine"**, with no pairing step
- Each **app update** moves the service along
- An update it can't apply yet **keeps** the service; the next launch retries
- Turn it **off** to remove the service

It **replaces** upstream's **Local environment** switch, so RSI Code has **no remote-only mode**: skip [Desktop app as a remote only](../../user/remote-access.md#desktop-app-as-a-remote-only).
While it runs, **Tailscale HTTPS** is unavailable; Windows **lacks the switch**.

## Update

Update as [Updating T3 Code](../../user/updating.md) describes, with `rsicode update`; it reads this repository's releases.
A desktop app from **before RSI Code** updates from its update button: **stable**, or a **nightly from 2026-11-12** on.
Its file then takes the RSI Code name.
Older nightlies **install RSI Code once** as above.

## Switch channel

- **Stable** follows each upstream stable
- **Nightly** ships every **`rsi` landing**

Move a server to stable with the command below; nightly is `--channel nightly`.

```bash
rsicode update --channel stable --allow-downgrade
```

A **database change** only the newer release supports **blocks the move**.
