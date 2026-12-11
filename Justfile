# Multi-tool tasks. App tasks are npm scripts (npm run dev / npm test); all checks: prek run --all-files.

set dotenv-load # works without direnv too; quoted multi-line values (e.g. the service account JSON) are kept

image := "jw-gws-sync:dev"
data_volume := "jw-gws-sync-data"

# List recipes
default:
    @just --list

# One-time setup for a fresh clone (run inside the dev shell: direnv allow first)
setup:
    npm ci
    prek install --hook-type pre-commit --hook-type commit-msg
    apm install

# Build the container image
image:
    docker build -t {{ image }} --build-arg BUILD_VERSION="$(git rev-parse --short HEAD)" .

# Run the image read-only against real Justworks/Google with .env (DRY_RUN forced on)
run-dry port="8080": image
    #!/usr/bin/env bash
    set -euo pipefail
    [ -f .env ] || { echo "no .env: copy your credentials into .env first" >&2; exit 1; }
    # Named volume keeps OAuth tokens / webapp session between runs; owned by the image's uid 1993.
    docker volume create {{ data_volume }} >/dev/null
    docker run --rm --user 0 -v {{ data_volume }}:/data {{ image }} \
      -e 'require("node:fs").chownSync("/data", 1993, 1993)'
    # Ctrl-C stops it gracefully (docker proxies the signal); logs: docker logs jw-gws-sync-dry
    # Pass .env vars by name so multi-line values survive (docker --env-file can't parse them).
    env_args=()
    for name in $(grep -oE '^[A-Za-z_][A-Za-z0-9_]*=' .env | tr -d '='); do env_args+=(-e "$name"); done
    docker run --rm --name jw-gws-sync-dry -p {{ port }}:8080 -v {{ data_volume }}:/data "${env_args[@]}" \
      -e DRY_RUN=true -e PORT=8080 \
      -e TOKEN_STORAGE_PATH=/data/jw-tokens.json \
      -e WEBAPP_SESSION_STORAGE_PATH=/data/jw-webapp-session.json \
      {{ image }}

# Scan an image for HIGH/CRITICAL vulnerabilities that have a fix (CI gates releases on this)
scan ref=image:
    trivy image --exit-code 1 --severity HIGH,CRITICAL --ignore-unfixed {{ ref }}

# Lint the Helm chart and render it
chart:
    helm lint charts/jw-gws-sync
    helm template jw-gws-sync charts/jw-gws-sync
