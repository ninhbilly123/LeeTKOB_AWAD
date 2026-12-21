# PA#5 Load Test Result — 80 Concurrent Submissions (`load/RESULT.md`)

> **Status:** Round 1 baseline load test **completed live** on `https://leetkob.mangament.io.vn` (`commit 2019242db910`) on **2026-12-21 17:24–17:28 UTC+7** with Docker C++17 sandbox **ON**. The Round 1 bottleneck fix (`docker-compose.prod.yml`: `WORKER_CONCURRENCY 2 → 4`, `MAX_LLM_CALLS_PER_LAB 25 → 200`, `DB_POOL_MAX=15`) is ready locally for PR & VPS redeploy; **Round 2** remains pending Khoa's redeploy so real post-optimization numbers can be measured and recorded verbatim.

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

- **Date & Time (UTC+7):** `2026-12-21 17:24:34 – 17:28:13 UTC+7` (`2026-12-21T10:24:34.200Z` start, `219.00s` total elapsed)
- **Target URL:** `https://leetkob.mangament.io.vn` (`/api`)
- **Deployed Commit SHA (`/api/version`):** `2019242db910`
- **Run ID / Lab ID:** `pa5load_1797848674200_8deddf` / `lab_01b97b14-ef80-4949-bb40-c702fb0dcb5a` (`class_pa5_cs101`)
- **Active Configuration:** `SANDBOX_MODE=docker`, `WORKER_CONCURRENCY=2`, `MAX_LLM_CALLS_PER_LAB=25`, `MAX_LLM_COST_USD_PER_LAB=2`, `MAX_LLM_COST_USD_TOTAL=100`, `CHECKER_TIMEOUT_MS=45000`, model `claude-haiku-4-5-20251001`

### Script Output (Round 1 — Verbatim Metrics)

```text
Run ID: pa5load_1797848674200_8deddf
Lab ID: lab_01b97b14-ef80-4949-bb40-c702fb0dcb5a (class_pa5_cs101)
Server Commit: 2019242db910
1. Accepted:                   80 / 80
2. Reached final judge verdict: 80 / 80 (AC=80, WA=0, TLE=0, MLE=0, RE=0, CE=0, JUDGE_ERROR=0)
3. Failed submissions:         0 (none; 429 retries: 0)
4. Duplicated submissions:     0 (server rows: 80, distinct students: 80)
5. Submit -> judge latency:    p50 = 70.27s (70267 ms) | p95 = 129.33s (129334 ms)
6. Queue drain time:           214.23s (214232 ms) (judge-only: 136.71s (136710 ms); timedOut=false)
7. Reached LLM model:          26
8. Total LLM cost (USD):       $0.238485 [capStatus=EXCEEDED] (input=183300 | output=11037)
9. Total send time (80 reqs):  1.31s (1308 ms) (target <= 10s)
Unsure delta: +54 (overall unsure rate: 29.03%, all 54 = COST_CAP_EXCEEDED)
HTTP 5xx delta: +0 | burst 5xx: 0 | total elapsed: 219.00s
```

### Real SLO Alerts Fired & Resolved During Round 1

| Alert ID | SLO Key | State | Timestamp (UTC / UTC+7) | Measured vs Threshold | Queue Depth / HTTP 5m |
| --- | --- | --- | --- | --- | --- |
| `alt_281ca8c1-b31c-4f7f-9eb8-01590a0ae5e8` | `queue_oldest_pending_age` | `FIRING` | `2026-12-21T10:25:32.927Z` (`17:25:32 UTC+7`) | `58s > 45s` | `queueDepth=80`, `http5mRequests=400` |
| `alt_f9c61e15-a00d-4362-a79b-8b7b02e03aa2` | `judge_latency_p95` | `FIRING` | `2026-12-21T10:26:02.916Z` (`17:26:02 UTC+7`) | `78222ms > 60000ms` | `queueDepth=80`, `http5mRequests=413` |
| `alt_3fa7e470-3c09-4984-9f75-6d1aa439d934` | `queue_oldest_pending_age` | `RESOLVED` | `2026-12-21T10:28:32.921Z` (`17:28:32 UTC+7`) | `0s <= 45s` | `queueDepth=0`, `http5mRequests=499` (log `log_595b9cec-c2e8-4416-98a6-c3fd5fb30804`) |

- `webhookDelivered: false` on all events (`ALERT_WEBHOOK_URL` is not configured in production `.env`).

### Observability Snapshot (Post-Drain, `2026-12-21T10:51:06.703Z`)

- **Queue:** `totalDepth=0`, `judgeFailed=0`, `checkFailed=0`
- **HTTP:** `total=3357 requests`, `status4xx=11 (0.33%)`, `status5xx=0 (0%)`, `latencyP50Ms=1`, `latencyP95Ms=104`
- **LLM (all labs):** `totalCalls=38` (`38 OK`, `0` errors/timeouts), `latencyAvgMs=5146`, `latencyP50Ms=5473`, `latencyP95Ms=7761`
- **Unsure:** `54 / 186 findings (29.03%)`, **100% caused by `COST_CAP_EXCEEDED`** (`MODEL_UNSURE=0`, `SCHEMA_INVALID=0`, `EVIDENCE_MISMATCH=0`, `TIMEOUT=0`, `PROVIDER_ERROR=0`)
- **Total budget used:** `$0.265741 / $100.00 (0.27%)`

### Observability Dashboard Screenshot (Round 1)

- _[User screenshot placeholder: attach `load/screenshots/round1-dashboard.png` captured from `/admin/observability` using `marking_observer`]_

### What Saturated First (Bottleneck Analysis)

1. **Primary bottleneck — `judge-worker` concurrency (`WORKER_CONCURRENCY=2`) & strict `JUDGE`-before-`CHECK` queue ordering:**
   - Gateway HTTP handled the 80-submission burst effortlessly (`1.31s` total send time, `p50=1ms`, `p95=104ms`, `0% 5xx`), Docker C++17 sandbox took `3.3–3.8s`, AST hard rules took `3ms`, and `claude-haiku-4-5-20251001` averaged `5.15s`.
   - With only **2 worker slots**, queue depth immediately reached **80** and stayed saturated for over 3.5 minutes:
     - Earliest submission (`sub_e32dcb15-4e13-4c68-b582-03077cf4bbbe`, trace `b885d91e-b002-4bd9-9b22-5ec998fef0b1`): `http.submit=51ms`, `queue.wait_judge=79ms`, `judge.sandbox=3782ms`, **`queue.wait_check=131675ms`**, `checker.hard_rules=3ms`, `checker.llm_call=5473ms` (`$0.007658`, `msg_6e9a792450cf47849eb7c67d8630011c`), `store.verdict=10ms` (`total=141088ms`).
     - Latest submission (`sub_d3f4ccd4-5ec4-4d2a-9121-b1acd59adc79`, trace `8b47c65d-1179-4c29-a331-c6523ba0498c`): `http.submit=166ms`, **`queue.wait_judge=131212ms`**, `judge.sandbox=3302ms`, **`queue.wait_check=77552ms`**, `checker.hard_rules=3ms`, `store.verdict=7ms` (`total=212253ms`, skipped LLM due to `COST_CAP_EXCEEDED`).
   - Both `queue_oldest_pending_age` (`58s > 45s`) and `judge_latency_p95` (`78222ms > 60000ms`) SLO alerts fired during the burst.
2. **Secondary bottleneck — Leftover PA#4 `MAX_LLM_CALLS_PER_LAB=25` default in `docker-compose.prod.yml`:**
   - Although `docker-compose.yml` defaults to `200`, `docker-compose.prod.yml` still defaulted to `25`.
   - As a result, `54 / 80` (`67.5%`) submissions in the Round 1 lab degraded to `unsure (COST_CAP_EXCEEDED)`, driving overall unsure rate to **`29.03%`**.
   - Actual production cost on `claude-haiku-4-5-20251001` was **`$0.238485` for 26 calls** (`~$0.00917` avg/call). A full 80-submission semantic check would cost `~$0.73`, safely below `MAX_LLM_COST_USD_PER_LAB=2.0`.
3. **Concurrency bug discovered — TOCTOU cap overshoot (`26` vs `25`):**
   - With `WORKER_CONCURRENCY=2`, **26** calls reached the LLM despite `MAX_LLM_CALLS_PER_LAB=25` (`+1` overshoot) because both workers checked `usage.labCalls >= 25` simultaneously before recording into `model_call_logs`. Logged as a follow-up item in [2026-12-21-queue-saturation-and-llm-cap.md](../docs/postmortem/2026-12-21-queue-saturation-and-llm-cap.md).

---

## 3. Optimization Change Based on Round 1 Evidence

- **Branch / Commit:** `fix/pa5-worker-concurrency-and-llm-cap` _(pending user approval to commit/push & Khoa's VPS redeploy)_
- **What changed in `docker-compose.prod.yml` and why:**
  1. `WORKER_CONCURRENCY: ${WORKER_CONCURRENCY:-4}` (was `2`) — doubles parallel sandbox/checker throughput to cut `queue.wait_judge` and `queue.wait_check` latency and drain time.
  2. `MAX_LLM_CALLS_PER_LAB: ${MAX_LLM_CALLS_PER_LAB:-200}` (was `25`) — aligns production with `docker-compose.yml` so an 80-submission lab completes semantic checking instead of routing 54/80 submissions to `COST_CAP_EXCEEDED`; `MAX_LLM_COST_USD_PER_LAB=2.0` still caps per-lab spend.
  3. `DB_POOL_MAX: ${DB_POOL_MAX:-15}` — explicitly sized on `judge-worker` to support 4 concurrent worker slots + listener/heartbeat queries safely.

---

## 4. Round 2 — Post-Optimization Verification Run (Pending Khoa's VPS Redeploy)

> **Not yet executed.** Once `fix/pa5-worker-concurrency-and-llm-cap` is merged and Khoa runs `git pull` + `./deploy/deploy.sh` on the VPS (verifying `.env` does not override `WORKER_CONCURRENCY=2` or `MAX_LLM_CALLS_PER_LAB=25`), re-run `docker run --rm ... leetkob-load:pa5` and paste verbatim results below.

- **Date & Time (UTC+7):** _[Pending redeploy]_
- **Target URL:** `https://leetkob.mangament.io.vn`
- **Deployed Commit SHA (`/api/version`):** _[Pending redeploy]_
- **Target:** `80/80` completed in `< 15 min`, `0` duplicates, `0` `5xx`, reduced `p50`/`p95` and queue drain time, and `80/80` (or near-80) semantic checks completing under `$2.00`.

### Script Output (Round 2)

```text
[Pending Round 2 execution after VPS redeploy]
```

### Observability Dashboard Screenshot (Round 2)

- _[Pending: attach `load/screenshots/round2-dashboard.png`]_
