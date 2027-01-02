# LeeTKOB

LeeTKOB is an automated grading platform for C++ programming labs, featuring an LLM-assisted pipeline that **checks problem constraints and suggests point deductions** with exact offending code lines as evidence. Teaching Assistants (TAs) review and approve suggestions before grades are published; the LLM never decides deduction amounts.

Course Project: **CSC13114 — Advanced Web Application Development (Capstone Course)**.

---

## 1. Team Members

- **Phạm An Ninh** (23120314 — Leader, DevOps, CI/CD, Quality Gate & Branch Protection)
- **Huỳnh Đăng Khoa** (23120285 — AI Harness, Rules, Permissions & Security)
- **Nguyễn Nhật Duy** (23120244 — Backend API, Contract Specification & Contract Tests)

---

## 2. Monorepo Architecture

The repository is structured as a multi-service monorepo:

- `gateway/`: Gateway and Core API built with Node.js / NestJS (Authentication, Labs, Submissions, Review Queue).
- `checker/`: Constraint-checking service in Python (Tree-sitter C++ AST parser for hard rules & LLM semantic checker).
- `web/`: Frontend user interface built with React + Vite + TypeScript + React Router DOM + Tailwind CSS (TA review dashboard & Student submission portal).
- `judge/`: Multi-threaded grading worker with isolated Docker sandbox.
- `docs/contract/`: API contract documentation complying with RFC 9457 (Problem Details for HTTP APIs).

---

## 3. Fresh Clone Setup

### Prerequisites

- **Node.js**: 22.x (matches CI)
- **npm**: >= 10
- **Python**: 3.12.x (matches CI)

### Installation Steps

```bash
# Run from the repository root.
# 1. Install the exact Node.js dependencies from package-lock.json, as CI does.
npm ci

# 2. Install quality check tools for Python (checker)
python -m pip install -r checker/requirements-dev.txt

# 3. Database migrations & optional seeds (explicit step, never inside npm start)
npm run db:migrate --workspace=gateway
npm run db:seed:demo --workspace=gateway
# Provision dedicated PA#5 marking accounts with random passwords (never commit ACCESS.md):
npm run db:seed:grading --workspace=gateway -- --public-url https://<PUBLIC_DOMAIN> > ACCESS.md
# Rollback latest migration if needed:
npm run db:migrate:down --workspace=gateway

# 4. Run the Frontend UI locally (defaults to offline MockApiClient with 5 PA#3 demo accounts)
npm run dev --workspace=web
```

With Docker Compose (`docker compose up --build`), `postgres` starts first, `gateway-migrate` runs the SQL migrations (`0001`–`0005`), `gateway-seed` optionally seeds the 5 PA#3 demo accounts when `ALLOW_DEMO_SEED=true` (otherwise exits `0`), `gateway` serves the REST API (including `GET /version` & `GET /v1/version`, `GET /health` with release commit hash, SSE realtime submission updates, C2 `.zip` test upload, and Admin observability/Prometheus metrics), `judge-worker` + `checker` process async C++17 judging and constraint checking, and `web` serves the React SPA at `http://localhost:8080` (`${WEB_PORT:-8080}`) with a same-origin Nginx reverse proxy (`/api/* -> http://gateway:3000/*`) and persistent `Build: <short-sha>` footer (`APP_COMMIT_SHA` / `VITE_APP_COMMIT_SHA`). For production HTTPS deploys and one-command rollback (`./deploy/deploy.sh` & `./deploy/rollback.sh`), see [deploy/README.md](deploy/README.md). Set `VITE_SHOW_DEMO_ACCOUNTS=true` when building the `web` container if you want the 5 PA#3 quick-login demo buttons on `/login`. See [docs/database-plan.md](docs/database-plan.md) for the full normalized PostgreSQL 16 schema and index design.

For local development with Vite connected directly to a running Gateway:

```bash
# Terminal 1 — Start NestJS Gateway (configure .env with JWT_SECRET, DATABASE_URL or PERSISTENCE_MODE=memory)
npm run dev:gateway

# Terminal 2 — Start React Web UI in live HTTP mode (proxies /api/* -> VITE_GATEWAY_PROXY_TARGET, default http://localhost:3000)
npm run dev:web:http
```

See [docs/web-ui-plan.md](docs/web-ui-plan.md) for the full screen map, FAQ visibility boundaries, and backend API alignment list.

On systems where Python is named `python3`, use `python3 -m pip install -r checker/requirements-dev.txt` instead. Install the Python tools with the same interpreter used by the checks: `python` on Windows and `python3` on Linux/macOS. The `PYTHON` environment variable can select a different interpreter. Python tool versions are pinned to match CI.

---

## 4. Quality Gate Commands (One Command for Every Check)

In strict accordance with **Criterion 3 of PA#2**, each quality check runs with **one documented command**, identical locally and in CI:

| Check Type       | Canonical Command      | Description                                                                                |
| ---------------- | ---------------------- | ------------------------------------------------------------------------------------------ |
| **Lint**         | `npm run lint`         | Runs ESLint across `gateway`, `web`, `judge` and Ruff Lint across `checker`                |
| **Format Check** | `npm run format:check` | Checks formatting via Prettier on `gateway`, `web`, `judge` and Ruff Format on `checker`   |
| **Type Check**   | `npm run typecheck`    | Checks static types with `tsc --noEmit` (`gateway`, `web`, `judge`) and `mypy` (`checker`) |
| **Tests**        | `npm run test`         | Runs Jest unit/contract tests (`gateway`, `judge`), Vitest (`web`), and Pytest (`checker`) |

After installation, run all four commands from the repository root:

```bash
npm run lint
npm run format:check
npm run typecheck
npm run test
```

Each command checks `gateway`, `web`, `judge`, and `checker`, and exits with a nonzero status when a step fails. CI runs these same four commands.

### Line endings on Windows and Linux

`.gitattributes` checks out text files with LF line endings even when Git's `core.autocrlf` is enabled. All Prettier configurations explicitly require LF, so Windows and Linux use the same format check. Windows `.bat` and `.cmd` files use CRLF.

For an existing checkout with CRLF files, normalize the checked source files with the installed formatters, then rerun the format check:

```bash
npm exec --workspace=gateway -- prettier --write "src/**/*.ts" "test/**/*.ts"
npm exec --workspace=web -- prettier --write "src/**/*.{ts,tsx}"
npm exec --workspace=judge -- prettier --write "src/**/*.ts" "test/**/*.ts"
python -m ruff format checker
npm run format:check
```

---

## 5. Security & Spending Policy

- **Secrets:** Credentials belong in environment variables. `.env.example` contains variable names with empty values. The Gitleaks history scan and its limits are recorded in [docs/evidence/secret-scan.md](docs/evidence/secret-scan.md); a scan does not prove the absence of every possible credential. LLM API keys (`ANTHROPIC_API_KEY`, `LLM_API_KEY`, `GEMINI_API_KEY`) are scoped strictly to the internal `checker` service and are never exposed to the browser, `judge-worker`, or C++ sandbox containers.
- **Current plan:** **Prepaid `$100` Claude API 30-day plan** (`$100 API Claude 30D - BHF`, Anthropic Messages API proxy at **`https://api.mwapi.dev`**; hard prepaid `$100` spending limit with zero overage billing). Offline test suites (`npm run test`) use fake transports and make zero real model calls (`$0.00`). Legacy `GeminiHttpTransport` (`GEMINI_API_KEY` / `generativelanguage.googleapis.com`) remains supported as a fallback provider.
- **Model and measured PA#4 cost:** `claude-haiku-4-5-20251001` via **`api.mwapi.dev`** (list-rate estimate `$1.00 / 1M` input tokens, `$5.00 / 1M` output tokens). Measured full eval (`leetkob-eval` `39/39` OK + `leetkob-eval-team` `12/12` OK = `51/51` calls): `69,468` input + `9,606` output tokens → **`$0.1175 USD` per full CI run** (`~$0.088` for dev set / `~$0.18` per 80-submission lab; historical PA#3 Gemini Free-tier baseline preserved in Section 7 and [AI-LOG.md](AI-LOG.md)).
- **Cost controls:** Hard prepaid `$100` / 30-day provider cap, application-level per-lab & global caps enforced directly from `model_call_logs` (`MAX_LLM_CALLS_PER_LAB=200`, `MAX_LLM_COST_USD_PER_LAB=2.0`, `MAX_LLM_COST_USD_TOTAL=100.0`), per-call timeout (`DEFAULT_TIMEOUT_SECONDS = 30.0`, `CHECKER_TIMEOUT_MS`), and request pacing (`CHECKER_MIN_INTERVAL_MS`, default `300` ms for Anthropic / `3000` ms for Gemini) safely route excess/timed-out checks to `unsure (COST_CAP_EXCEEDED / TIMEOUT)`. Live usage & spending progress are monitored by Admins at `/admin/observability` (`GET /admin/observability`, `GET /admin/metrics`).

## 6. Runtime & Security Architecture (PA#3 / PA#4)

- **Authentication & RBAC:** Gateway verifies HS256 JWT signatures and expiration via `@nestjs/jwt` (`JWT_SECRET` >= 32 bytes required at startup, no default fallback), supports student registration + refresh token rotation + logout revocation (`0003_add_refresh_tokens`), and strictly enforces `ADMIN` / `TA` / `STUDENT` class-ownership boundaries with RFC 9457 `application/problem+json` error responses and `X-Request-Id` trace correlation.
- **Durable persistence & async pipeline:** PostgreSQL 16 migrations (`0001`–`0005`) back users, classes, labs (with server-generated `sample_seed` for uniform `HMAC-SHA256` 10% pass sampling), FAQ-07 constraint revisions, submissions, idempotency keys, `submission_jobs` queue (`FOR UPDATE SKIP LOCKED` + `LISTEN/NOTIFY`), constraint findings, `model_call_logs`, grade appeals, and audit logs. Standalone `judge-worker` executes C++17 compile+run inside ephemeral hardened Docker sandboxes and delegates Accepted submissions to `checker`. Gateway streams realtime judging updates over SSE (`GET /submissions/:id/events`).
- **Offline test isolation:** All four canonical quality gates (`npm run lint`, `format:check`, `typecheck`, `test`) run 100% offline with zero external API keys, ephemeral JWT signing secrets, and fake LLM transports. See [PA2.md](PA2.md) for historical PA#2 milestone evidence, [PA3.md](PA3.md) for PA#3, and [PA4.md](PA4.md) for the PA#4 submission handover.

---

## 7. Checker CLI & Docker Usage (PA#3 / PA#4 Held-Out)

The Python constraint checker reads `problems/<id>/statement.md`, `problems/<id>/constraints.json`, and `solutions/<id>/*.cpp` without reading labels or requiring per-problem settings.

- **Held-out outbound model host:** `api.mwapi.dev` (`https://api.mwapi.dev/v1/messages`, Anthropic Messages API for `claude-haiku-4-5-20251001`, invoked via Python `urllib.request.urlopen`, which honors `HTTPS_PROXY` / `HTTP_PROXY` inside restricted marking containers; fallback `generativelanguage.googleapis.com` remains supported when `GEMINI_API_KEY` is supplied).
- **Rate-limit & pacing controls:** `AnthropicHttpTransport` defaults to `CHECKER_MIN_INTERVAL_MS=300` (`GeminiHttpTransport` defaults to `3000` ms), `DEFAULT_TIMEOUT_SECONDS=30.0`, and retries transient `HTTP 429`/`502`/`503`/`504`/`529` up to 4 times honoring `Retry-After` and JSON `retryDelay` hints. Pass `marking.env` externally (never commit `marking.env` to git or include it in submission ZIPs).

### Run locally (from `checker/`)

```bash
# Offline mode (hard rules only, semantic constraints become "unsure")
MODEL_OFF=1 python3 -m src --data ../leetkob-eval --output ../predictions-model-off.jsonl

# Real Claude API mode (primary — requires ANTHROPIC_API_KEY & ANTHROPIC_BASE_URL in backend env)
ANTHROPIC_API_KEY="$ANTHROPIC_API_KEY" ANTHROPIC_BASE_URL="https://api.mwapi.dev" \
  python3 -m src --data ../leetkob-eval --output ../predictions.jsonl --call-log ../call-log.jsonl

# Optional Gemini fallback mode (requires GEMINI_API_KEY)
LLM_PROVIDER=gemini GEMINI_API_KEY="$GEMINI_API_KEY" \
  python3 -m src --data ../leetkob-eval --output ../predictions.jsonl --call-log ../call-log.jsonl
```

### Build and run with Docker (Held-Out & Offline `MODEL_OFF=1`)

```bash
# Build non-root checker image
docker build -t leetkob-checker ./checker

# Run with real model for PA#4 held-out evaluation (pass external marking.env beside the ZIP;
# outbound model host: api.mwapi.dev — Python urllib honors HTTPS_PROXY automatically)
docker run --rm --memory 512m --pids-limit 64 \
  --env-file marking.env \
  -v "$(pwd)/leetkob-eval:/data:ro" \
  leetkob-checker --data /data > predictions.jsonl

# Run completely offline with memory and process limits (hard rules only, semantic -> unsure)
docker run --rm --network none --memory 512m --pids-limit 64 \
  -e MODEL_OFF=1 \
  -v "$(pwd)/leetkob-eval:/data:ro" \
  leetkob-checker --data /data > predictions-model-off.jsonl

# Score predictions with the unmodified dev-set scorer
node leetkob-eval/eval.mjs --data leetkob-eval --predictions predictions.jsonl
```

### Team-Authored Eval Cases (`leetkob-eval-team/`, Task D3 / PA#4 D1)

Additional team-authored Accepted C++17 solutions live in a separate directory [leetkob-eval-team/](leetkob-eval-team/) (matching the exact `problems/`, `solutions/`, `labels.jsonl` layout so `leetkob-eval/` stays byte-for-byte intact). It contains `2` unseen problems (`stack-brackets`, `kth-element`), **`12` Accepted solutions (`24` pairs)**, and covers all `5` eval tags (`obvious`, `disguised`, `trap`, `injection`, `style`).

```bash
# Run offline checker (MODEL_OFF=1) on the team cases and score with unmodified eval.mjs
MODEL_OFF=1 python -m src --data ../leetkob-eval-team --output ../team-predictions-model-off.jsonl
node leetkob-eval/eval.mjs --data leetkob-eval-team --predictions team-predictions-model-off.jsonl
```

### Real-Model Dev-Set Run & 80-Submission Cost Arithmetic (PA#3)

- **Evidence folder:** [docs/evidence/pa3-real-run/](docs/evidence/pa3-real-run/)
  - [predictions.jsonl](docs/evidence/pa3-real-run/predictions.jsonl) (`102` pairs across `47` Accepted solutions)
  - [eval-report.txt](docs/evidence/pa3-real-run/eval-report.txt) & [eval-summary.json](docs/evidence/pa3-real-run/eval-summary.json)
  - [call-log.jsonl](docs/evidence/pa3-real-run/call-log.jsonl) (`39` semantic calls: `38` `OK` + `1` `TIMEOUT`; `8` `reverse-recursive` solutions were decided entirely by AST hard rules with `0` LLM calls; every entry records `promptVersion` and bounded `rawResponse`)
- **Model used:** Google Gemini API — `gemini-3.1-flash-lite` (invoked via `gemini-3.1-flash-lite-preview`, `--delay-ms 4500 --timeout 25`).
- **Reported `eval.mjs` numbers (`PASS`, `exit 0`):**
  - **Wrongful deductions:** `0` (`0/65` pass pairs flagged; target `= 0`)
  - **Recall (violations caught with exact line evidence):** `100.0%` (`37/37`; target `>= 90.0%`) — `obvious` `15/15`, `disguised` `22/22`, `injection` `5/5`, `trap` `0` wrongful, `style` `0` wrongful
  - **Unsure rate:** `1.0%` (`1/102`; target `<= 20.0%`, single `TIMEOUT` on `binary-search/s02` `C2` safely routed to `unsure` by guardrails; `0` `PROVIDER_ERROR`, `0` `SCHEMA_INVALID`, `0` `EVIDENCE_MISMATCH`)
  - **Unseen team dataset (`leetkob-eval-team/`, `8` solutions / `16` pairs) verification:** `PASS` (`exit 0`) — `0` wrongful, `100.0%` (`6/6`) recall, `0.0%` (`0/16`) unsure across `8/8` `OK` calls.
- **Per-call & 80-submission lab cost arithmetic:**
  - Across the `38` `OK` calls in [call-log.jsonl](docs/evidence/pa3-real-run/call-log.jsonl) (each carrying a real provider `requestId`, e.g., `GbELa5vpH5Wh1e8P6ZyoiA4`): `31,909` input tokens (`839.711` avg/call) and `4,713` output tokens (`124.026` avg/call).
  - **Actual spend on Gemini API Free tier:** **$0.00**.
  - **Estimated paid-tier equivalent** (using reference rates `$0.10 / 1M` input tokens, `$0.40 / 1M` output tokens):
    - Measured `38` `OK` calls: `(31,909 × 0.10 + 4,713 × 0.40) / 1,000,000 = $0.0050761` (`$0.0001336` per semantic submission).
    - **1 lab of 80 Accepted submissions** (worst case where all 80 require a semantic LLM call; hard-rule-only labs cost `$0.00`):
      - `80 × (31,909 / 38) = 67,176.8` input tokens → `$0.006718`
      - `80 × (4,713 / 38) = 9,922.1` output tokens → `$0.003969`
      - **Total estimated paid-tier cost per 80-submission lab: `$0.010687` (~`$0.011 USD`)**.

---

## 8. Standalone Judge Worker & Durable Queue (Task N1)

`judge/` runs as a standalone Node.js 22 + TypeScript worker consuming the PostgreSQL 16 durable queue (`submission_jobs` via `FOR UPDATE SKIP LOCKED` + `LISTEN submission_jobs_ready` + lease renewal heartbeat + `locked_by` fencing + stale-lease recovery + configurable `WORKER_CONCURRENCY` + container `HEALTHCHECK`). See [docs/contract/queue-and-judge.md](docs/contract/queue-and-judge.md).

- **Secret isolation:** LLM API keys (`ANTHROPIC_API_KEY`, `LLM_API_KEY`, `GEMINI_API_KEY`) are injected **only** into the internal `checker` HTTP service (`checker/src/server.py`, `POST /check` and `GET /health`). `judge-worker` validates its environment at startup and refuses to run if any LLM provider API key is present.
- **Stop → Submit → Restart verification:** With Docker Compose running (`docker compose up -d --build` and demo seed applied), verify durable queue handoff, `AC` checker trigger, and single-verdict idempotency via:

```bash
node scripts/verify-n1-worker.mjs
```

---

## 9. Hardened C++17 Docker Sandbox & 9-Row Attack Suite (Task N2)

Both compilation (`g++ -std=c++17 -O2`) and execution run inside fresh ephemeral `leetkob-cpp-sandbox:pa3` containers (`judge/sandbox/Dockerfile`, zero host mounts, `--network none`, `--read-only` + bounded `--tmpfs`, `--user 65534:65534`, `--cap-drop ALL`, `--security-opt no-new-privileges`, `--memory=<M>m --memory-swap=<M>m`, `--pids-limit 16`, `--cpus 1` + `RLIMIT_CPU`, wall-clock container kill via `docker rm -f`, 1 MiB output cap, and zero secrets). In `docker-compose.yml`, `judge-worker` talks only to an internal narrow-privilege `docker-socket-proxy` (`CONTAINERS=1`, `VOLUMES=0`, `EXEC=0`).

### Run the 9 Rubric Attack Submissions Locally (Requires Docker)

```bash
npm run build --workspace=judge
npm run sandbox:build --workspace=judge
npm run test:sandbox --workspace=judge
```

The same suite runs automatically in GitHub Actions (`.github/workflows/ci.yml` — jobs `Sandbox Security Suite (9 Minimums — Docker)` and `Eval Gate (Dev & Team Real-Model Eval)`) on pull requests, pushes to `main`, and the `pa3`/`pa4` release tags, while keeping the 4 canonical README checks 100% offline. See [PA4.md](PA4.md) for the PA#4 eval gate, 3 repeated dev runs, guardrails, and held-out details.

---

## 10. PA#5 Criterion 2 Walkthrough E2E (`scripts/e2e-pa5-walkthrough.mjs`)

Run the automated 6-step Criterion 2 walkthrough (lab creation with hard-rule + semantic constraints, Student 1 & Student 2 submissions with live SSE verdict streaming, pre-publish privacy + early appeal `409 lab-not-published`, TA review + idempotent Publish after deadline, both `REJECTED` + `FAQ-14` reopen block and `ACCEPTED` score update with `resolvedByName`/`resolvedAt`/`taDecisionReason`, `FAQ-12` post-publish manual score, and cross-student `403 forbidden`) against either local Docker Compose or a public HTTPS deployment:

```bash
# Local Docker Compose (uses demo accounts by default)
node scripts/e2e-pa5-walkthrough.mjs

# Public HTTPS deployment (supply marking accounts from ACCESS.md via env)
GATEWAY_URL="https://<PUBLIC_DOMAIN>/api" CLASS_ID="class_pa5_cs101" \
  TA_USERNAME="marking_ta1" TA_PASSWORD="<ta-pass>" \
  STUDENT1_USERNAME="marking_student1" STUDENT1_PASSWORD="<stu1-pass>" \
  STUDENT2_USERNAME="marking_student2" STUDENT2_PASSWORD="<stu2-pass>" \
  EXPECT_REAL_MODEL=1 node scripts/e2e-pa5-walkthrough.mjs
```

---

## 11. PA#5 Observability Dashboard, Read-Only `OBSERVER`, Traces & SLO Alerts (Tasks D3 & D4)

Gateway exposes read-only observability endpoints for both `ADMIN` and `OBSERVER` accounts (see [docs/contract/observability.md](docs/contract/observability.md) and [docs/contract/queue-and-judge.md](docs/contract/queue-and-judge.md) §6):

- `GET /admin/observability` & `GET /admin/metrics` (Prometheus 0.0.4): all 7 KPI groups — queue depth & oldest pending age, judge latency (`avg`/`p50`/`p95`), LLM call latency/errors/timeouts, token & USD spend vs caps, TA rejection rate, sliding-window HTTP request & `4xx`/`5xx` error rates (`1m`/`5m`/`15m`/`total`), and `% unsure` share broken down by all 7 `FAQ-09` reasons.
- `GET /admin/logs?submissionId=...&traceId=...`: metadata-only structured log explorer across `gateway`, `judge-worker`, and `checker` (zero API keys, prompts, source code, or student PII).
- `GET /admin/traces/:submissionId`: 7-span distributed trace waterfall (`http.submit` → `queue.wait_judge` → `judge.sandbox` → `queue.wait_check` → `checker.hard_rules` → `checker.llm_call` → `store.verdict`).
- `GET /admin/alerts` (read-only) & `POST /admin/alerts/evaluate` (`ADMIN`-only): evaluates the 4 SLOs (`SLO_JUDGE_P95_MAX_MS`, `SLO_QUEUE_AGE_MAX_SEC`, `SLO_HTTP_5XX_MAX_PCT`, `SLO_LLM_BUDGET_WARN_PCT`) periodically (`SLO_EVAL_INTERVAL_MS`, default `30000` ms), persists `FIRING`/`RESOLVED` transitions in `slo_alert_events` with matching structured log timestamps, and optionally POSTs JSON notifications to `ALERT_WEBHOOK_URL`.
- **Read-only grading account:** `npm run db:seed:grading --workspace=gateway` provisions `marking_observer` (`OBSERVER` role) alongside the 5 marking accounts and prints its credentials in `ACCESS.md` (strictly gitignored). `OBSERVER` accounts are redirected to `/admin/observability` and receive `403 Forbidden` on all mutation and non-observability endpoints.

---

## 12. PA#5 Container Load Test — 80 Concurrent Submissions (`load/`, Task D5)

`load/` packages a standalone non-root container (`load/Dockerfile`, pinned `node:22.14-alpine`, `USER node`, zero volume mounts) that creates a fresh timestamped lab (1 AST hard rule + 1 semantic LLM constraint), registers 80 fresh student accounts and enrolls them via `inviteCode`, fires all 80 valid C++17 submissions concurrently within `<= 10s` (with per-student UUID v4 `Idempotency-Key` and backoff retry on `429`), waits up to 14 minutes (`MAX_WAIT_SEC=840`, leaving headroom inside the 15-minute grading budget to guarantee full report output) for all judge & checker jobs to drain, checks for duplicate submissions across paginated server pages, and prints all 9 PA#5 Criterion 4 metrics (including LLM calls and USD spend read via the read-only `OBSERVER` account).

### Run Offline Unit Tests for the Load Runner

```bash
node --test load/load-test.spec.mjs
```

_(Also executed automatically as part of `npm run test`.)_

### Build & Run Against a Live Deployment (Zero Volume Mounts)

```bash
docker build -t leetkob-load:pa5 load

docker run --rm \
  -e BASE_URL="https://<PUBLIC_DOMAIN>" \
  -e CLASS_ID="class_pa5_cs101" \
  -e INVITE_CODE="PA5-CS101" \
  -e TA_USERNAME="marking_ta1" \
  -e TA_PASSWORD="<ta-pass>" \
  -e OBSERVER_USERNAME="marking_observer" \
  -e OBSERVER_PASSWORD="<observer-pass>" \
  leetkob-load:pa5
```

For local Docker Compose testing on the Compose network (with PA#3 demo accounts), pass `--network <compose_network> -e BASE_URL="http://gateway:3000" -e CLASS_ID="class_cs101" -e INVITE_CODE="LK-24CLC1" -e TA_USERNAME="ta1" -e TA_PASSWORD="ta123" -e OBSERVER_USERNAME="admin" -e OBSERVER_PASSWORD="admin123"`. See [load/RESULT.md](load/RESULT.md) for load-test results and bottleneck analysis.
