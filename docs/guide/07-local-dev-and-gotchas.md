# 07. Hướng dẫn Chạy Local, Kiểm thử & Toàn bộ Gotchas / Technical Debt

> **Mục tiêu:** Cung cấp đầy đủ câu lệnh thực hành cho developer mới và tổng hợp trung thực **mọi điểm dễ vấp, sai lệch tài liệu, race condition tiềm ẩn và technical debt** đang tồn tại trong mã nguồn ở commit `2019242`.

---

## 1. Hướng dẫn Chạy Local & Kiểm thử Đầy đủ

### 1.1 Yêu cầu tiên quyết
- **Node.js `>= 22.2`** (bắt buộc cho `zlib.crc32` và `process.loadEnvFile`) + **npm `>= 10`**.
- **Python `3.12.x`** cho `checker/`.
- **Docker Engine `>= 24` & Docker Compose v2** cho PostgreSQL, C++17 Sandbox và full-stack.

### 1.2 Các kịch bản chạy thực tế

#### A. Chạy toàn bộ Stack qua Docker Compose
```bash
npm ci
python3 -m pip install -r checker/requirements-dev.txt
cp .env.example .env
# Điền DATABASE_PASSWORD, JWT_SECRET (openssl rand -hex 48), CORS_ORIGINS,
# đặt MODEL_OFF=1 (offline) hoặc ANTHROPIC_API_KEY (online).

# BẮT BUỘC build sandbox image trước (nằm ở profile build-only):
docker compose --profile build-only build cpp-sandbox

# Khởi động stack + seed 5 tài khoản PA#3 mẫu:
ALLOW_DEMO_SEED=true VITE_SHOW_DEMO_ACCOUNTS=true docker compose up -d --build

# Kiểm tra:
curl -sf http://localhost:8080/healthz
curl -sf http://localhost:8080/api/health
curl -sf http://localhost:8080/api/version
```

#### B. Chạy Dev Hot-Reload (Gateway + Web)
```bash
# 1. Chỉ bật Postgres trên Docker và chạy Migration + Seed:
docker compose up -d postgres
DATABASE_URL="postgresql://leetkob:<pw>@127.0.0.1:5432/leetkob" npm run db:migrate --workspace=gateway
DATABASE_URL="postgresql://leetkob:<pw>@127.0.0.1:5432/leetkob" npm run db:seed:demo --workspace=gateway

# 2. Terminal 1 — Gateway (:3000):
npm run dev:gateway

# 3. Terminal 2 — Web nối Gateway thật (:5173, proxy /api -> :3000):
npm run dev:web:http
# (Hoặc chạy MockApiClient không cần backend: npm run dev:web)
```

#### C. 4 Cổng Chất lượng Chuẩn (100% Offline, giống hệt CI)
```bash
npm run lint           # ESLint (gateway, web, judge) + Ruff check (checker)
npm run format:check   # Prettier (gateway, web, judge) + Ruff format --check (checker)
npm run typecheck      # tsc --noEmit (gateway, web, judge) + mypy strict (checker)
npm run test           # Jest (gateway, judge) + Vitest (web) + pytest (checker) + node --test load/load-test.spec.mjs
```

#### D. Kiểm thử Sandbox, Durability, E2E Walkthrough & Load Test
```bash
# 1. 11 bài tấn công Sandbox C++17 (9 lớp cô lập):
npm run build --workspace=judge && npm run sandbox:build --workspace=judge && npm run test:sandbox --workspace=judge

# 2. Stop -> Submit -> Restart Worker & Redelivery Idempotency (cần Docker Compose đang chạy):
node scripts/verify-n1-worker.mjs

# 3. Live API Attacks & PA#5 6-Step Walkthrough:
node scripts/e2e-live-attacks.mjs
node scripts/e2e-pa5-walkthrough.mjs

# 4. Checker Offline Eval (MODEL_OFF=1) & chấm điểm bằng eval.mjs:
(cd checker && MODEL_OFF=1 python3 -m src --data ../leetkob-eval --output /tmp/pred-off.jsonl)
node leetkob-eval/eval.mjs --data leetkob-eval --predictions /tmp/pred-off.jsonl

# 5. Load Test Container 80 bài đồng thời (không mount volume):
docker build -t leetkob-load:pa5 load
docker run --rm --network <compose_network> \
  -e BASE_URL="http://gateway:3000" -e CLASS_ID="class_cs101" -e INVITE_CODE="LK-24CLC1" \
  -e TA_USERNAME="ta1" -e TA_PASSWORD="ta123" \
  -e OBSERVER_USERNAME="admin" -e OBSERVER_PASSWORD="admin123" \
  leetkob-load:pa5
```

---

## 2. Danh sách Gotchas, Cạm bẫy & Technical Debt Thực tế trong Code

Mọi mục dưới đây đều được kiểm chứng trực tiếp trên nhánh `main` (`2019242`) để giúp developer tránh sửa nhầm hoặc gặp lỗi bất ngờ khi vận hành.

### 2.1 Hạ tầng, Deploy & CI/CD
1. **Caddy chặn file `.zip` test cases `> 1 MB` trên HTTPS Production:** `web/nginx.conf` mở `client_max_body_size 3m;` để cho phép upload `.zip` tối đa `2 MiB` (tính năng `C2`), nhưng `deploy/Caddyfile` đặt `request_body { max_size 1MB }`. Mọi file `.zip` từ `1 MB` đến `2 MiB` qua Caddy sẽ lỗi `413`.
2. **Lệch default `MAX_LLM_CALLS_PER_LAB` giữa `gateway` và `judge-worker` ở Production:** `docker-compose.prod.yml` đặt mặc định `${MAX_LLM_CALLS_PER_LAB:-25}` trên `judge-worker` nhưng giữ `200` trên `gateway`. Nếu chạy Load Test 80 bài trên production mà không đặt `MAX_LLM_CALLS_PER_LAB=200` trong `.env`, ~55 bài sẽ chuyển sang `unsure(COST_CAP_EXCEEDED)` còn dashboard vẫn báo trần 200.
3. **`deploy/deploy.sh` kiểm tra độ dài `JWT_SECRET` bị lệch 1 ký tự & ép buộc `ANTHROPIC_API_KEY`:** `read_env_var "JWT_SECRET" | wc -c` đếm cả `\n` (31 ký tự vẫn qua được `deploy.sh` nhưng sẽ làm Gateway crash); đồng thời cả `deploy.sh` và `docker-compose.prod.yml` đều bắt buộc `ANTHROPIC_API_KEY` ngay cả khi đặt `LLM_PROVIDER=gemini` hoặc `MODEL_OFF=1`. Ngoài ra `read_env_var` không bỏ dấu ngoặc kép `"..."` nếu người dùng viết có dấu ngoặc trong `.env`.
4. **Security headers chỉ có ở Caddy, thiếu ở Nginx:** `HSTS`, `X-Frame-Options`, `X-Content-Type-Options` chưa cấu hình trong `web/nginx.conf` (ảnh hưởng chế độ `DEPLOY_MODE=tunnel`).
5. **CI `quality-gate` không chạy `vite build`:** `scripts/run-check.mjs` chỉ chạy `tsc --noEmit` và `vitest` cho `web/`, nên lỗi đóng gói Rollup/Vite chỉ phát hiện lúc build Docker image.

### 2.2 Gateway & Database
6. **Bug khi re-enroll sinh viên từng bị `DROPPED` trong PostgreSQL:** `PostgresPersistence.enrollStudentInClass()` ([`postgres.store.ts`](../../gateway/src/persistence/postgres.store.ts)) cập nhật `status = 'ACTIVE'` khi xung đột `(class_id, student_id)` nhưng **quên đặt `dropped_at = NULL`**, sẽ vi phạm ràng buộc `CHECK ((status = 'DROPPED') = (dropped_at IS NOT NULL))` từ migration `0002`.
7. **Sai khác thuật toán 10% Pass Sampling giữa `gateway/` và `judge/`:** `gateway/src/submissions/pass-sampling.ts` dùng thuật toán cân bằng động theo `HMAC-SHA256(labs.sample_seed, findingId)` (có thể đảo chọn các bài chưa duyệt), trong khi `judge/src/queue/job-store.ts` (`rebalanceLabPassSample`) vẫn dùng `ORDER BY RANDOM() LIMIT deficit` kiểu chỉ chọn thêm. Kết quả chỉ được cân bằng chuẩn lại khi TA bấm Publish ở Gateway.
8. **N+1 / In-memory scan trong 1 số hàm truy vấn:**
   - `ClassesStore.getClassByIdAsync()` gọi `listClassSummariesForUser('__admin__', 'ADMIN')` lấy **toàn bộ các lớp** rồi `.find()` trong JS.
   - `SubmissionsService.getReviewQueueForTa()` nạp toàn bộ bài `AC` + findings của lab rồi mới lọc cursor trong bộ nhớ thay vì phân trang trực tiếp trên SQL.
9. **Phân kỳ giữa `InMemory` store và `PostgresPersistence`:**
   - `SubmissionStore.invalidateFindingsForConstraints()` ở chế độ memory đặt `checkerStatus = 'PENDING'` nhưng không reset job trong `this.jobs` về `stage = 'CHECK'`.
   - `InMemoryJobStore` ở `judge/` bỏ qua `backoffSeconds`, bỏ qua `staleAfterSeconds` và không chạy `rebalanceLabPassSample`.
10. **Lệch `checkType`/`banPatterns` giữa Tạo Lab và Sửa Ràng buộc:** `PostgresPersistence.saveLab()` luôn tự suy `checkType` từ `c.text` (bỏ qua giá trị client gửi), còn `computeConstraintRevisionPlan()` khi `PATCH` lại ưu tiên giá trị client gửi trước.
11. **Một số chi tiết nhỏ ở Gateway:** `AuthService.login()` trả `user` không có `email`/`displayName` (khác với `register`, `refresh`, `/auth/me`); `updateLabConstraintsAtomic` khi tạo job `CHECK` bị thiếu không ghi cột `trace_id`; `requeueStaleJobs` trong `postgres.store.ts` không phát `pg_notify('submission_updates')` khi bài hết retry chuyển `JUDGE_ERROR` (bên `judge/job-store.ts` có phát); `resolvedByName` sẽ fallback về user ID thô nếu TA/Admin xử lý khiếu nại bị vô hiệu hóa (`is_active = FALSE`) về sau.

### 2.3 Observability, Tracing & SLO Alerts (PA#5)
12. **Sai lệch tên label Prometheus giữa code và contract:** `docs/contract/observability.md` ghi `leetkob_http_latency_ms{window="5m",quantile="avg|0.5|0.95"}`, nhưng `formatPrometheusMetrics()` trong `observability.types.ts` xuất label `stat="avg|p50|p95"`.
13. **Cập nhật trạng thái không nguyên tử trong `SloAlertService.evaluateNow()`:** `this.activeFiringSlos` bị thay đổi trong RAM **trước** khi gọi webhook (tối đa 5s) và ghi `slo_alert_events`; nếu DB lỗi sẽ lệch trạng thái. Ngoài ra `activeFiringSlos` nằm cục bộ theo từng process nên nếu chạy nhiều replica Gateway có thể bắn trùng alert `FIRING`.
14. **Va chạm key & redaction quá rộng trong `log-redactor.ts`:**
    - `formatStructuredLogJson()` spread `...entry.metadata` sau các trường chuẩn (`ts`, `service`, `event`, ...), nên metadata chứa key trùng tên sẽ ghi đè trường chính khi in ra `stdout`.
    - `collectRuntimeSensitiveLiterals(extraPii)` coi mọi chuỗi `>= 4` ký tự trong `studentIdentifiers` là literal cần xóa không phân biệt hoa thường — nếu tên sinh viên trùng với từ thông dụng như `"info"`, `"code"`, `"test"` sẽ làm đứt chuỗi ở `event` (ví dụ `"submission_accepted"` nếu tên có từ khớp).
    - `extractLabIdFromPath('/labs/test-cases/parse-zip')` gán nhầm `labId: "test-cases"` trên access log của endpoint upload ZIP.
15. **Độ trễ `oldestPendingAgeSec` của `CHECK` job & lỗi `handleCheckJob` span:**
    - `getObservabilitySnapshot()` tính tuổi job chờ dựa trên `submission_jobs.created_at` (thời điểm nộp bài) thay vì `updated_at`, khiến tuổi chờ của stage `CHECK` cộng dồn cả thời gian của stage `JUDGE`.
    - `JudgeWorker.handleCheckJob` khi ném exception không ghi thêm span `ERROR` mà chỉ ghi span `queue.wait_check` (`OK`) và dòng log `check_failed`.
16. **Sự khác biệt nhỏ ở `HttpMetricsTracker` & `getSubmissionTrace`:** `HttpMetricsTracker` giữ dữ liệu trên RAM nên mất khi restart Gateway; `PostgresPersistence.getSubmissionTrace()` khi chưa có span trả `traceId: null` (không đọc fallback từ `submissions.trace_id` như `InMemory` store).

### 2.4 Judge Worker & Checker
17. **Đặt nhầm LLM key trong shell sẽ làm `judge-worker` tự crash:** Đây là cơ chế bảo vệ có chủ đích trong `judge/src/config.ts` — đừng `export ANTHROPIC_API_KEY` trong terminal chạy `judge`.
18. **TOCTOU ở kiểm tra Cost Cap khi `WORKER_CONCURRENCY > 1`:** Các worker slot kiểm tra `getLlmUsageSummary()` trước khi gọi HTTP sang `checker` mà không giữ lock nên khi chạy song song có thể vượt nhẹ trần 1 vài call.
19. **Giới hạn phân tích tĩnh & Sequential Deadline trong `checker/`:**
    - `check_submission()` parse lại C++ AST $N+1$ lần theo từng hard-rule constraint + 1 lần trong `sanitizer.py`; `user_defined_methods` là tập phẳng toàn file nên 1 method trùng tên trong struct bất kỳ có thể che lệnh gọi STL thật.
    - Các semantic constraints chạy tuần tự dùng chung `total_deadline`; nếu response từ LLM về trễ hơn `total_deadline`, `TimeoutError` bị ném ở `semantic_checker.py` trước khi lưu `requestId` và token count vào `callLogs` dù phía API vẫn tính tiền.
    - PII redaction chạy trên cả mã nguồn C++ (ngoài 47 token được bảo vệ), nên biến của sinh viên trùng tên đăng nhập (ví dụ `node`, `ans`) có thể bị đổi thành `[REDACTED]`.
20. **Chống Overfit & Bảo vệ Eval Set (`AGENTS.md §4.1`):** Không bao giờ sửa `leetkob-eval/` hay đưa tên bài dev-set vào `checker/src/` (vi phạm sẽ fail ngay tại `test_pa3_anti_overfit.py` và kiểm tra SHA-256 trên CI).

### 2.5 Frontend (`web/`) & Load Runner (`load/`)
21. **Chưa gắn nút phân trang Cursor trên UI & Component nguyên khối:** `HttpApiClient` đã hỗ trợ `cursor`/`nextCursor`, nhưng các trang web mới hiển thị trang 1; một số trang như `TaReviewQueuePage.tsx` (>2000 LOC) và `mock-client.ts` (>2500 LOC) còn khá đồ sộ.
22. **Khác biệt nhỏ về cấu hình `load/load-test.mjs` & `AdminObservabilityPage.tsx`:**
    - Comment ở đầu `load-test.mjs` ghi `MAX_WAIT_SEC` mặc định `900s`, nhưng code `resolveConfig` đặt `840s` (14 phút để chừa 1 phút in báo cáo trong khung 15 phút); nếu không truyền `OBSERVER_*` env, script mặc định coi hàng đợi đã rỗng (`queueEmpty = true`).
    - `AdminObservabilityPage.tsx` khi bật `autoRefresh` (10s) gọi `fetchMetrics(true)` sẽ chỉ làm mới KPI + Alerts chứ không tự reload Log Explorer (log chỉ tải lúc mở trang hoặc khi bấm `Tra cứu Log`).
    - `TaCreateLabPage.tsx` kiểm tra chặt cú pháp `Do not use/call` + backticks cho `BAN_LIST` và step điểm trừ `0.5`, trong khi `TaConstraintsModal.tsx` cho phép step `0.25` và không ép cú pháp `BAN_LIST`.
