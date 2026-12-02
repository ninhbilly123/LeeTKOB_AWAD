#!/usr/bin/env bash
# LeeTKOB one-command production deploy helper (PA#4 Task N2).
#
# Usage (from repository root on Linux VPS):
#   ./deploy/deploy.sh              # Default: HTTPS mode with Caddy on ports 80/443
#   DEPLOY_MODE=tunnel ./deploy/deploy.sh  # Loopback-only mode for cloudflared / external proxy

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"

DEPLOY_MODE="${DEPLOY_MODE:-https}"
ENV_FILE="${ROOT_DIR}/.env"

if [[ ! -f "${ENV_FILE}" ]]; then
  echo "ERROR: Missing ${ENV_FILE}. Copy deploy/.env.prod.example to .env and fill required values." >&2
  exit 1
fi

# Validate required keys without ever echoing secret values
check_var() {
  local key="$1"
  local val
  val="$(grep -E "^${key}=" "${ENV_FILE}" | tail -n 1 | cut -d'=' -f2- | tr -d '\r' || true)"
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
JWT_LEN="$(grep -E '^JWT_SECRET=' "${ENV_FILE}" | tail -n 1 | cut -d'=' -f2- | tr -d '\r' | wc -c | tr -d ' ')"
if [[ "${JWT_LEN}" -lt 32 ]]; then
  echo "ERROR: JWT_SECRET must be at least 32 characters (generate with: openssl rand -hex 48)." >&2
  exit 1
fi

echo "==> [1/4] Building isolated C++17 sandbox image (leetkob-cpp-sandbox:pa3)..."
docker compose --profile build-only build cpp-sandbox

echo "==> [2/4] Building and starting LeeTKOB production stack (DEPLOY_MODE=${DEPLOY_MODE})..."
if [[ "${DEPLOY_MODE}" == "https" ]]; then
  docker compose -f docker-compose.yml -f docker-compose.prod.yml --profile https up -d --build
elif [[ "${DEPLOY_MODE}" == "tunnel" ]]; then
  docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
else
  echo "ERROR: Unsupported DEPLOY_MODE='${DEPLOY_MODE}'. Use 'https' or 'tunnel'." >&2
  exit 1
fi

echo "==> [3/4] Waiting for local web/gateway health checks (http://127.0.0.1:8080)..."
for i in $(seq 1 30); do
  if curl -sf http://127.0.0.1:8080/healthz >/dev/null && curl -sf http://127.0.0.1:8080/api/health >/dev/null; then
    echo "    Health checks OK!"
    break
  fi
  if [[ "${i}" -eq 30 ]]; then
    echo "ERROR: Services did not become healthy within 60s. Inspect logs with:" >&2
    echo "  docker compose -f docker-compose.yml -f docker-compose.prod.yml logs --tail=80" >&2
    exit 1
  fi
  sleep 2
done

echo "==> [4/4] Running services summary:"
docker compose -f docker-compose.yml -f docker-compose.prod.yml ps

echo ""
echo "Deployment complete!"
if [[ "${DEPLOY_MODE}" == "https" ]]; then
  DOMAIN="$(grep -E '^PUBLIC_DOMAIN=' "${ENV_FILE}" | tail -n 1 | cut -d'=' -f2- | tr -d '\r')"
  echo "Public HTTPS URL: https://${DOMAIN}"
  echo "Verify externally: curl -sf https://${DOMAIN}/healthz && curl -sf https://${DOMAIN}/api/health"
else
  echo "Loopback endpoint ready at http://127.0.0.1:8080 (point cloudflared tunnel here)."
fi
