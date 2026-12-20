# Shared runtime local spike

This folder is the RSI-2734 proof of concept for rebuilding rsibot on RSI Code.
It is a local spike. It does not change a shipped server or deploy anything.

The runner uses this checkout, real Orchestrator V2
persistence, Pi Durable for the Space lead, Claude and Codex CLI workers, and
an `@rsi/ui` client. The default mode is deterministic simulation. Set
`INFERENCE=live` for pooled inference.

## Run

```sh
cd apps/server/spikes/rsibot-2734
RSI_ROOT=/path/to/installed/rsi ./start.sh
```

The runner serves port `43735` for simulation and `43736` for live inference.
Set `SPACE_DIR` to isolate data. Set `PORT` to override the port.

## Checks after setup

```sh
RSI_ROOT=/path/to/installed/rsi ./setup.sh
node --test *.test.ts web/runtime.test.ts verify.mjs
./web/check.sh
```

The live proof and captured media are kept outside this repository in the
RSI-2734 tracker workspace.
