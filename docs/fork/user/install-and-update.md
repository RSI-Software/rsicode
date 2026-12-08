# Install and update RSI Code

RSI Code is RSI's fork of T3 Code; it installs from this repository's [Releases](https://github.com/RSI-Software/rsicode/releases), not `t3.codes`.
On Linux, it runs **beside stock T3 Code**, with its own command, service and links.

## Desktop app

| System      | Download                    |
| ----------- | --------------------------- |
| Linux x64   | `rsicode-x86_64.AppImage`   |
| Windows x64 | `rsicode-<version>-x64.exe` |

Nightlies name the AppImage `rsicode-nightly-x86_64.AppImage`.
Make the AppImage **executable**, then run it.

The Windows build is **unsigned**: at the SmartScreen warning, choose **More info**, then **Run anyway**.

### Keep agents running after the app closes

Turn on **Settings → Environments → Background service**; the app **restarts** and installs the service itself.

- It stays **This machine**: no pairing step
- **App updates** update the service too
- An update it **cannot apply** yet **keeps** the service
- Turn it **off** to remove the service
- **Tailscale HTTPS** is unavailable while it runs
- **Linux only**; Windows lacks the switch

It **replaces** upstream's **Local environment** switch, so skip [Desktop app as a remote only](../../user/remote-access.md#desktop-app-as-a-remote-only).

## Server only

```bash
curl -fsSL https://raw.githubusercontent.com/RSI-Software/rsicode/rsi/scripts/install.sh | sh
rsicode service install
```

This installs the **`rsicode` command** and runs it as a [background service](../../user/background-service.md).
Add `T3CODE_CHANNEL=nightly` before `sh` for nightlies.
`rsicode` is **Linux only**; the Windows CLI zip still holds `t3.exe`.

## Move from T3 Code

On Linux, first start **copies** your T3 Code data **once**:

| From                  | To                  |
| --------------------- | ------------------- |
| `~/.t3`               | `~/.rsicode`        |
| `~/.config/t3code-v2` | `~/.config/rsicode` |

A **large database** makes that first start slow.
On Windows, the **desktop app** uses T3 Code's folders.

An old rsi or hyprws build **moves over** whole:

- It **keeps its environment id**
- Paired apps **stay paired**
- Its `t3code.service` is **stopped and disabled**
- RSI Code takes its **port**

`rsicode service install` also takes its **drop-ins** and network reach.

On Linux, stock T3 Code stays a **separate environment**.

## Update

Click **Update** at the **bottom of the sidebar**: one click updates the app, servers and providers.
[Updating T3 Code](../../user/updating.md) covers the rest; on a server, run `rsicode update`.

An old **rsi or hyprws** desktop app updates to it from the same button, then takes the RSI Code file name.
**No update** offered? Install RSI Code **fresh**, as above.

## Stable or nightly

- **Stable** follows each **upstream stable**
- **Nightly** ships **`rsi` changes** as they land

Switch in **Settings → About → Update track**, or on a server:

```bash
rsicode update --channel stable --allow-downgrade
```

Back to nightly: `--channel nightly`.

A **database change** only the newer release supports **blocks the move**.
