#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
../fork/node_modules/.pnpm/tsrs@*/node_modules/tsrs/bin/tsrs --noEmit --target esnext \
  --module preserve --moduleResolution bundler --skipLibCheck --strict --allowImportingTsExtensions \
  --jsx react-jsx --types node,vite/client main.tsx runtime.ts runtime.test.ts \
  ../fork/node_modules/.pnpm/mdast-util-math@*/node_modules/mdast-util-math/index.d.ts
