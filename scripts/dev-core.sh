#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -x .tools/node/bin/node ]; then export PATH="$PWD/.tools/node/bin:$PATH"; fi
if [ -x .tools/manager/node_modules/.bin/pnpm ]; then export PATH="$PWD/.tools/manager/node_modules/.bin:$PATH"; fi
pnpm install --frozen-lockfile
exec pnpm dev
