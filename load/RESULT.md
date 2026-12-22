# PA#5 Load Test Result — 80 Concurrent Submissions (`load/RESULT.md`)

> **Status:** **Round 1** (baseline, commit `2019242db910`), **Round 2** (post-optimization, PR #76 / commit `7041f290c629`), and **Round 3** (post-detection-follow-ups, PR #79 / commit `5709f8adf966`, with live Discord `ALERT_WEBHOOK_URL` enabled and mid-burst dashboard screenshot captured at `queueDepth=45`) **all completed live** on `https://leetkob.mangament.io.vn` with Docker C++17 sandbox **ON**. Both post-fix runs achieved **`80/80 AC`**, **`0` errors / `0` `5xx` / `0` duplicates**, **`80/80` LLM checks (`$0.745`, `capStatus=OK`)**, **`+0 unsure`**, and **`~4m 28s` full drain** (well under `15 min`).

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

- _Round 1 dashboard was not captured live during the burst; see the **live mid-burst** screenshot from Round 3 in Section 5 (`screenshots/round3-mid-burst-dashboard.png`, captured at `queueDepth=45`, `oldestPendingAgeSec=136s`, `BREACHING` SLOs) and the post-Round-2 screenshot in Section 4 (`screenshots/round2-dashboard.jpg`), both of which preserve all 3 Round 1 SLO alert events (`alt_281ca8c1...`, `alt_f9c61e15...`, `alt_3fa7e470...`) and the Round 1 lab row (`26` calls, `$0.238485`)._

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

- **Branch / PR / Commit:** `fix/pa5-worker-concurrency-and-llm-cap` — commit `7b53a88`, merged in **PR #76** (`7041f290c629`) and deployed at `2026-12-21T11:40:59Z` (`18:40:59 UTC+7`)
- **What changed in `docker-compose.prod.yml` and why:**
  1. `WORKER_CONCURRENCY: ${WORKER_CONCURRENCY:-4}` (was `2`) — doubles parallel sandbox/checker throughput to cut `queue.wait_judge` and `queue.wait_check` latency and drain time.
  2. `MAX_LLM_CALLS_PER_LAB: ${MAX_LLM_CALLS_PER_LAB:-200}` (was `25`) — aligns production with `docker-compose.yml` so an 80-submission lab completes semantic checking instead of routing 54/80 submissions to `COST_CAP_EXCEEDED`; `MAX_LLM_COST_USD_PER_LAB=2.0` still caps per-lab spend.
  3. `DB_POOL_MAX: ${DB_POOL_MAX:-15}` — explicitly sized on `judge-worker` to support 4 concurrent worker slots + listener/heartbeat queries safely.

---

## 4. Round 2 — Post-Optimization Verification Run (PASS: 80/80 in 4m 28s, 0 dup, 0 5xx)

- **Date & Time (UTC+7):** `2026-12-21 19:01:59 – 19:06:32 UTC+7` (`2026-12-21T12:01:59.094Z` start, `272.54s` total elapsed)
- **Target URL:** `https://leetkob.mangament.io.vn` (`/api`)
- **Deployed Commit SHA (`/api/version`):** `7041f290c629` (PR #76)
- **Run ID / Lab ID:** `pa5load_1797854519094_486343` / `lab_9d620360-6f73-4735-bbdc-765932cfb733` (`class_pa5_cs101`)
- **Active Configuration:** `SANDBOX_MODE=docker`, `WORKER_CONCURRENCY=4`, `MAX_LLM_CALLS_PER_LAB=200`, `MAX_LLM_COST_USD_PER_LAB=2`, `MAX_LLM_COST_USD_TOTAL=100`, `DB_POOL_MAX=15`, model `claude-haiku-4-5-20251001`

### Script Output (Round 2 — Verbatim)

```text
Run Timestamp (UTC):      2026-12-21T12:01:59.094Z
Target API URL:           https://leetkob.mangament.io.vn/api
Server Commit:            7041f290c629
Run ID / Lab ID:          pa5load_1797854519094_486343 / lab_9d620360-6f73-4735-bbdc-765932cfb733
Class ID:                 class_pa5_cs101
--------------------------------------------------------------------
1. Submissions accepted:          80 / 80
2. Reached final judge result:    80 / 80 (AC=80)
3. Failed submissions (by HTTP):  0 (none; 429 retries: 0)
4. Duplicated submissions:        0 (server rows: 80, distinct students: 80)
5. Submit -> judge latency:       p50 = 54.02s (54016 ms) | p95 = 99.03s (99029 ms)
6. Queue drain time:              267.62s (267618 ms) (judge-only: 105.36s (105355 ms); timedOut=false)
7. Reached LLM model:             80
8. Total LLM cost (USD):          $0.744919 [capStatus=OK]
9. Total send time (80 reqs):     1.80s (1798 ms) (target <= 10s)
--------------------------------------------------------------------
LLM tokens (this lab):            input=565124 | output=35959
Unsure findings delta (run):      +0 (overall unsure rate: 15.61%)
Gateway HTTP 5xx delta (metrics): +0
Server 5xx responses (burst):     0
Total container elapsed time:     272.54s (272539 ms)
Overall Verdict:                  PASS
```

### Round 1 vs Round 2 Comparison

| Metric | Round 1 (`2019242db910`, `concurrency=2`, `cap=25`) | Round 2 (`7041f290c629`, `concurrency=4`, `cap=200`) | Change |
| --- | --- | --- | --- |
| Accepted / Final `AC` | `80 / 80` (`0` failed, `0` dup, `0` `5xx`) | `80 / 80` (`0` failed, `0` dup, `0` `5xx`) | Maintained |
| Burst send time (80 reqs) | `1.31s` (`1308 ms`) | `1.80s` (`1798 ms`) | Both `<= 10s` |
| Submit → judge `p50` | `70.27s` (`70267 ms`) | **`54.02s` (`54016 ms`)** | **`-23.1%`** |
| Submit → judge `p95` | `129.33s` (`129334 ms`) | **`99.03s` (`99029 ms`)** | **`-23.4%`** |
| Judge-only drain time | `136.71s` (`136710 ms`) | **`105.36s` (`105355 ms`)** | **`-22.9%`** |
| Full queue drain time | `214.23s` (only `26` LLM calls) | `267.62s` (`4m 28s`, **all `80` LLM calls**) | **`< 15 min`** |
| Reached LLM model | `26 / 80` (`32.5%`) | **`80 / 80` (`100%`)** | **`+54` checks** |
| LLM cost (USD) & cap | `$0.238485` (`EXCEEDED`) | **`$0.744919` (`OK`, `< $2.00` cap)** | **`~$0.00931/call`** |
| Unsure delta (new findings) | `+54` (`COST_CAP_EXCEEDED`, global `29.03%`) | **`+0`** (global **`15.61%`**) | **`-100%` new unsure** |
| Earliest trace total duration | `141.09s` (`wait_check=131.68s`) | **`20.59s` (`wait_check=10.94s`)** | **`6.85× faster`** |

### Sample Traces & Alerts (Round 2)

- **Earliest submission (`sub_6df09276-ab55-4836-b1d6-216da99775f4`, trace `5b7cc504-1070-4ecf-813e-24e634fbeeca`):** `http.submit=115ms`, `queue.wait_judge=110ms`, `judge.sandbox=5077ms`, `queue.wait_check=10938ms`, `checker.hard_rules=6ms`, `checker.llm_call=4282ms` (`$0.010112`, `msg_9c5e9adedc664c5ab706c17c94aa8efc`), `store.verdict=26ms` (`total=20586ms`).
- **Latest submission (`sub_662e98b0-d6a9-42d5-baf7-7eae8d617792`, trace `4a62dce7-09f5-408e-ad4f-96004601e8bf`):** `http.submit=628ms`, `queue.wait_judge=99742ms`, `judge.sandbox=3197ms`, `queue.wait_check=150506ms`, `checker.hard_rules=5ms`, `checker.llm_call=11998ms` (`$0.010146`, `msg_81e881d9ac2a4f44a831c85edebe6871`), `store.verdict=33ms` (`total=266124ms`).
- **SLO alerts during Round 2:**
  - `alt_898bf952-fa78-4d75-80b6-74718bde7d8e` — `queue_oldest_pending_age` `FIRING` at `2026-12-21T12:02:52.246Z` (`52s > 45s`, `queueDepth=69`, `http5mRequests=341`).
  - `alt_86ca5888-d57c-4aa8-8ce4-c41607c80b5b` — `queue_oldest_pending_age` `RESOLVED` at `2026-12-21T12:06:22.230Z` (`0s <= 45s`, `queueDepth=2`, `http5mRequests=526`).
- **Post-drain Observability (`2026-12-21T12:06:27.671Z`):** `LLM totalCalls=118` (**`118/118 OK`**, `0` schema/evidence/timeout/provider errors), `totalEstimatedCostUsd=$1.01066 / $100.00 (1.01%)`, `HTTP total=673 requests`, `0` `5xx` (`0%`), `unsure=54/346 (15.61% — all 54 from Round 1's old 25-call cap)`.

### Observability Dashboard Screenshot (Round 2)

- Captured immediately after Round 2 drained from `https://leetkob.mangament.io.vn/admin/observability` using the read-only `marking_observer` account:
  - [`screenshots/round2-dashboard.jpg`](screenshots/round2-dashboard.jpg) *(full-page overview: 7 KPI cards, SLO status, all 5 `FIRING`/`RESOLVED` alerts, and structured Log Explorer)*
  - [`screenshots/round2-cost-table.png`](screenshots/round2-cost-table.png) *(per-lab LLM usage table showing Round 2 `80/200` calls, `565,124` in / `35,959` out, `$0.7449 / $2.00` vs Round 1 `26/200`, `$0.2385`)*
  - [`screenshots/round2-logs.png`](screenshots/round2-logs.png) *(3-service structured Log Explorer for `sub_6df09276-ab55-4836-b1d6-216da99775f4`: `gateway`, `judge-worker`, `checker` with zero secrets/PII)*

### Cost Cap & `unsure` Notes

- Full 80-submission semantic checking on **`claude-haiku-4-5-20251001`** cost **`$0.744919`** in Round 2 and **`$0.745511`** in Round 3 (`~$0.00931–$0.00932` per call), comfortably under `MAX_LLM_COST_USD_PER_LAB=2.0` (`~37.3%` of per-lab cap) and total budget (`1.77%` of `$100.00` cumulative across all runs).
- Zero submissions hit `COST_CAP_EXCEEDED` or failed in either post-optimization run (`+0 unsure`).

---

## 5. Round 3 — Post-Follow-Up Verification (`5709f8adf966`, Live Mid-Burst Screenshot & Discord Webhook Delivery)

- **Date & Time (UTC+7):** `2026-12-22 15:54:15 – 15:58:44 UTC+7` (`2026-12-22T08:54:15.869Z` first submit → `08:58:44.289Z` last `store.verdict`)
- **Target URL:** `https://leetkob.mangament.io.vn` (`/api`)
- **Deployed Commit SHA (`/api/version` & UI footer):** `5709f8adf966` ([PR #79](https://github.com/ninhbilly123/LeeTKOB_AWAD/pull/79): rolling `15m` SLOs, 5th SLO `unsure_rate`, anti-TOCTOU LLM call reservation) + production `ALERT_WEBHOOK_URL` enabled (Discord)
- **Run ID / Lab ID:** `pa5load_1797929650967_fca5e7` / `lab_dc5c79e2-eab1-422b-a2f9-c4815d8869ca` (`class_pa5_cs101`)
- **Active Configuration:** `SANDBOX_MODE=docker`, `WORKER_CONCURRENCY=4`, `MAX_LLM_CALLS_PER_LAB=200`, `MAX_LLM_COST_USD_PER_LAB=2`, `MAX_LLM_COST_USD_TOTAL=100`, `DB_POOL_MAX=15`, `SLO_WINDOW_SEC=900`, `SLO_UNSURE_MAX_PCT=20`, `ALERT_WEBHOOK_URL` configured (`webhookConfigured=true`), model `claude-haiku-4-5-20251001`

### Live Mid-Burst Dashboard Screenshot (Captured During the Run at `15:56:32 UTC+7`)

- Captured **during the active 80-submission run** from `https://leetkob.mangament.io.vn/admin/observability` as read-only `marking_observer`:
  - [`screenshots/round3-mid-burst-dashboard.png`](screenshots/round3-mid-burst-dashboard.png) *(live mid-run snapshot showing **`queueDepth = 45`** [`CHECK: 41 pending / 4 processing`, `FAILED: 0`, **`oldestPendingAgeSec = 136s`**], **`84.4 req/m` with `0% 5xx` (`0/422`)**, `lab_dc5c79e2...` in progress at `35/200` calls / `$0.3278`, all **5 SLO cards** with `judge_latency_p95 (15m)` & `queue_oldest_pending_age` actively **`BREACHING`** and `unsure_rate (15m)` at `0% OK`, **`Webhook: Đã cấu hình`** with live **`Webhook: Đã gửi`** badges, live 3-service Log Explorer stream, and footer `Build: 5709f8adf966`)*

### Round 3 Verified Metrics (Computed from All 80 Server Submissions, 80 Traces & `/admin/observability`)

| Metric | Round 3 Value (`5709f8adf966`) |
| --- | --- |
| 1. Accepted / Server rows | **`80 / 80`** |
| 2. Reached final judge verdict | **`80 / 80` (`AC=80`, `0` errors)** |
| 3. Failed submissions / HTTP `5xx` | **`0`** (`0%` `5xx` across `310` 5m / `775` total requests) |
| 4. Duplicated submissions | **`0`** (`80` rows, `80` distinct students) |
| 5. Submit → judge latency (`80` traces) | **`p50 = 53.70s` (`53696 ms`) \| `p95 = 98.63s` (`98627 ms`)** (`recentWindow.endToEndP95Ms = 98465 ms`) |
| 6. Queue drain time (`80` traces) | **`268.42s` (`4m 28s`, `< 15 min`)** (judge-only: `106.08s` / `106081 ms`) |
| 7. Reached LLM model | **`80 / 80` (`OK=80`, `200/200` cumulative LLM calls `OK`, `0` errors/timeouts)** |
| 8. Total LLM cost (USD) | **`$0.745511`** (`565,276` input / `36,047` output tokens, `capStatus=OK`; cumulative `$1.773211 / $100.00 = 1.77%`) |
| 9. Burst send span (`80` reqs) | **`1.36s` (`1355 ms`, `<= 10s`)** |
| Trace completeness (`80 / 80` subs) | **`80 / 80` traces carry all `7 / 7` ordered spans** (`http.submit` → `store.verdict`) |
| Unsure delta (new findings) | **`+0`** (`0 / 160` findings in rolling `15m` window = `0%`; global unsure dropped to `10.59%`) |

### Sample Round 3 Traces & Live Discord-Delivered SLO Alerts (`webhookDelivered=true`)

- **Earliest submission (`sub_21271cfd-38cd-40dd-aeca-fee4c44fb88d`, trace `e50005cc-d31e-4d4b-9dc0-8c2fe2b62bc8`):** `http.submit=85ms`, `queue.wait_judge=105ms`, `judge.sandbox=5384ms`, `queue.wait_check=8623ms`, `checker.hard_rules=6ms`, `checker.llm_call=4395ms` (`$0.010197`, `msg_5054714c93114d6780ad726e3aa5a7c2`), `store.verdict=21ms` (`total=18652ms` = **`18.65s`**).
- **Latest submission (`sub_e40ada8c-71a4-48b1-a910-e7ced5941ec3`, trace `e46e627e-cef8-4b72-a966-edd3723f424e`):** `http.submit=229ms`, `queue.wait_judge=101322ms`, `judge.sandbox=3174ms`, `queue.wait_check=149783ms`, `checker.hard_rules=5ms`, `checker.llm_call=12502ms` (`$0.008129`, `msg_998c37eed9a34164b04727a7dfa50b35`), `store.verdict=34ms` (`total=267065ms` = **`267.07s`**).
- **Live SLO alerts delivered via Discord webhook (`webhookDelivered=true`, `0` webhook URL/token leakage in `/admin/alerts` or `/admin/logs`):**
  - `alt_ae6a7fbf-9b5f-49bf-a198-fb7cb13fdb1f` — `judge_latency_p95` **`RESOLVED`** at `2026-12-22T08:41:27.727Z` (`15:41:27 UTC+7`, rolling `15m` auto-resolve right after PR #79 deploy; matching log `log_044e11bb-6839-4aec-b7e3-58a602dd3e46`).
  - `alt_44200bfe-f72b-4e41-b957-771704a34a7c` — `judge_latency_p95` **`FIRING`** at `2026-12-22T08:55:27.723Z` (`15:55:27 UTC+7`, `67275ms > 60000ms`, `54 judged`; matching log `log_71577ed9-c0ee-4901-85a0-10c3f89d3fb8`).
  - `alt_bc9bd66a-8a9e-4a9d-a003-21793c46f986` — `queue_oldest_pending_age` **`FIRING`** at `2026-12-22T08:55:28.204Z` (`15:55:28 UTC+7`, `71s > 45s`; matching log `log_4add9b3f-63ed-4e99-997f-f84512b71877`).
  - `alt_cd5a8a6a-868c-4f9c-9791-66bde06652f5` — `queue_oldest_pending_age` **`RESOLVED`** at `2026-12-22T08:58:57.741Z` (`15:58:57 UTC+7`, `0s <= 45s`; matching log `log_d4a8dc4d-fd91-4eea-84c7-d78e004c20dc`).

