#!/usr/bin/env bash
# First start of the Codespace (postCreateCommand): settings, images, stack, demo organization.
# Run it again at any time; it keeps the password and the data it already created.
set -euo pipefail
cd "$(dirname "$0")/.."
env_file=.devcontainer/.env

if [[ -n "${CODESPACE_NAME:-}" && -n "${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-}" ]]; then
  origin="https://${CODESPACE_NAME}-${SCALENGI_PORT:-8080}.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}"
  secure=true
else
  # A dev container on your own machine: plain HTTP on localhost.
  origin="${SCALENGI_PUBLIC_ORIGIN:-http://localhost:${SCALENGI_PORT:-8080}}"
  secure="${SCALENGI_COOKIE_SECURE:-false}"
fi
# The demo password is fixed and printed in WELCOME.md: the port stays private to
# your GitHub account. To use your own, set SCALENGI_DEMO_PASSWORD (a Codespaces
# secret or an environment variable); a password already in .env is kept.
password="${SCALENGI_DEMO_PASSWORD:-$(sed -n 's/^SCALENGI_DEMO_PASSWORD=//p' "$env_file" 2>/dev/null || true)}"
password="${password:-Scalengi-Demo-1}"
umask 077
cat > "$env_file" <<SETTINGS
SCALENGI_PUBLIC_ORIGIN=$origin
SCALENGI_COOKIE_SECURE=$secure
SCALENGI_DEMO_PASSWORD=$password
SCALENGI_PORT=${SCALENGI_PORT:-8080}
SCALENGI_IMAGE_REPOSITORY=${SCALENGI_IMAGE_REPOSITORY:-ghcr.io/scalengi/scalengi}
SCALENGI_VERSION=${SCALENGI_VERSION:-$(cat VERSION)}
SETTINGS

compose() { docker compose --env-file "$env_file" -f compose.yml -f .devcontainer/compose.codespaces.yml "$@"; }

echo "Starting Scalengi: the first start takes a few minutes. The sign-in details come at the end."
echo "Waiting for Docker..."
for _ in $(seq 60); do docker info >/dev/null 2>&1 && break; sleep 2; done

echo "Pulling the Scalengi images..."
if ! compose pull --quiet && ! compose pull --quiet; then
  echo "The published images are not available: building them from these sources (10 to 20 minutes)."
  compose build
fi
compose up -d
python3 .devcontainer/demo.py
