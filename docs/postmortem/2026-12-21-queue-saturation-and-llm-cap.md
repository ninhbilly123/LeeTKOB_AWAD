# Incident Post-Mortem: Queue Saturation & Premature LLM Cost-Cap Degradation During 80-Submission Burst

- **Date:** 2026-12-21 (`17:24–17:28 UTC+7`)
- **Environment:** Public production VPS (`https://leetkob.mangament.io.vn/`, commit `2019242db910`, `SANDBOX_MODE=docker`)
- **Severity:** SEV-2 (SLO breach on latency & queue age; premature `unsure` degradation on semantic checks; **zero data loss, zero wrong grades**)
- **Author:** Nguyễn Nhật Duy (`23120244`)

---

## 1. Summary

During the Round 1 PA#5 load test (`80` concurrent C++17 submissions sent in `1.31s` to `lab_01b97b14-ef80-4949-bb40-c702fb0dcb5a`), two production defaults caused queue saturation and premature semantic-check degradation: `WORKER_CONCURRENCY=2` backed up the job queue to depth `80` (triggering both `queue_oldest_pending_age` and `judge_latency_p95` SLO alerts), and a leftover PA#4 default `MAX_LLM_CALLS_PER_LAB=25` cut off `54/80` submissions into `unsure (COST_CAP_EXCEEDED)`. Additionally, concurrent workers overshot the cap by `+1` call (`26` reached the LLM instead of `25`) due to a check-then-act race. We updated `docker-compose.prod.yml` in PR #76 (`7b53a88` / `7041f290c629`) to `WORKER_CONCURRENCY=4`, `MAX_LLM_CALLS_PER_LAB=200`, and `DB_POOL_MAX=15`, and verified the fix live in Round 2 (`80/80 AC`, `80/80 LLM OK` at `$0.744919`, `+0 unsure`, `4m 28s` drain).

---

## 2. Impact

- **Affected users/submissions:** `80 / 80` synthetic student submissions in load-test lab `lab_01b97b14-ef80-4949-bb40-c702fb0dcb5a` (`class_pa5_cs101`, run `pa5load_1797848674200_8deddf`). No real student submissions were affected.
- **Duration:** `214.23s` (`3m 34s`) from first submission to full queue drain (`17:24:34 – 17:28:08 UTC+7`); `queue_oldest_pending_age` alert remained `FIRING` until auto-resolve at `17:28:32 UTC+7`.
- **Availability & integrity:** `80 / 80` submissions accepted (`1.31s` burst), `80 / 80` reached final judge verdict (`AC=80`), **`0` failed submissions**, **`0` HTTP `5xx`**, **`0` duplicate rows** (`80` server rows, `80` distinct students).
- **Latency impact:** Submit-to-judge `p50 = 70.27s` (`70267 ms`), `p95 = 129.33s` (`129334 ms`), judge-only drain `136.71s`, full queue drain `214.23s`.
- **Semantic checker impact:** `26` submissions reached `claude-haiku-4-5-20251001` (`$0.238485` total); **`54` submissions (`67.5%` of the lab) were routed to `unsure (COST_CAP_EXCEEDED)`**, raising global `unsure` rate to `29.03%` (`54 / 186` findings).
- **Were any grades wrong at any point? No.** Per `FAQ-08`/`FAQ-09`, `COST_CAP_EXCEEDED` findings safely route to TA review as `unsure` rather than emitting false deductions or publishing scores.

---

## 3. Timeline (`UTC+7`)

| Time (`UTC+7`) | Time (`UTC`) | Event | Evidence |
| --- | --- | --- | --- |
| `17:24:34` | `2026-12-21T10:24:34.200Z` | Round 1 burst starts: 80 distinct student accounts submit concurrently with unique UUID v4 `Idempotency-Key` headers. All 80 sent in `1.31s` (`1308 ms`). | Run `pa5load_1797848674200_8deddf`, `lab_01b97b14-ef80-4949-bb40-c702fb0dcb5a`, `load/RESULT.md` |
| `17:24:34` | `2026-12-21T10:24:34.885Z` | Earliest submission enters Gateway (`http.submit=51ms`), waits `79ms` for judge, runs Docker sandbox in `3782ms`, then waits **`131675ms` in `queue.wait_check`**. | `sub_e32dcb15-4e13-4c68-b582-03077cf4bbbe` (trace `b885d91e-b002-4bd9-9b22-5ec998fef0b1`) |
| `17:24:35` | `2026-12-21T10:24:35.756Z` | Latest submission enters Gateway (`http.submit=166ms`), then waits **`131212ms` in `queue.wait_judge`**. | `sub_d3f4ccd4-5ec4-4d2a-9121-b1acd59adc79` (trace `8b47c65d-1179-4c29-a331-c6523ba0498c`) |
| `17:25:32` | `2026-12-21T10:25:32.927Z` | **`queue_oldest_pending_age` SLO alert fires (`FIRING`):** `58s > 45s`, `queueDepth=80`, `http5mRequests=400`. `webhookDelivered=false`. | Alert `alt_281ca8c1-b31c-4f7f-9eb8-01590a0ae5e8` |
| `17:26:02` | `2026-12-21T10:26:02.916Z` | **`judge_latency_p95` SLO alert fires (`FIRING`):** `78222ms > 60000ms`, `queueDepth=80`, `http5mRequests=413`. `webhookDelivered=false`. | Alert `alt_f9c61e15-a00d-4362-a79b-8b7b02e03aa2` |
| `17:26:55` | `2026-12-21T10:26:55.973Z` | Earliest submission finishes `CHECK` (`checker.hard_rules=3ms`, `checker.llm_call=5473ms`, `$0.007658`, `store.verdict=10ms`). Total duration: `141088ms`. | `sub_e32dcb15-4e13-4c68-b582-03077cf4bbbe`, provider ID `msg_6e9a792450cf47849eb7c67d8630011c` |
| `17:28:08` | `2026-12-21T10:28:08.009Z` | Latest submission finishes `CHECK` with `llmCallCount=0` (`COST_CAP_EXCEEDED` after 26 calls reached LLM). Total duration: `212253ms`. | `sub_d3f4ccd4-5ec4-4d2a-9121-b1acd59adc79` |
| `17:28:13` | `2026-12-21T10:28:13.196Z` | Load-test harness completes (`totalElapsedMs=218996`): `80/80 AC`, `0` errors, `0` duplicates, `26` LLM calls (`$0.238485`), `+54 unsure`. | `load/RESULT.md` |
| `17:28:32` | `2026-12-21T10:28:32.921Z` | **`queue_oldest_pending_age` alert resolves (`RESOLVED`):** `0s <= 45s`, `queueDepth=0`, `http5mRequests=499`. Matching structured log emitted. | Alert `alt_3fa7e470-3c09-4984-9f75-6d1aa439d934`, log `log_595b9cec-c2e8-4416-98a6-c3fd5fb30804` |
| `17:51:06` | `2026-12-21T10:51:06.703Z` | Post-drain audit confirms `queueDepth=0`, `0% 5xx`, `unsure=54/186 (29.03%, all COST_CAP_EXCEEDED)`. Note: `judge_latency_p95` remained un-resolved because historical `endToEndP95Ms=126835` stays above `60000ms`. | `GET /admin/observability` snapshot |

---

## 4. Detection

- **How it was detected:** Automatically by the PA#5 Criterion 3 `SloAlertService` evaluator polling queue/latency metrics during the burst, and corroborated by `load/RESULT.md` post-run summary (`unsure delta = +54`, `capStatus=EXCEEDED`, `modelCalls=26`).
- **Detection lag:**
  - `queue_oldest_pending_age` fired **~58s** after the burst started (`17:25:32 UTC+7`, `13s` after crossing the `45s` threshold).
  - `judge_latency_p95` fired **~88s** after the burst started (`17:26:02 UTC+7`).
- **Would Criterion 3 alerts catch this today? Partially:**
  - **Queue saturation & judge latency:** Yes — both fired automatically and `queue_oldest_pending_age` resolved cleanly with an exact matching log timestamp (`log_595b9cec-c2e8-4416-98a6-c3fd5fb30804`).
  - **Gap 1 (Notification delivery — CLOSED in Follow-up #4):** Originally `ALERT_WEBHOOK_URL` was not configured on the VPS (`webhookDelivered: false`). Configured Discord webhook on VPS `.env` (`2026-12-22`, never committed to Git) and verified **4 live `webhookDelivered=true` events** across PR #79 auto-resolve & Round 3 (`alt_ae6a7fbf...`, `alt_44200bfe...`, `alt_bc9bd66a...`, `alt_cd5a8a6a...`) with exact matching structured logs and `0` webhook URL/token leakage.
  - **Gap 2 (Premature cost cap / high `unsure` rate — CLOSED in Follow-up #6):** Previously no SLO alert fired when `unsure` rate or `COST_CAP_EXCEEDED` spiked (`29.03%` global, `67.5%` on the lab). Added 5th SLO **`unsure_rate`** (`SLO_UNSURE_MAX_PCT=20.0`, `SLO_UNSURE_MIN_FINDINGS=10`, rolling `15m` window) in **PR #79** (`5709f8adf966`), emitting `COST_CAP_EXCEEDED` counts in alert summaries and additive Prometheus gauges (`leetkob_checker_recent_unsure_rate_pct`, `leetkob_checker_recent_cost_cap_exceeded_total`).
  - **Gap 3 (Sticky `judge_latency_p95` — CLOSED in Follow-up #6):** Previously `endToEndP95Ms` was evaluated across all historical submissions, so `judge_latency_p95` could not auto-resolve after a burst ended. Updated `judge_latency_p95` in **PR #79** (`5709f8adf966`) to evaluate over a rolling `15m` window (`SLO_WINDOW_SEC=900`, `recentWindow.endToEndP95Ms`) while keeping lifetime `grading.endToEndP95Ms` intact; verified live auto-resolve at `2026-12-22T08:41:27.727Z` (`alt_ae6a7fbf-9b5f-49bf-a198-fb7cb13fdb1f`).

---

## 5. Root Cause (5-Why Analysis)

1. **Why did submissions wait up to `131.7s` in queue despite `3.3–3.8s` sandbox runs and `5.15s` LLM calls?**
   Because both `queue.wait_judge` (`131212ms` on the last submission) and `queue.wait_check` (`131675ms` on the first submission) stalled behind only **`WORKER_CONCURRENCY=2`** worker slots.
2. **Why did the very first submission finish sandbox in `3.8s` yet wait `131.7s` for `CHECK`?**
   Because the worker loop prioritizes draining all `JUDGE` jobs before picking up `CHECK` jobs across the shared 2-slot pool; 80 queued `JUDGE` jobs starved `CHECK` until the entire judge backlog cleared.
3. **Why did `54 / 80` submissions fail to reach the LLM and degrade to `unsure`?**
   Because `docker-compose.prod.yml` still defaulted to `MAX_LLM_CALLS_PER_LAB=25` (a PA#4 free-tier safeguard), even though `docker-compose.yml` had already been raised to `200` and actual `claude-haiku-4-5-20251001` spend was only `$0.238485` for 26 calls (`~$0.00917/call`, so 80 calls ≈ `$0.73`, well under the `$2.00` lab cap).
4. **Why did `26` calls reach the LLM instead of `25`?**
   A **TOCTOU (time-of-check to time-of-use) race condition** under `WORKER_CONCURRENCY=2`: two concurrent workers checked `usage.labCalls >= maxCallsPerLab` before either inserted its `model_call_logs` row, allowing both to pass the guard at count `24`.
5. **Why didn't earlier offline tests catch these issues?**
   Unit/contract tests ran with single-digit submissions and `MODEL_OFF=1` or mocked transports, and `docker-compose.prod.yml` defaults were not exercised against an 80-submission concurrent burst before Round 1.

---

## 6. Fix

Applied in **`docker-compose.prod.yml`** (commit `7b53a88`, merged in **PR #76** as `7041f290c629`, deployed `2026-12-21T11:40:59Z` / `18:40:59 UTC+7`):

1. Raised `WORKER_CONCURRENCY` default from **`2` → `4`** to double parallel sandbox/checker throughput.
2. Aligned `MAX_LLM_CALLS_PER_LAB` default from **`25` → `200`** (matching `docker-compose.yml`), keeping `MAX_LLM_COST_USD_PER_LAB=2.0` as the financial guardrail.
3. Explicitly set `DB_POOL_MAX: ${DB_POOL_MAX:-15}` on `judge-worker`.

**Verification (Round 1 vs Round 2 on live VPS):**
- **Before fix (Round 1, `2019242db910`):** `80/80 AC`, `p50=70.27s`, `p95=129.33s`, judge drain `136.71s`, full drain `214.23s`, `26/80` LLM calls (`$0.238485`, `EXCEEDED`), `+54 unsure (COST_CAP_EXCEEDED)`.
- **After fix (Round 2, `7041f290c629`, lab `lab_9d620360-6f73-4735-bbdc-765932cfb733`):** `80/80 AC`, `0` errors / `0` `5xx` / `0` duplicates, `p50=54.02s` (`-23.1%`), `p95=99.03s` (`-23.4%`), judge drain `105.36s` (`-22.9%`), full drain `267.62s` (`4m 28s`, `< 15 min`), **`80/80` LLM calls `OK` (`$0.744919`, `capStatus=OK`)**, **`+0 unsure`**, earliest trace `20.59s` (down from `141.09s`, `6.85×` faster). See [load/RESULT.md](../../load/RESULT.md).

---

## 7. Follow-Up Actions

| # | Action | Owner | Status | Reference / Notes |
| --- | --- | --- | --- | --- |
| 1 | Increase `WORKER_CONCURRENCY` `2 → 4`, align `MAX_LLM_CALLS_PER_LAB` `25 → 200`, and set `DB_POOL_MAX=15` in `docker-compose.prod.yml` | Duy (`23120244`) | **Done** | Commit `7b53a88`, **PR #76** (`7041f290c629`), deployed `2026-12-21 18:40 UTC+7` |
| 2 | Tolerate client/server clock skew (`+3s` buffer + `409` retry) in `scripts/e2e-pa5-walkthrough.mjs` Step 3 | Duy (`23120244`) | **Done** | Commit `7b53a88`, **PR #76** (`7041f290c629`) |
| 3 | Deploy optimization to VPS and execute **Round 2** load test, updating `load/RESULT.md` with real post-fix numbers | Khoa (`23120285`) & Duy (`23120244`) | **Done** | Lab `lab_9d620360-6f73-4735-bbdc-765932cfb733`: `80/80 AC`, `80/80 LLM OK`, `$0.744919`, `+0 unsure`, `4m 28s` drain |
| 4 | **Detection improvement:** Configure `ALERT_WEBHOOK_URL` on VPS so SLO `FIRING`/`RESOLVED` events push live notifications (`webhookDelivered=true`) | Khoa (`23120285`) / Ninh (`23120314`) | **Done** | Discord webhook enabled in VPS `.env` (`2026-12-22`, `webhookConfigured=true`); **4 live alerts verified `webhookDelivered=true`** with matching structured logs (`alt_ae6a7fbf...`/`log_044e11bb...`, `alt_44200bfe...`/`log_71577ed9...`, `alt_bc9bd66a...`/`log_4add9b3f...`, `alt_cd5a8a6a...`/`log_d4a8dc4d...`) and `0` URL leakage |
| 5 | **Detection & correctness improvement:** Prevent `26`-vs-`25` TOCTOU LLM cap overshoot under `WORKER_CONCURRENCY > 1` via serialized per-lab in-flight call reservation (atomic persist-and-release handoff) and add a 4-slot concurrent regression test | Phạm An Ninh (`23120314`) | **Done** | **PR #79** (`5709f8adf966`, commit `f6e8ae4`): `judge/src/queue/worker.ts` (`withLabBudgetLock` + `inFlightLlmCallsByLab`); 4-slot concurrent test in `judge/test/cost-cap-and-trace.spec.ts` (`2/2` LLM calls, `4/4` `COST_CAP_EXCEEDED`, `0` overshoot) |
| 6 | **Detection improvement:** Evaluate `judge_latency_p95` over a rolling `15m` window (`SLO_WINDOW_SEC=900`) so post-burst alerts auto-resolve, and add 5th SLO **`unsure_rate`** (`< 20%`, min `10` findings) alerting on `COST_CAP_EXCEEDED` spikes with additive Prometheus metrics & contract tests | Phạm An Ninh (`23120314`) | **Done** | **PR #79** (`5709f8adf966`, commit `f6e8ae4`): `slo-alert.service.ts`, `postgres.store.ts`, `submissions.store.ts`, `observability.types.ts`, `observability-d4.contract.spec.ts`; verified live on VPS (`5/5` SLOs, auto-resolve `alt_ae6a7fbf...`) |
