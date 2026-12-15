# Install and update RSI Code

RSI Code is RSI's fork of T3 Code.
On Linux, it runs **beside stock T3 Code**, with its own command, service, links, and folders.

## Desktop app

Download it from [Releases](https://github.com/RSI-Software/rsicode/releases):

| System      | File                        |
| ----------- | --------------------------- |
| Linux x64   | `rsicode-x86_64.AppImage`   |
| Windows x64 | `rsicode-<version>-x64.exe` |

Nightlies name the AppImage `rsicode-nightly-x86_64.AppImage`; make it **executable**.
The Windows build is **unsigned**: at the SmartScreen warning, choose **More info**, then **Run anyway**.

To keep agents running after the app closes, turn on **Settings → Environments → Background service** (Linux only).
**Tailscale HTTPS** is unavailable while it runs.
While the app is open, the service gets its **browser tabs**, **login shell** settings, and **lock and battery** state, as the app's own server does.
It **replaces** upstream's **Local environment** switch, so skip [Desktop app as a remote only](../../user/remote-access.md#desktop-app-as-a-remote-only).

## Server only

On Linux x64, install the **`rsicode` command** as a [background service](../../user/background-service.md):

```bash
curl -fsSL https://raw.githubusercontent.com/RSI-Software/rsicode/rsi/scripts/install.sh | sh
rsicode service install
```

Where T3 Code docs say `t3`, run `rsicode`.

## Move from T3 Code

On Linux, the first start **copies** your T3 Code data **once**; a large database makes it slow:

| From                  | To                  |
| --------------------- | ------------------- |
| `~/.t3`               | `~/.rsicode`        |
| `~/.config/t3code-v2` | `~/.config/rsicode` |

On Windows, the desktop app **uses T3 Code's folders**.

An old rsi or hyprws build **moves over whole**: paired apps **stay paired**, and its `t3code.service` is disabled.

## Update

**Update**, at the bottom of the sidebar, updates the app and your own servers and providers; on a server, run `rsicode update`.
An old rsi or hyprws app offered **no update**? Install RSI Code **fresh**.

- **Stable** follows each **upstream stable**
- **Nightly** ships **`rsi` changes** as they land

Switch in **Settings → About → Update track**, or on a server:

```bash
rsicode update --channel stable --allow-downgrade
```

A **database change** only the newer release supports **blocks the switch**.

## Outside agents

RSI Code ships **without T3 Connect**, so [outside agents](../../user/outside-agents.md) reach it at **its own address**.
A cloud app needs **https**, such as [Tailscale HTTPS](../../user/remote-access.md#tailscale-https).
