#!/usr/bin/env bash
# LeeTKOB one-command production deploy helper (PA#4 Task N2 + PA#5 Task D1).
#
# Usage (from repository root on Linux VPS):
#   ./deploy/deploy.sh                        # Default: HTTPS mode with Caddy on ports 80/443
#   DEPLOY_MODE=tunnel ./deploy/deploy.sh     # Loopback-only mode for cloudflared / external proxy
#   APP_COMMIT_SHA=<sha> ./deploy/deploy.sh   # Override commit SHA explicitly (defaults to git HEAD)

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"

DEPLOY_MODE="${DEPLOY_MODE:-https}"
ENV_FILE="${ROOT_DIR}/.env"
BACKUP_DIR="${ROOT_DIR}/deploy/backups"
COMPOSE_FILES=(-f docker-compose.yml -f docker-compose.prod.yml)
SERVICE_IMAGES=(leetkob-gateway leetkob-web leetkob-checker leetkob-judge-worker)

if [[ ! -f "${ENV_FILE}" ]]; then
  echo "ERROR: Missing ${ENV_FILE}. Copy deploy/.env.prod.example to .env and fill required values." >&2
  exit 1
fi

read_env_var() {
  local key="$1"
  grep -E "^${key}=" "${ENV_FILE}" | tail -n 1 | cut -d'=' -f2- | tr -d '\r' || true
}

# Validate required keys without ever echoing secret values
check_var() {
  local key="$1"
  local val
  val="$(read_env_var "${key}")"
  if [[ -z "${val}" ]]; then
    echo "ERROR: Required variable '${key}' is empty or missing in .env." >&2
    exit 1
  fi
}

check_var "JWT_SECRET"
check_var "DATABASE_PASSWORD"
check_var "CORS_ORIGINS"
check_var "ANTHROPIC_API_KEY"
if [[ "${DEPLOY_MODE}" == "https" ]]; then
  check_var "PUBLIC_DOMAIN"
fi

# Ensure JWT_SECRET is at least 32 characters (Gateway startup requirement)
JWT_LEN="$(read_env_var "JWT_SECRET" | wc -c | tr -d ' ')"
if [[ "${JWT_LEN}" -lt 32 ]]; then
  echo "ERROR: JWT_SECRET must be at least 32 characters (generate with: openssl rand -hex 48)." >&2
  exit 1
fi

if [[ "${DEPLOY_MODE}" != "https" && "${DEPLOY_MODE}" != "tunnel" ]]; then
  echo "ERROR: Unsupported DEPLOY_MODE='${DEPLOY_MODE}'. Use 'https' or 'tunnel'." >&2
  exit 1
fi

# Resolve immutable release metadata (baked into Gateway & Web images)
if [[ -z "${APP_COMMIT_SHA:-}" ]]; then
  if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    APP_COMMIT_SHA="$(git rev-parse --short=12 HEAD)"
  else
    APP_COMMIT_SHA="dev"
  fi
fi
APP_BUILD_TIME="${APP_BUILD_TIME:-$(date -u +"%Y-%m-%dT%H:%M:%SZ")}"
export APP_COMMIT_SHA
export APP_BUILD_TIME
export VITE_APP_COMMIT_SHA="${APP_COMMIT_SHA}"
export VITE_APP_BUILD_TIME="${APP_BUILD_TIME}"
export IMAGE_TAG="latest"

mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}" || true

echo "==> Deploying LeeTKOB release commit=${APP_COMMIT_SHA} buildTime=${APP_BUILD_TIME} (DEPLOY_MODE=${DEPLOY_MODE})"

echo "==> [1/6] Tagging existing :latest images as :previous for fast rollback..."
PREV_COMMIT="none"
if docker image inspect "leetkob-gateway:latest" >/dev/null 2>&1; then
  PREV_COMMIT="$(
    docker image inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "leetkob-gateway:latest" \
      | grep -E '^APP_COMMIT_SHA=' | head -n 1 | cut -d'=' -f2- || true
  )"
  PREV_COMMIT="${PREV_COMMIT:-unknown}"
fi

TAGGED_COUNT=0
for img in "${SERVICE_IMAGES[@]}"; do
  if docker image inspect "${img}:latest" >/dev/null 2>&1; then
    docker tag "${img}:latest" "${img}:previous"
    TAGGED_COUNT=$((TAGGED_COUNT + 1))
  fi
done
echo "    Tagged ${TAGGED_COUNT}/${#SERVICE_IMAGES[@]} existing service images as :previous (previous commit: ${PREV_COMMIT})."

echo "==> [2/6] Pre-migration PostgreSQL backup (pg_dump -Fc)..."
DB_USER="$(read_env_var "DATABASE_USER")"
DB_USER="${DB_USER:-leetkob}"
DB_NAME="$(read_env_var "DATABASE_NAME")"
DB_NAME="${DB_NAME:-leetkob}"
BACKUP_FILE=""

if docker compose "${COMPOSE_FILES[@]}" ps --status running --services 2>/dev/null | grep -qx "postgres"; then
  BACKUP_STAMP="$(date -u +"%Y%m%dT%H%M%SZ")"
  SAFE_PREV_COMMIT="$(printf '%s' "${PREV_COMMIT}" | tr -c 'A-Za-z0-9._-' '_')"
  BACKUP_FILE="${BACKUP_DIR}/leetkob-${BACKUP_STAMP}-${SAFE_PREV_COMMIT}.dump"
  docker compose "${COMPOSE_FILES[@]}" exec -T postgres \
    pg_dump -U "${DB_USER}" -d "${DB_NAME}" -Fc > "${BACKUP_FILE}"
  chmod 600 "${BACKUP_FILE}" || true
  if [[ ! -s "${BACKUP_FILE}" ]]; then
    echo "ERROR: Pre-migration backup file ${BACKUP_FILE} is empty." >&2
    exit 1
  fi
  echo "    Database backup saved to ${BACKUP_FILE}."
else
  echo "    Postgres container is not running yet (initial deploy); skipping pre-migration dump."
fi

cat > "${BACKUP_DIR}/previous-release.env" <<EOF
PREVIOUS_COMMIT_SHA=${PREV_COMMIT}
PREVIOUS_BACKUP_FILE=${BACKUP_FILE}
DEPLOYED_COMMIT_SHA=${APP_COMMIT_SHA}
DEPLOYED_AT_UTC=${APP_BUILD_TIME}
EOF
chmod 600 "${BACKUP_DIR}/previous-release.env" || true

echo "==> [3/6] Building isolated C++17 sandbox image (leetkob-cpp-sandbox:pa3)..."
docker compose --profile build-only build cpp-sandbox

echo "==> [4/6] Building and starting LeeTKOB production stack (DEPLOY_MODE=${DEPLOY_MODE})..."
if [[ "${DEPLOY_MODE}" == "https" ]]; then
  docker compose "${COMPOSE_FILES[@]}" --profile https up -d --build
else
  docker compose "${COMPOSE_FILES[@]}" up -d --build
fi

WEB_PORT="${WEB_PORT:-$(read_env_var "WEB_PORT")}"
WEB_PORT="${WEB_PORT:-8080}"

echo "==> [5/6] Waiting for local health and version checks (http://127.0.0.1:${WEB_PORT})..."
for i in $(seq 1 30); do
  if curl -sf "http://127.0.0.1:${WEB_PORT}/healthz" >/dev/null && curl -sf "http://127.0.0.1:${WEB_PORT}/api/health" >/dev/null; then
    VERSION_JSON="$(curl -sf "http://127.0.0.1:${WEB_PORT}/api/version" || true)"
    echo "    Health checks OK! /api/version => ${VERSION_JSON}"
    if [[ -n "${VERSION_JSON}" ]] && ! echo "${VERSION_JSON}" | grep -Fq "\"commit\":\"${APP_COMMIT_SHA}\""; then
      echo "WARNING: /api/version commit does not match expected APP_COMMIT_SHA=${APP_COMMIT_SHA}." >&2
    fi
    break
  fi
  if [[ "${i}" -eq 30 ]]; then
    echo "ERROR: Services did not become healthy within 60s. Inspect logs with:" >&2
    echo "  docker compose -f docker-compose.yml -f docker-compose.prod.yml logs --tail=80" >&2
    echo "To roll back to the previous release, run: ./deploy/rollback.sh" >&2
    exit 1
  fi
  sleep 2
done

echo "==> [6/6] Running services summary:"
docker compose "${COMPOSE_FILES[@]}" ps

echo ""
echo "Deployment complete! (commit=${APP_COMMIT_SHA})"
if [[ "${DEPLOY_MODE}" == "https" ]]; then
  DOMAIN="$(read_env_var "PUBLIC_DOMAIN")"
  echo "Public HTTPS URL: https://${DOMAIN}"
  echo "Verify externally: curl -sf https://${DOMAIN}/healthz && curl -sf https://${DOMAIN}/api/health && curl -sf https://${DOMAIN}/api/version"
else
  echo "Loopback endpoint ready at http://127.0.0.1:${WEB_PORT} (point cloudflared tunnel here)."
fi
