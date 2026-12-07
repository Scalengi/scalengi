#!/usr/bin/env bash
# Every later start of the Codespace (postStartCommand): start the stack again.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ -f .devcontainer/.env ]] || exit 0  # the first start is setup-demo.sh's job
for _ in $(seq 60); do docker info >/dev/null 2>&1 && break; sleep 2; done
docker compose --env-file .devcontainer/.env -f compose.yml -f .devcontainer/compose.codespaces.yml up -d
python3 .devcontainer/demo.py
