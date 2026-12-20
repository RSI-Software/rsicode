#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
rsi=$(realpath "${RSI_ROOT:-$(git rev-parse --show-toplevel)/../rsi}")
test -f "$rsi/apps/rsi-agent/server/core/workflow-record.ts" || { echo 'Set RSI_ROOT to an installed RSI checkout.' >&2; exit 1; }
mkdir -p node_modules
ln -sfn "$rsi" node_modules/rsi-source
sdk=("$rsi"/node_modules/.bun/@modelcontextprotocol+sdk@1.*/node_modules/@modelcontextprotocol)
test -d "${sdk[0]}/sdk" || { echo 'Install the RSI workspace dependencies.' >&2; exit 1; }
ln -sfn "${sdk[0]}" node_modules/@modelcontextprotocol
./web/build.sh
