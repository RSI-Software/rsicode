#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
../../../../../node_modules/.pnpm/tsrs@*/node_modules/tsrs/bin/tsrs --ignoreConfig --noEmit --target esnext \
  --module preserve --moduleResolution bundler --skipLibCheck --strict --allowImportingTsExtensions \
  --jsx react-jsx --types node,vite/client main.tsx runtime.ts runtime.test.ts \
  ../../../../../node_modules/.pnpm/mdast-util-math@*/node_modules/mdast-util-math/index.d.ts
