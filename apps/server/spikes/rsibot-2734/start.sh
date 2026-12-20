#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
repo=${RSICODE_ROOT:-$(git -C "$(pwd)" rev-parse --show-toplevel)}
rev=${RSICODE_REV:-$(git -C "$repo" rev-parse HEAD)}
if [ ! -f fork/apps/server/testkit/ProviderReplayHarness.ts ]; then
  rm -rf fork
  mkdir -p fork
  git -C "$repo" archive "$rev" | tar -x -C fork
fi
if [ ! -d fork/packages/client-runtime/node_modules/effect ]; then
  (cd fork && pnpm --filter './apps/server' --filter './packages/*' install --offline --frozen-lockfile --ignore-scripts)
fi
mkdir -p node_modules
for mod in @effect @t3tools @types effect; do
  [ -e "node_modules/$mod" ] || ln -sfn "../fork/apps/server/node_modules/$mod" "node_modules/$mod"
done
for mod in @modelcontextprotocol zod; do
  [ -e "node_modules/$mod" ] || ln -sfn "/home/user/donjor/rsi/node_modules/.bun/@modelcontextprotocol+sdk@1.32.2/node_modules/$mod" "node_modules/$mod"
done
if [ ! -f web/dist/index.html ]; then ./web/build.sh; fi
exec node space.ts
