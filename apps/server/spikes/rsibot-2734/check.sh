#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
fork/node_modules/.pnpm/tsrs@*/node_modules/tsrs/bin/tsrs --noEmit --target esnext --module preserve --moduleResolution bundler --skipLibCheck --strict --noUncheckedIndexedAccess --allowImportingTsExtensions --types node space.ts adapter.ts workers.ts lead.ts workflow-rules.ts *.test.ts web/node_modules/vite/dist/vite/client.d.ts /home/user/donjor/rsi/apps/rsi-agent/server/db/web-push.d.ts /home/user/donjor/rsi/node_modules/.bun/node_modules/bun-types/index.d.ts
