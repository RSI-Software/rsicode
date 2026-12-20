#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
../../../../node_modules/.pnpm/tsrs@*/node_modules/tsrs/bin/tsrs --ignoreConfig --noEmit --target esnext --module preserve --moduleResolution bundler --skipLibCheck --strict --noUncheckedIndexedAccess --allowImportingTsExtensions --types node space.ts adapter.ts workers.ts lead.ts workflow-rules.ts *.test.ts web/node_modules/vite/dist/vite/client.d.ts node_modules/rsi-source/apps/rsi-agent/server/db/web-push.d.ts node_modules/rsi-source/node_modules/.bun/node_modules/bun-types/index.d.ts
