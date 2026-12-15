#!/usr/bin/env bash
# LeeTKOB one-command production rollback helper (PA#5 Task D1).
#
# Usage (from repository root on Linux VPS):
#   ./deploy/rollback.sh                     # Fast rollback: restore :previous Docker images (no rebuild)
#   ./deploy/rollback.sh --ref <tag-or-sha>  # Git rollback: checkout <tag-or-sha> and redeploy cleanly
#   DEPLOY_MODE=tunnel ./deploy/rollback.sh  # Roll back in tunnel (loopback-only) mode

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"

DEPLOY_MODE="${DEPLOY_MODE:-https}"
ENV_FILE="${ROOT_DIR}/.env"
BACKUP_DIR="${ROOT_DIR}/deploy/backups"
COMPOSE_FILES=(-f docker-compose.yml -f docker-compose.prod.yml)
SERVICE_IMAGES=(leetkob-gateway leetkob-web leetkob-checker leetkob-judge-worker)
TARGET_REF=""

read_env_var() {
  local key="$1"
  if [[ ! -f "${ENV_FILE}" ]]; then
    return 0
  fi
  grep -E "^${key}=" "${ENV_FILE}" | tail -n 1 | cut -d'=' -f2- | tr -d '\r' || true
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --ref)
      if [[ $# -lt 2 ]]; then
        echo "ERROR: --ref requires a git tag or commit SHA argument." >&2
        exit 1
      fi
      TARGET_REF="$2"
      shift 2
      ;;
    -h|--help)
      echo "Usage:"
      echo "  ./deploy/rollback.sh                     # Fast restore from :previous container images"
      echo "  ./deploy/rollback.sh --ref <tag-or-sha>  # Checkout target git ref and redeploy"
      exit 0
      ;;
    *)
      echo "ERROR: Unknown argument '$1'. Use --help for usage." >&2
      exit 1
      ;;
  esac
done

if [[ "${DEPLOY_MODE}" != "https" && "${DEPLOY_MODE}" != "tunnel" ]]; then
  echo "ERROR: Unsupported DEPLOY_MODE='${DEPLOY_MODE}'. Use 'https' or 'tunnel'." >&2
  exit 1
fi

# Mode B: Rebuild from an explicit git tag or commit SHA
if [[ -n "${TARGET_REF}" ]]; then
  if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
    echo "ERROR: Tracked working-tree changes exist. Stash or discard changes before --ref rollback." >&2
    exit 1
  fi
  echo "==> Checking out target ref '${TARGET_REF}'..."
  git checkout "${TARGET_REF}"
  RESOLVED_SHA="$(git rev-parse --short=12 HEAD)"
  echo "==> Redeploying LeeTKOB at ref=${TARGET_REF} (commit=${RESOLVED_SHA})..."
  APP_COMMIT_SHA="${RESOLVED_SHA}" DEPLOY_MODE="${DEPLOY_MODE}" exec "${ROOT_DIR}/deploy/deploy.sh"
fi

# Mode A (Default): Fast rollback using :previous images tagged by deploy/deploy.sh
echo "==> [1/4] Verifying :previous release images exist..."
MISSING=0
for img in "${SERVICE_IMAGES[@]}"; do
  if ! docker image inspect "${img}:previous" >/dev/null 2>&1; then
    echo "ERROR: Missing rollback image '${img}:previous'." >&2
    MISSING=1
  fi
done
if [[ "${MISSING}" -ne 0 ]]; then
  echo "HINT: Run './deploy/rollback.sh --ref <previous-tag-or-sha>' to rebuild from git history." >&2
  exit 1
fi

echo "==> [2/4] Preserving current :latest images as :failed and restoring :previous -> :latest..."
for img in "${SERVICE_IMAGES[@]}"; do
  if docker image inspect "${img}:latest" >/dev/null 2>&1; then
    docker tag "${img}:latest" "${img}:failed"
  fi
  docker tag "${img}:previous" "${img}:latest"
done

echo "==> [3/4] Restarting application services with restored images (no rebuild, no forward migration)..."
export IMAGE_TAG="latest"
if [[ "${DEPLOY_MODE}" == "https" ]]; then
  docker compose "${COMPOSE_FILES[@]}" --profile https up -d --no-build --force-recreate --no-deps gateway web checker judge-worker caddy
else
  docker compose "${COMPOSE_FILES[@]}" up -d --no-build --force-recreate --no-deps gateway web checker judge-worker
fi

WEB_PORT="${WEB_PORT:-$(read_env_var "WEB_PORT")}"
WEB_PORT="${WEB_PORT:-8080}"

echo "==> [4/4] Waiting for rolled-back services to report healthy (http://127.0.0.1:${WEB_PORT})..."
for i in $(seq 1 30); do
  if curl -sf "http://127.0.0.1:${WEB_PORT}/healthz" >/dev/null && curl -sf "http://127.0.0.1:${WEB_PORT}/api/health" >/dev/null; then
    VERSION_JSON="$(curl -sf "http://127.0.0.1:${WEB_PORT}/api/version" || true)"
    echo "    Rollback health checks OK! /api/version => ${VERSION_JSON}"
    break
  fi
  if [[ "${i}" -eq 30 ]]; then
    echo "ERROR: Rolled-back services did not become healthy within 60s." >&2
    echo "  docker compose -f docker-compose.yml -f docker-compose.prod.yml logs --tail=80" >&2
    exit 1
  fi
  sleep 2
done

echo ""
echo "Rollback complete!"
if [[ -f "${BACKUP_DIR}/previous-release.env" ]]; then
  echo "Recorded release metadata (${BACKUP_DIR}/previous-release.env):"
  cat "${BACKUP_DIR}/previous-release.env"
fi
echo ""
echo "NOTE on database schema rollback:"
echo "  - If the failed release only used expand-only migrations, no DB action is required."
echo "  - If a backward-incompatible migration must be undone, revert the latest migration:"
echo "      docker compose -f docker-compose.yml -f docker-compose.prod.yml run --rm --no-deps gateway node dist/persistence/migrate.cli.js down"
echo "  - Or restore the pre-deploy dump created in deploy/backups/:"
echo "      docker compose -f docker-compose.yml -f docker-compose.prod.yml exec -T postgres pg_restore -U leetkob -d leetkob --clean --if-exists < deploy/backups/<dump-file>.dump"
