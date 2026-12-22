# PA#5 — Final Build, Running and Observed

- **Project:** LeeTKOB, CSC13114 — Advanced Web Application Development.
- **Public repository:** [https://github.com/ninhbilly123/LeeTKOB_AWAD](https://github.com/ninhbilly123/LeeTKOB_AWAD)
- **Submission tag:** [`pa5`](https://github.com/ninhbilly123/LeeTKOB_AWAD/tree/pa5)
- **Team:**
  - Nguyễn Nhật Duy (`23120244`) — Version/Rollback Tooling, Appeals & SSE Walkthrough, Unified Logs/Traces, Observability Dashboard & SLO Alerts, 80-Submission Load Runner & Incident Post-Mortem (`D1`–`D6`)
  - Huỳnh Đăng Khoa (`23120285`) — Checker Structured Logs/Trace Spans/Redaction, 80-Way Concurrency Hardening, Production VPS Deployment, Rollback Rehearsal & Grading Seed (`K1`–`K2`)
  - Phạm An Ninh (`23120314`) — Marking Access Verification, Live 6-Step & Zero-Leak Observability Audit, Walkthrough Recording, Submission Handover (`PA5.md`, `AI-LOG.md`, `SELF_ASSESSMENT_REPORT.md`) & Packaging (`N1`–`N2`)
- **Self-assessment:** [SELF_ASSESSMENT_REPORT.md](SELF_ASSESSMENT_REPORT.md) (**`100 / 100`** claimed)
- **AI log:** [AI-LOG.md](AI-LOG.md)
- **Dedicated marking credentials:** Included in `ACCESS.md` **inside the submission ZIP** (listed in [`.gitignore`](.gitignore) and never committed to Git; verified `git ls-files ACCESS.md` is empty).

---

## 1. Public Deployment & Version Identification

- **Public HTTPS URL:** [https://leetkob.mangament.io.vn](https://leetkob.mangament.io.vn)
- **Version endpoint:** [`GET https://leetkob.mangament.io.vn/api/version`](https://leetkob.mangament.io.vn/api/version) (returns `{ "commit": "<12-char-sha>", "buildTime": "<utc-iso>", "service": "leetkob-gateway" }` matching `git rev-parse --short=12 pa5`)
- **Health endpoint:** [`GET https://leetkob.mangament.io.vn/api/health`](https://leetkob.mangament.io.vn/api/health) (returns `HTTP 200 {"status":"ok","persistence":"postgres","commit":"<12-char-sha>"}`)
- **UI footer:** Every page renders [`web/src/components/AppFooter.tsx`](web/src/components/AppFooter.tsx) displaying `Build: <short-sha>` embedded at image build time via `VITE_APP_COMMIT_SHA` from `deploy/deploy.sh`.
- **Production LLM model & measured lab cost:** `claude-haiku-4-5-20251001` via `https://api.mwapi.dev` (`LLM_PROVIDER=anthropic`); real Round 2 80-submission lab cost measured directly from `model_call_logs` / Dashboard = **`$0.744919`** (`565,124` input / `35,959` output tokens across `80/80 OK` calls, `~$0.00931/call`).
- **Marking window posture:** The public deployment remains up and pinned strictly to tag `pa5` throughout the marking window (no post-deadline redeploy or commit changes).

---

## 2. Deployment, Configuration Locations & Rollback Procedure

Full operational documentation lives in [`deploy/README.md`](deploy/README.md).

### 2.1 One-Command Production Deployment (`deploy/deploy.sh`)

Our public VPS runs behind a Cloudflare Named Tunnel forwarding HTTPS `https://leetkob.mangament.io.vn` to Nginx on loopback `127.0.0.1:8080` (`DEPLOY_MODE=tunnel`; Caddy automatic Let's Encrypt HTTPS is also supported via default `DEPLOY_MODE=https`):

```bash
git checkout pa5
DEPLOY_MODE=tunnel ./deploy/deploy.sh
```

[`deploy/deploy.sh`](deploy/deploy.sh) automatically performs 6 steps in a single command:
1. Captures `APP_COMMIT_SHA="$(git rev-parse --short=12 HEAD)"` and `APP_BUILD_TIME` (UTC) for both `gateway` (`/api/version`, `/api/health`) and `web` (`AppFooter`).
2. Preserves currently running `leetkob-{gateway,web,checker,judge-worker}:latest` images as `:previous` and records `deploy/backups/previous-release.env`.
3. Takes a `pg_dump -Fc` snapshot into `deploy/backups/leetkob-<timestamp>-<prev-sha>.dump` before any migration runs.
4. Builds the isolated C++17 sandbox image (`leetkob-cpp-sandbox:pa3`, `SANDBOX_MODE=docker`).
5. Builds and starts the production stack (`docker-compose.yml` + `docker-compose.prod.yml`), running forward migrations via one-shot `gateway-migrate`.
6. Polls `/healthz`, `/api/health`, and `/api/version` until healthy and verifies `commit === APP_COMMIT_SHA`.

### 2.2 Where Configuration Lives per Environment

| Environment | Configuration Location | Secret Handling & Notes |
| --- | --- | --- |
| **Local development** | `.env` at repository root (copied from [`.env.example`](.env.example), ignored by Git) | Never committed; defaults `APP_COMMIT_SHA=dev`, `PERSISTENCE_MODE=postgres` (auto-switches to `memory` under Jest). |
| **GitHub Actions CI** | Repository Secrets (`ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`) + [`.github/workflows/ci.yml`](.github/workflows/ci.yml) | Fork PRs receive no secrets and fail closed on `Eval Gate`; `Quality Gate` and `Sandbox Security Suite` run 100% offline. |
| **Production VPS** | `.env` (`chmod 600`) at repo root on VPS (copied from [`deploy/.env.prod.example`](deploy/.env.prod.example)) | Only container `checker` receives `ANTHROPIC_API_KEY`; `judge-worker` hard-fails at startup if any LLM key is present; `deploy/backups/` and `ACCESS.md` are gitignored. |

### 2.3 Going Back to the Previous Release (`deploy/rollback.sh`)

**Fast image rollback (< 15s, no rebuild, no forward migration):**
```bash
DEPLOY_MODE=tunnel ./deploy/rollback.sh
```

[`deploy/rollback.sh`](deploy/rollback.sh) tags the failing `:latest` images as `:failed` (preserving evidence for post-mortem), restores `:previous` → `:latest`, restarts `gateway`, `web`, `checker`, and `judge-worker` with `--no-build --no-deps`, and verifies `/healthz`, `/api/health`, and `/api/version`. To roll back to any arbitrary git tag or SHA, run `DEPLOY_MODE=tunnel ./deploy/rollback.sh --ref <tag-or-sha>`. If a release included a backward-incompatible migration, undo it via `migrate.cli.js down` or restore the pre-deploy dump in `deploy/backups/` (documented in [`deploy/README.md` §4](deploy/README.md#4-khôi-phục-về-bản-trước-deployrollbacksh)).

- **Live rollback rehearsal verified on VPS (`2026-12-21`):**
  - Before rollback: `{"commit":"2019242db910","buildTime":"2026-12-21T02:46:59Z","service":"leetkob-gateway"}`
  - After `DEPLOY_MODE=tunnel ./deploy/rollback.sh` (`11.8s`, `4/4` containers healthy, pre-deploy dump saved at `deploy/backups/leetkob-20261221T024945Z-2019242db910.dump`): `{"commit":"2019242db910","buildTime":"2026-12-20T02:35:26Z","service":"leetkob-gateway"}`
  - After re-deploying forward (`DEPLOY_MODE=tunnel ./deploy/deploy.sh`): `{"commit":"2019242db910","buildTime":"2026-12-21T02:53:38Z","service":"leetkob-gateway"}`

---

## 3. Product Owners' FAQ Entries Relied On (Criterion 2)

Our deployment implements and enforces the following entries from [`docs/proposal/FAQ.md`](docs/proposal/FAQ.md) (verified end-to-end by [`scripts/e2e-pa5-walkthrough.mjs`](scripts/e2e-pa5-walkthrough.mjs) on `https://leetkob.mangament.io.vn`):

| FAQ Entry | Rule Enforced in LeeTKOB | Implementation / Contract Reference |
| :---: | --- | --- |
| **[FAQ-02](docs/proposal/FAQ.md#faq-02)** | Students may resubmit before the deadline; the **last submission before deadline** (`is_counting = TRUE`) is graded. Students see overall and per-test verdicts live without reload (SSE `snapshot → update → done`), never test inputs/outputs. | `gateway/src/submissions/submission-events.service.ts`, `web/src/pages/student/StudentLabSolvePage.tsx` |
| **[FAQ-06](docs/proposal/FAQ.md#faq-06)** | Constraints, deductions, and the LLM review notice are visible to students when submitting; comments and student PII are stripped before model calls. | `gateway/src/labs/labs.service.ts`, `checker/src/sanitizer.py` |
| **[FAQ-08](docs/proposal/FAQ.md#faq-08)** | Before **Publish**, students see **zero** constraint verdicts, evidence, or deductions. After **Publish**, confirmed deductions, evidence lines, and reasons appear. | `gateway/src/submissions/submissions.service.ts`, `docs/contract/reviews-and-results.md` |
| **[FAQ-09](docs/proposal/FAQ.md#faq-09)** | `unsure` findings require an explicit TA decision (`PASS` or `VIOLATION`); confirming `VIOLATION` requires `>= 1` evidence line. | `gateway/src/submissions/submissions.controller.ts`, DB `CHECK` in migration `0001` |
| **[FAQ-10](docs/proposal/FAQ.md#faq-10)** | Review queue includes 100% of `violation`, 100% of `unsure`, and a server-seeded uniform random `ceil(10%)` sample of `pass` findings (`HMAC-SHA256(labs.sample_seed, findingId)`). | `gateway/src/submissions/pass-sampling.ts`, migration `0005` |
| **[FAQ-11](docs/proposal/FAQ.md#faq-11)** | Accepted score = `max(0, 10 − sum of unique confirmed constraint deductions)`; non-Accepted = `0` (optional audited manual score override per FAQ-04). | `gateway/src/submissions/submissions.service.ts` |
| **[FAQ-12](docs/proposal/FAQ.md#faq-12)** | **Publish** is atomic (`FOR UPDATE` transaction), idempotent on repeat clicks, and allowed **only** when (1) the lab deadline has passed and (2) zero counted submissions are unjudged/unchecked and zero review-queue items remain `PENDING_REVIEW` (otherwise `409 Conflict`). Post-publish overrides require an audit reason. | `gateway/src/persistence/postgres.store.ts` (`publishLabAtomic`) |
| **[FAQ-13](docs/proposal/FAQ.md#faq-13)** | After Publish, students may appeal individual confirmed deductions within **7 days** (appealing before Publish returns `409 lab-not-published`; appealing another student's submission returns `403 forbidden`). | `gateway/src/submissions/submissions.service.ts`, `StudentLabSolvePage.tsx` |
| **[FAQ-14](docs/proposal/FAQ.md#faq-14)** | Both **Reject** and **Accept** decisions require a TA reason and record author (`resolvedByName`) and timestamp (`resolvedAt`). **Rejected appeals cannot be reopened** (`409 appeal-already-exists` / `409 appeal-already-resolved`); an **Accepted** appeal dismisses the finding (`DISMISSED_PASS`), removes the deduction, and updates the published score immediately. | `gateway/src/persistence/postgres.store.ts` (`createGradeAppeal`, `resolveGradeAppeal`), `UNIQUE(finding_id)` |

---

## 4. Observability Tools (Read-Only `OBSERVER` Access)

Sign in with the dedicated read-only **`marking_observer`** account in `ACCESS.md` (`OBSERVER` role — all mutation and non-observability routes return `403 Forbidden`, contract in [`docs/contract/observability.md`](docs/contract/observability.md)):

- **Observability Dashboard, Log Explorer, Trace Waterfall & Alert History UI:** [https://leetkob.mangament.io.vn/admin/observability](https://leetkob.mangament.io.vn/admin/observability)
  - **Dashboard KPIs (`GET /api/admin/observability`):** Sliding-window HTTP request rate & 4xx/5xx error rates (`1m`/`5m`/`15m`/`total`), queue depth & oldest pending job age, judge latency (`avg`/`p50`/`p95` + sandbox `avg`/`p95`), model calls (count, latency `avg`/`p50`/`p95`, errors & timeouts), `% unsure` share with 7-code breakdown, and token spend vs per-lab (`$2.00`) & global (`$100.00`) caps.
  - **Structured Log Explorer (`GET /api/admin/logs?submissionId=<id>`):** Search across all 3 services (`gateway`, `judge-worker`, `checker`) by a single `submissionId` or `traceId` with structured fields (`ts`, `level`, `service`, `traceId`, `requestId`, `submissionId`, `event`, `durationMs`, `metadata`). Metadata-only: never exposes API keys, `sanitized_prompt`, `raw_response`, `sourceCode`, or student PII (`0` leaks verified live).
  - **Distributed Trace Waterfall (`GET /api/admin/traces/<submissionId>`):** Crosses the PostgreSQL queue into `judge-worker` and `checker` across 7 ordered spans (`http.submit` → `queue.wait_judge` → `judge.sandbox` → `queue.wait_check` → `checker.hard_rules` → `checker.llm_call` [model, input/output tokens, USD cost, provider request ID] → `store.verdict`).
  - **SLO Status & Alert History (`GET /api/admin/alerts`):** Live `OK`/`BREACHING` status of all 5 SLOs plus persisted `FIRING`/`RESOLVED` transition history.
- **Prometheus Metrics Endpoint:** [`GET https://leetkob.mangament.io.vn/api/admin/metrics`](https://leetkob.mangament.io.vn/api/admin/metrics) (`text/plain; version=0.0.4`, Bearer token required).

---

## 5. Service Level Objectives (SLOs) & Alerting

Evaluated periodically every `30s` by [`gateway/src/observability/slo-alert.service.ts`](gateway/src/observability/slo-alert.service.ts), persisted to `slo_alert_events` (migration `0006`), logged as structured JSON in `observability_logs`, and dispatchable to a webhook via `ALERT_WEBHOOK_URL`:

| SLO Key | Objective & Alert Condition | Threshold | Live Firing / Webhook Proof (UTC / UTC+7) |
| --- | --- | --- | --- |
| `judge_latency_p95` | **95% of judged submissions in the rolling `15m` window (`SLO_WINDOW_SEC=900`) complete within `<= 60s`** (`recentWindow.endToEndP95Ms <= 60000 ms`, auto-resolving once bursts age out) | `60,000 ms` | Round 1: **`FIRING`** (`alt_f9c61e15-a00d-4362-a79b-8b7b02e03aa2`, `78,222 ms`, `2026-12-21T10:26:02.916Z`).<br>Post-PR #79 (`5709f8adf966`, Discord webhook ON): **`RESOLVED`** (`alt_ae6a7fbf-9b5f-49bf-a198-fb7cb13fdb1f`, `08:41:27.727Z`, **`webhookDelivered=true`**, log `log_044e11bb-6839-4aec-b7e3-58a602dd3e46`); Round 3 **`FIRING`** (`alt_44200bfe-f72b-4e41-b957-771704a34a7c`, `67,275 ms`, `08:55:27.723Z`, **`webhookDelivered=true`**, log `log_71577ed9-c0ee-4901-85a0-10c3f89d3fb8`). |
| `queue_oldest_pending_age` | **Oldest pending `JUDGE`/`CHECK` job waits `<= 45s`** | `45 s` | Round 1 & 2: `FIRING` → `RESOLVED` (`alt_281ca8c1...` → `alt_3fa7e470...`, `alt_898bf952...` → `alt_86ca5888...`).<br>Round 3 (Discord webhook ON): **`FIRING`** (`alt_bc9bd66a-8a9e-4a9d-a003-21793c46f986`, `71s`, `2026-12-22T08:55:28.204Z`, **`webhookDelivered=true`**, log `log_4add9b3f-63ed-4e99-997f-f84512b71877`) → **`RESOLVED`** (`alt_cd5a8a6a-868c-4f9c-9791-66bde06652f5`, `0s`, `08:58:57.741Z`, **`webhookDelivered=true`**, log `log_d4a8dc4d-fd91-4eea-84c7-d78e004c20dc`). |
| `http_5xx_error_rate` | **5-minute Gateway HTTP `5xx` error rate `< 1%`** (min `10` requests) | `1.0%` | Remained `OK` (`0%` `5xx` across all 3 80-submission bursts & walkthrough). |
| `llm_budget_spend` | **Cumulative LLM spend `< 80%`** of global `$100.00` cap | `80.0%` | Remained `OK` (`1.77%` / `$1.7732` of `$100.00` across all 3 load runs + walkthroughs). |
| `unsure_rate` | **Rolling `15m` share of constraint findings rated `unsure` `< 20%`** (min `10` findings, `SLO_UNSURE_MAX_PCT=20.0`, `SLO_UNSURE_MIN_FINDINGS=10`, tracking `COST_CAP_EXCEEDED` spikes) | `20.0%` | Added in [PR #79](https://github.com/ninhbilly123/LeeTKOB_AWAD/pull/79) (`5709f8adf966`, Follow-up #6): live on VPS (`0%` / `0/160` findings during Round 3) and verified for `FIRING`/`RESOLVED` + `COST_CAP_EXCEEDED` spike detection in `gateway/test/observability-d4.contract.spec.ts`. |

---

## 6. Load Test (80 Concurrent Submissions) & Results

- **Full results, bottlenecks, optimization commit & dashboard screenshots:** [`load/RESULT.md`](load/RESULT.md)
- **Standalone non-root container command (zero mounts, network access only, using `ACCESS.md` credentials):**

```bash
docker build -t leetkob-load:pa5 load

docker run --rm \
  -e BASE_URL="https://leetkob.mangament.io.vn" \
  -e CLASS_ID="class_pa5_cs101" \
  -e INVITE_CODE="PA5-CS101" \
  -e TA_USERNAME="marking_ta1" \
  -e TA_PASSWORD="<marking_ta1_password>" \
  -e OBSERVER_USERNAME="marking_observer" \
  -e OBSERVER_PASSWORD="<marking_observer_password>" \
  leetkob-load:pa5
```

- **Summary of live public runs (Docker C++17 sandbox ON throughout):**
  - **Round 1 (`2019242db910`, `WORKER_CONCURRENCY=2`, `MAX_LLM_CALLS_PER_LAB=25`):** `80/80 AC`, `0` failed, `0` `5xx`, `0` duplicates, `1.31s` burst, `p50=70.27s`, `p95=129.33s`, judge drain `136.71s`, full drain `214.23s`, `26/80` reached LLM (`$0.238485`, `EXCEEDED`), `+54 unsure (COST_CAP_EXCEEDED)`.
  - **Optimization commit:** [`7b53a88`](https://github.com/ninhbilly123/LeeTKOB_AWAD/commit/7b53a88) (merged in [PR #76](https://github.com/ninhbilly123/LeeTKOB_AWAD/pull/76) as `7041f290c629`): raised `WORKER_CONCURRENCY` `2 → 4`, aligned `MAX_LLM_CALLS_PER_LAB` `25 → 200`, and set `DB_POOL_MAX=15` on `judge-worker`.
  - **Round 2 (`7041f290c629`, `WORKER_CONCURRENCY=4`, `MAX_LLM_CALLS_PER_LAB=200`):** **`80/80 AC`**, **`0` failed**, **`0` `5xx`**, **`0` duplicates**, **`1.80s` burst (`<= 10s`)**, `p50=54.02s (-23.1%)`, `p95=99.03s (-23.4%)`, judge drain `105.36s (-22.9%)`, full drain **`267.62s` (`4m 28s`, `< 15 min`)**, **`80/80` LLM OK (`$0.744919`, `capStatus=OK`)**, **`+0 unsure`**, earliest trace `20.59s` (`6.85×` faster).
  - **Round 3 (`5709f8adf966`, [PR #79](https://github.com/ninhbilly123/LeeTKOB_AWAD/pull/79) + Discord webhook ON):** **`80/80 AC`**, **`0` failed**, **`0` `5xx`**, **`0` duplicates**, **`1.36s` burst**, `p50=53.70s`, `p95=98.63s`, full drain **`268.42s` (`4m 28s`)**, **`80/80` LLM OK (`$0.745511`, `capStatus=OK`)**, **`80/80` complete 7-span traces**, **`+0 unsure`**, live Discord `FIRING`/`RESOLVED` alerts (`webhookDelivered=true`), and **live mid-burst dashboard screenshot** captured during the run at `queueDepth=45`, `oldestPendingAgeSec=136s` ([`load/screenshots/round3-mid-burst-dashboard.png`](load/screenshots/round3-mid-burst-dashboard.png)).

---

## 7. Incident Post-Mortem & Walkthrough Recording

- **Incident Post-Mortem (all 7 sections, real Round 1 load-test incident):** [`docs/postmortem/2026-12-21-queue-saturation-and-llm-cap.md`](docs/postmortem/2026-12-21-queue-saturation-and-llm-cap.md)
  - Covers the real queue saturation (`queueDepth=80`, `queue_oldest_pending_age` & `judge_latency_p95` SLO breaches), premature `MAX_LLM_CALLS_PER_LAB=25` degradation (`54/80 unsure`), and `26`-vs-`25` TOCTOU cap overshoot, with verbatim timeline IDs matching live `/admin/alerts` and `observability_logs`, 5-Why analysis, PR #76 fix verified in Rounds 2 & 3, and **all `6 / 6` owned follow-up items `Done`** (including all `3` detection & concurrency-correctness improvements `#4` Discord webhook live, `#5` anti-TOCTOU reservation + 4-slot concurrent test, and `#6` rolling `15m` `judge_latency_p95` + 5th SLO `unsure_rate` + contract tests in [PR #79](https://github.com/ninhbilly123/LeeTKOB_AWAD/pull/79)).
- **Walkthrough Recording (`<= 10 min`, continuous screen recording on `https://leetkob.mangament.io.vn` recorded after tagging & deploying `pa5`):**
  - **Public Google Drive folder (Anyone with the link — Viewer):** [https://drive.google.com/drive/folders/1m_e5LRtb2HzhnMStqZdCeSrAet62Gglb](https://drive.google.com/drive/folders/1m_e5LRtb2HzhnMStqZdCeSrAet62Gglb)
