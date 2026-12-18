# PA#5 Load Test Result — 80 Concurrent Submissions (`load/RESULT.md`)

> **Status:** Load-test container (`load/Dockerfile` + `load/load-test.mjs` + `load/solutions.mjs`) is built and unit-verified offline (`node --test load/load-test.spec.mjs`). PR #73 (`D4`: read-only `OBSERVER` + Observability Dashboard) is merged on `main`; live VPS Round 1 & Round 2 measurements against `https://leetkob.mangament.io.vn/` will be recorded below once deployed to the public VPS.

---

## 1. Exact Re-Runnable Container Command (Zero Volume Mounts)

Build the standalone non-root load-test container (pinned `node:22.14-alpine`, `USER node`, zero `-v` mounts):

```bash
docker build -t leetkob-load:pa5 load
```

Run against the public HTTPS deployment using only network access and environment variables (marking credentials from `ACCESS.md`):

```bash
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

- **Sandbox posture:** Docker C++17 sandbox (`SANDBOX_MODE=docker`, `leetkob-cpp-sandbox:pa3`, `--network none`, `--read-only`, `--user 65534:65534`, `--cap-drop ALL`, `--pids-limit 16`, `--memory`) remains **ON** throughout every run.
- **Re-runnability:** Each execution creates a brand-new timestamped lab (`PA5 Load Test (80x) pa5load_<ts>_<hex>`) with 1 AST hard rule (`C1`) and 1 semantic LLM constraint (`C2`), registers 80 fresh student accounts before starting the 10-second burst timer, and sends all 80 submissions concurrently with distinct UUID v4 `Idempotency-Key` headers.

---

## 2. Round 1 — Baseline Public Deployment Run (Pre-Optimization)

- **Date & Time (UTC+7):** _[Pending live VPS run after D4 deploy]_
- **Target URL:** `https://leetkob.mangament.io.vn`
- **Deployed Commit SHA (`/api/version`):** _[Pending]_
- **Active Configuration:** `SANDBOX_MODE=docker`, `WORKER_CONCURRENCY=2`, `DB_POOL_MAX=15`, `MAX_LLM_CALLS_PER_LAB=<value>`, `CHECKER_MIN_INTERVAL_MS=300`

### Script Output (Round 1)

```text
[Paste verbatim stdout from `docker run --rm ... leetkob-load:pa5` here]
```

### Observability Dashboard Screenshot (Taken During Round 1 Load)

- _[Attach screenshot at `load/screenshots/round1-dashboard.png` taken at peak queue depth during Round 1]_

### What Saturated First (Bottleneck Analysis)

- **First saturated resource:** _[Record exact resource observed from Dashboard + `docker stats` + logs: e.g., judge worker concurrency, VPS CPU/RAM, Docker daemon container startup latency, DB pool, or LLM provider rate limit / per-lab cost cap]_
- **Evidence:** _[Queue depth / oldestPendingAgeSec / sandbox p95 / LLM latency & status breakdown / SLO alert timestamp]_

---

## 3. Optimization Commit Based on Round 1 Evidence

- **Commit SHA / PR:** _[Link exact commit created specifically to address the Round 1 bottleneck]_
- **What changed and why:** _[Describe the concrete parameter/code fix targeting the saturated component]_

---

## 4. Round 2 — Post-Optimization Verification Run (Target: 80/80 < 15 min, 0 duplicates, 0 5xx)

- **Date & Time (UTC+7):** _[Pending live VPS run after optimization deploy]_
- **Target URL:** `https://leetkob.mangament.io.vn`
- **Deployed Commit SHA (`/api/version`):** _[Pending]_

### Script Output (Round 2)

```text
[Paste verbatim stdout from `docker run --rm ... leetkob-load:pa5` here]
```

### Observability Dashboard Screenshot (Taken During Round 2 Load)

- _[Attach screenshot at `load/screenshots/round2-dashboard.png`]_

### Cost Cap & `unsure` Notes

- _[Document exact `modelCalls`, `totalEstimatedCostUsd` read from `GET /admin/observability` / `model_call_logs`, and explain clearly if `MAX_LLM_CALLS_PER_LAB` or `MAX_LLM_COST_USD_PER_LAB` routed overflow submissions to `unsure (COST_CAP_EXCEEDED)` as designed.]_
