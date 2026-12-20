#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
rsi_root=$(realpath ../node_modules/rsi-source)
ui="$rsi_root/packages/ui"
fork=$(realpath ../../../../../packages)
mkdir -p node_modules/{@rsi,@t3tools,@types,@tailwindcss,@vitejs}
ln -sfn "$ui" node_modules/@rsi/ui
for module in react react-dom @types/react @types/react-dom @tailwindcss/vite @vitejs/plugin-react lucide-react tailwindcss vite vite-plus; do
  ln -sfn "$ui/node_modules/$module" "node_modules/$module"
done
for module in contracts client-runtime; do
  ln -sfn "$fork/$module" "node_modules/@t3tools/$module"
done
ln -sfn "$fork/client-runtime/node_modules/effect" node_modules/effect
"$ui/node_modules/.bin/vp" build
