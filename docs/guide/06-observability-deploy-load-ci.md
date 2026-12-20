# 06. Observability, Triển khai Production, Load Test & CI/CD

> **Các file đối chiếu:** [`gateway/src/observability/`](../../gateway/src/observability/observability.controller.ts), [`judge/src/observability/structured-logger.ts`](../../judge/src/observability/structured-logger.ts), [`checker/src/structured_logger.py`](../../checker/src/structured_logger.py), [`docs/contract/observability.md`](../contract/observability.md), [`deploy/`](../../deploy/deploy.sh), [`load/`](../../load/load-test.mjs), [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml).

---

## 1. Hệ thống Observability & Distributed Tracing (PA#4 I4 + PA#5 D3/D4)

### 1.1 7 nhóm KPI & Prometheus Metrics ([`observability.types.ts`](../../gateway/src/observability/observability.types.ts))
Endpoint `GET /admin/observability` (JSON) và `GET /admin/metrics` (Prometheus `0.0.4`) tổng hợp qua 5 câu truy vấn SQL song song + dữ liệu `HttpMetricsTracker`:
1. **`queue`**: Số job `PENDING` / `PROCESSING` / `RETRYING` (`attempts > 0`) / `FAILED` theo 2 stage `judge`/`check`, `totalDepth`, `oldestPendingAgeSec`.
2. **`grading`**: `totalSubmissions`, `totalJudged`, phân bố 6 verdict (`AC..CE`), độ trễ E2E (`avg`/`p50`/`p95`) và thời gian sandbox (`avg`/`p95`).
3. **`llm`**: Tổng số lần gọi, phân bố 5 `ModelCallStatus` (`OK`, `SCHEMA_INVALID`, `EVIDENCE_MISMATCH`, `TIMEOUT`, `PROVIDER_ERROR`), độ trễ (`avg`/`p50`/`p95`).
4. **`usage`**: Tổng token in/out, tổng USD ước tính vs ngân sách (`MAX_LLM_CALLS_PER_LAB`, `MAX_LLM_COST_USD_PER_LAB`, `MAX_LLM_COST_USD_TOTAL`), trạng thái từng lab (`OK`, `WARNING >= 80%`, `EXCEEDED >= 100%`).
5. **`taReview`**: Số finding LLM đã duyệt, tỉ lệ TA bác (`rejectionRatePct`), bật cờ cảnh báo duyệt mù **`blindReviewWarning = true`** khi `totalReviewedLlmFindings >= 10 && rejectionRatePct < 2.0` (Proposal §2.5).
6. **`http` ([`http-metrics.tracker.ts`](../../gateway/src/observability/http-metrics.tracker.ts))**: Sliding-window `1m` (`60s`), `5m` (`300s`), `15m` (`900s`) + `total` (giới hạn RAM tối đa `50.000` mẫu trong 15 phút và reservoir `5.000` mẫu latency): `requestCount`, `reqPerMin`, `error4xxRatePct`, `error5xxRatePct`, `latencyAvgMs/P50/P95`.
7. **`unsure`**: Tổng findings, `unsureCount`, `unsureRatePct`, phân rã đủ 7 mã `FAQ-09`.

### 1.2 Structured JSON Logging & Redact Secret/PII đồng bộ ở cả 3 Service
Cả 3 service ([`gateway/src/observability/log-redactor.ts`](../../gateway/src/observability/log-redactor.ts), [`judge/src/observability/structured-logger.ts`](../../judge/src/observability/structured-logger.ts), [`checker/src/structured_logger.py`](../../checker/src/structured_logger.py)) đều áp dụng chuẩn log 1 dòng thống nhất (`ts`, `level`, `service`, `traceId`, `requestId`, `submissionId`, `labId`, `event`, `durationMs`, `metadata`) với bộ lọc bảo vệ giống nhau:
- **Xóa các khóa nhạy cảm (`FORBIDDEN_OBSERVABILITY_KEY_RE`):** `secret`, `password`, `api_key`, `authorization`, `token`, `cookie`, `prompt`, `source_code`, `raw_response`, `student_name`, `display_name`, `username`, `email`, `student_identifiers`, `code`.
- **Regex xóa chuỗi:** `sk-ant-*`, `sk-*`, `AIza*`, JWT `eyJ*.*.*`, `Bearer ...`, `x-api-key`/`x-goog-api-key`, mật khẩu trong URL `postgres(ql)://` / `https://`, địa chỉ email, giá trị các biến môi trường bí mật đang chạy, và danh sách PII `extraPii` của sinh viên. Cắt độ dài chuỗi tối đa `500` ký tự, chiều sâu object tối đa `5`.
- Endpoint `GET /admin/logs?submissionId=...&traceId=...&limit=200` chỉ truy vấn các cột metadata trong `observability_logs` (không bao giờ join `submissions.code` hay `model_call_logs.sanitized_prompt`).

### 1.3 Distributed Trace Waterfall 7 Chặng (`GET /admin/traces/:submissionId`)
`traceId` được sinh từ lúc Gateway nhận `POST /labs/:labId/submissions` (`request.requestId`), lưu vào `submissions.trace_id` & `submission_jobs.trace_id`, truyền sang `judge-worker` và qua HTTP header `X-Request-Id` tới `checker`:

```text
1. http.submit         (gateway)       — Nhận HTTP request, validate, ghi outbox TX
2. queue.wait_judge    (judge-worker)  — job.createdAt -> thời điểm claimNextJob(JUDGE)
3. judge.sandbox       (judge-worker)  — Thời gian compile + chạy test trong Docker sandbox
4. queue.wait_check    (judge-worker)  — stageEnqueuedAt -> thời điểm claimNextJob(CHECK)
5. checker.hard_rules  (checker)       — Thời gian chạy C++ AST hard rules (hardRulesMs)
6. checker.llm_call    (checker)       — 1 span cho mỗi lần gọi model (ghi model, tokens, cost, status)
7. store.verdict       (judge-worker)  — Thời gian ghi kết quả cuối & 10% pass sampling vào DB
```

### 1.4 SLO Alert Engine ([`gateway/src/observability/slo-alert.service.ts`](../../gateway/src/observability/slo-alert.service.ts))
- Đánh giá định kỳ mỗi `SLO_EVAL_INTERVAL_MS` (`30s`) hoặc theo yêu cầu qua `POST /admin/alerts/evaluate` (`ADMIN` only):

| `sloKey` | Ngưỡng mặc định (Env) | Điều kiện kích hoạt `FIRING` |
| :--- | :--- | :--- |
| `judge_latency_p95` | `<= 60000 ms` (`SLO_JUDGE_P95_MAX_MS`) | `totalJudged > 0 && endToEndP95Ms > max` |
| `queue_oldest_pending_age` | `<= 45 s` (`SLO_QUEUE_AGE_MAX_SEC`) | `oldestPendingAgeSec > max` |
| `http_5xx_error_rate` | `< 1.0 %` (`SLO_HTTP_5XX_MAX_PCT`, tối thiểu `10` reqs) | `window5m.requestCount >= minSamples && error5xxRatePct >= max` |
| `llm_budget_spend` | `< 80.0 %` (`SLO_LLM_BUDGET_WARN_PCT`) | `totalBudgetUsedPct >= max` |

- Mỗi lần chuyển trạng thái `OK ↔ FIRING` đều lưu vào `slo_alert_events`, ghi 1 dòng khớp `triggeredAt` vào `observability_logs` + `stdout`, và gửi JSON `POST` tới `ALERT_WEBHOOK_URL` nếu có cấu hình (timeout 5s, không làm crash Gateway nếu webhook lỗi).

---

## 2. Triển khai Production & Rollback (`deploy/`, `docker-compose.prod.yml`)

### 2.1 Topology Production ([`docker-compose.prod.yml`](../../docker-compose.prod.yml), [`deploy/Caddyfile`](../../deploy/Caddyfile))
- **Cô lập cổng:** `postgres` (`127.0.0.1:5432`), `gateway` (`ports: !override []` — đóng hoàn toàn port 3000), `web` bind loopback `127.0.0.1:8080`. Chỉ **Caddy** mở `80`/`443` với chế độ `--profile https` (hoặc chạy `DEPLOY_MODE=tunnel` để nối với `cloudflared`).
- **Caddyfile:** Gắn `HSTS`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, bật `flush_interval -1` + `read_timeout 5m` cho route SSE, và nén `zstd`/`gzip` cho static/REST.
- **Log Rotation:** Mọi container dùng `json-file` (`max-size: 10m`, `max-file: 3`).

### 2.2 Quy trình 1-Lệnh Deploy & Rollback
- **Deploy ([`deploy/deploy.sh`](../../deploy/deploy.sh)):**
  1. Kiểm tra `.env` (`JWT_SECRET >= 32`, `DATABASE_PASSWORD`, `CORS_ORIGINS`, `ANTHROPIC_API_KEY`, `PUBLIC_DOMAIN`).
  2. Gắn `APP_COMMIT_SHA` & `APP_BUILD_TIME` vào cả image `gateway` và `web`.
  3. Gắn tag `:previous` cho 4 image đang chạy (`leetkob-gateway`, `leetkob-web`, `leetkob-checker`, `leetkob-judge-worker`) và lưu `deploy/backups/previous-release.env`.
  4. Nếu Postgres đang chạy, tự dump `pg_dump -Fc` ra `deploy/backups/` **trước khi chạy migration**.
  5. Build `cpp-sandbox` rồi `up -d --build`.
  6. Chờ `/healthz`, `/api/health`, `/api/version` khớp SHA mới.
- **Rollback ([`deploy/rollback.sh`](../../deploy/rollback.sh)):**
  - *Chế độ nhanh (mặc định, < 15s, không build lại):* Tag `:latest` hiện tại thành `:failed`, khôi phục `:previous` → `:latest`, khởi động lại container với `--no-build --no-deps`.
  - *Chế độ Git (`--ref <tag-or-sha>`):* Checkout commit cũ và chạy lại `deploy/deploy.sh`.
  - *DB Rollback (khi cần):* Chạy `migrate.cli.js down` hoặc `pg_restore` từ file dump trong `deploy/backups/`.

---

## 3. Load Test 80 Bài Đồng thời (`load/`)

- Đóng gói độc lập trong [`load/Dockerfile`](../../load/Dockerfile) (`node:22.14-alpine`, `USER node`, zero volume mounts).
- **Quy trình của [`load/load-test.mjs`](../../load/load-test.mjs):**
  1. Dò API base URL (`/api/health` hoặc `/health`) và đọc `/version`.
  2. Tạo 1 lab mới có timestamp (1 `HARD_RULE` + 1 `LLM` constraint từ [`load/solutions.mjs`](../../load/solutions.mjs)).
  3. *Prep phase (ngoài đồng hồ 10s):* Đăng ký 80 tài khoản sinh viên mới và join lớp bằng `inviteCode` (concurrency 8, tự retry `429`).
  4. *Burst phase:* Bắn đồng thời **80 request `POST /labs/:labId/submissions`** bằng `Promise.all` (mỗi sinh viên 1 `Idempotency-Key` riêng) trong ngân sách `<= 10s`.
  5. *Drain phase:* Poll phân trang `GET /labs/:labId/submissions` và `/admin/observability` (tối đa `MAX_WAIT_SEC = 840s`) đến khi toàn bộ hoàn tất và `queue.totalDepth === 0`.
  6. Kiểm tra trùng lặp, 5xx và in đủ 9 chỉ số PA#5 (`acceptedCount`, `judgedCount`, `failedCount`, `duplicatedCount`, `p50`/`p95` latency, `queueDrainTimeMs`, `modelCalls`, `modelCostUsd`, `sendDurationMs`).

---

## 4. Pipeline CI/CD ([`.github/workflows/ci.yml`](../../.github/workflows/ci.yml))

Kích hoạt trên `push` vào `main`, các tag `pa2..pa5`, `pull_request` vào `main`, và `workflow_dispatch`:
1. **`changes`:** Phân loại scope thay đổi — thay đổi chỉ trong `docs/**` và `*.md` sẽ bỏ qua các job nặng để giữ CI nhanh.
2. **`quality-gate`:** Chạy đúng 4 lệnh offline chuẩn qua [`scripts/run-check.mjs`](../../scripts/run-check.mjs): `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run test` (bao gồm cả `node --test load/load-test.spec.mjs`).
3. **`sandbox-security-suite`:** Kích hoạt khi sửa `judge/` hoặc `package*.json`; build `judge` + `leetkob-cpp-sandbox:pa3` và chạy 11 bài tấn công thật qua `npm run test:sandbox --workspace=judge`.
4. **`eval-gate`:** Kích hoạt khi sửa `checker/` hoặc `leetkob-eval*`; chặn Fork PR thiếu secret (tuyệt đối không dùng `pull_request_target`); kiểm tra SHA-256 của `leetkob-eval/eval.mjs` & `labels.jsonl` và số lượng `>= 10` file `.cpp` trong `leetkob-eval-team`; chạy checker thật với `claude-haiku-4-5-20251001` (`--timeout 45 --delay-ms 300`), chấm bằng `eval.mjs` và xuất bảng recall/unsure/tokens/USD ra `GITHUB_STEP_SUMMARY`.

---

## 5. Bảng Tổng hợp Toàn bộ Biến Môi trường

| Biến môi trường | Service | Mặc định | Tác dụng chính |
| :--- | :--- | :--- | :--- |
| `NODE_ENV` | `gateway`, `judge` | `development` | `production` cấm `PERSISTENCE_MODE=memory`, cấm `SANDBOX_MODE=process`, tắt wildcard CORS, chặn demo seed |
| `PORT` / `WEB_PORT` | `gateway` / `web` | `3000` / `8080` | Cổng lắng nghe HTTP |
| `JWT_SECRET` | `gateway` | *(Bắt buộc)* | Secret ký HS256 (`>= 32` UTF-8 bytes) |
| `CORS_ORIGINS` | `gateway` | rỗng (bắt buộc ở prod) | Origin được phép gọi API |
| `PERSISTENCE_MODE` | `gateway` | `postgres` (`memory` ở Jest) | Chế độ lưu trữ |
| `DATABASE_URL` / `DB_POOL_MAX` | `gateway`, `judge` | *(Bắt buộc)* / `15` & `10` | Kết nối PostgreSQL 16 & kích thước pool |
| `DB_CONNECT_TIMEOUT_MS` / `DB_IDLE_TIMEOUT_MS` / `DB_STATEMENT_TIMEOUT_MS` | `gateway` | `5000` / `30000` / `10000` | Timeout kết nối và câu truy vấn DB |
| `ALLOW_DEMO_SEED` / `LOG_HTTP_REQUESTS` | `seed` / `gateway` | `false` / tùy chọn | Cho phép seed 5 account demo; ép xuất HTTP access log trong test |
| `APP_COMMIT_SHA` / `APP_BUILD_TIME` | `gateway` | `dev` / `null` | Nhúng phiên bản vào `GET /version` và `GET /health` |
| `ALERT_WEBHOOK_URL` | `gateway` | rỗng | URL nhận webhook JSON khi SLO chuyển `FIRING`/`RESOLVED` |
| `SLO_EVAL_INTERVAL_MS` | `gateway` | `30000` | Chu kỳ quét SLO (`0` để tắt) |
| `SLO_JUDGE_P95_MAX_MS` / `SLO_QUEUE_AGE_MAX_SEC` / `SLO_HTTP_5XX_MAX_PCT` / `SLO_HTTP_MIN_SAMPLES` / `SLO_LLM_BUDGET_WARN_PCT` | `gateway` | `60000` / `45` / `1.0` / `10` / `80.0` | Ngưỡng 4 SLO mặc định |
| `SANDBOX_MODE` / `SANDBOX_IMAGE` / `DOCKER_HOST` / `DOCKER_BINARY` / `GPP_BINARY` | `judge` | `docker` / `leetkob-cpp-sandbox:pa3` / `tcp://docker-proxy:2375` | Cấu hình chạy C++17 sandbox |
| `WORKER_ID` / `WORKER_CONCURRENCY` / `WORKER_POLL_INTERVAL_MS` | `judge` | hostname-pid / `1` (`2` Compose, max `8`) / `1000` | Điều khiển luồng xử lý queue |
| `STALE_JOB_AFTER_SEC` / `STALE_SWEEP_INTERVAL_MS` / `JOB_RETRY_BACKOFF_SEC` | `judge` | `120` / `30000` / `5` | Thu hồi lease treo & backoff retry |
| `COMPILE_TIMEOUT_MS` / `HEALTH_FILE_PATH` | `judge` | `10000` / `/tmp/judge-worker.healthy` | Timeout compile & file heartbeat |
| `CHECKER_URL` / `CHECKER_TIMEOUT_MS` | `judge` | `http://checker:8000` / `35000` (`45000` prod) | Gọi HTTP sang Checker |
| `MAX_LLM_CALLS_PER_LAB` / `MAX_LLM_COST_USD_PER_LAB` / `MAX_LLM_COST_USD_TOTAL` | `gateway`, `judge` | `200` (`25` worker prod) / `2.0` / `100.0` | Hạn mức bảo vệ chi phí LLM |
| `CHECKER_HOST` / `CHECKER_PORT` / `MODEL_OFF` | `checker` | `0.0.0.0` / `8000` / `0` | HTTP Server Checker & cờ chạy offline |
| `LLM_PROVIDER` / `LLM_MODEL` / `CHECKER_MIN_INTERVAL_MS` | `checker` | `anthropic` / theo provider / `300` (`3000` Gemini) | Điều phối provider & giãn cách request |
| `ANTHROPIC_API_KEY` / `ANTHROPIC_BASE_URL` / `ANTHROPIC_MODEL` (+ `LLM_*` alias) | `checker` (duy nhất) | `https://api.anthropic.com` (`api.mwapi.dev` Compose) / `claude-haiku-4-5-20251001` | Cấu hình Anthropic Claude |
| `GEMINI_API_KEY` / `GEMINI_API_BASE_URL` / `GEMINI_MODEL` | `checker` (duy nhất) | `generativelanguage.googleapis.com/v1beta` / `gemini-3.1-flash-lite-preview` | Cấu hình Gemini fallback |
| `VITE_API_MODE` / `VITE_API_BASE_URL` / `VITE_GATEWAY_PROXY_TARGET` / `VITE_SHOW_DEMO_ACCOUNTS` / `VITE_APP_COMMIT_SHA` / `VITE_APP_BUILD_TIME` | `web` | `mock` (`http` Docker) / `/api` / `http://localhost:3000` / `false` / `dev` / `null` | Cấu hình build/dev Frontend (không chứa secret) |
| `PUBLIC_DOMAIN` / `IMAGE_TAG` | `caddy` / Compose | *(Bắt buộc khi `--profile https`)* / `latest` | Tên miền TLS & tag image deploy |
