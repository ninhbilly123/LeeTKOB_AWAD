# Phân công PA#5 · LeeTKOB (Final Build, Running & Observed)

- **Hạn nộp:** **22:00 thứ Tư, 16/12/2026** (1 bản nộp cho cả nhóm từ tài khoản `<StudentID>@student.hcmus.edu.vn`, đóng gói `23120244-23120285-23120314_<tổng>.zip` kèm `.git`, `SELF_ASSESSMENT_REPORT.md` và `ACCESS.md` **chỉ nằm trong ZIP, không commit vào git**).
- **Cửa sổ chấm điểm (Marking window):** **Thứ Năm 17/12/2026 → 22:00 Thứ Tư 23/12/2026** — bắt buộc giữ public deployment chạy liên tục đúng commit gắn tag **`pa5`** trong suốt 7 ngày này.
- **Tài liệu tham chiếu:** [PA5_rubric.md](../rubric/PA5_rubric.md) · [PA4.md](../../PA4.md) · [FAQ.md](../proposal/FAQ.md) · [proposal-detail.md](../proposal/proposal-detail.md) · [engineering-rules.md](../engineering-rules.md) · [AGENTS.md](../../AGENTS.md).

---

## 1. Đối chiếu hiện trạng `main` ([`5c9434b`](https://github.com/ninhbilly123/LeeTKOB_AWAD/commit/5c9434b) · sau PA#4) với Rubric PA#5 (100 điểm)

Qua rà soát trực tiếp mã nguồn hiện tại trên `main` (`5c9434b`), dưới đây là phần **đã có** và **các lỗ hổng / hạng mục còn thiếu bắt buộc phải xử lý** để đạt khung điểm cao nhất cho từng tiêu chí PA#5:

|   #   | Tiêu chí                                      |   Điểm | Hiện trạng trên `main` (`5c9434b`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Lỗ hổng kỹ thuật & Phần còn thiếu phải làm ở PA#5                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |    Phụ trách     |
| :---: | --------------------------------------------- | -----: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------: |
| **1** | **A public deployment of `pa5`**              | **10** | Đã có public HTTPS `https://leetkob.mangament.io.vn/` ([`docker-compose.prod.yml`](../../docker-compose.prod.yml), [`deploy/Caddyfile`](../../deploy/Caddyfile), [`deploy/deploy.sh`](../../deploy/deploy.sh), [`deploy/README.md`](../../deploy/README.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | 1) **Chưa có version endpoint / footer hiển thị commit hash của `pa5`:** [`gateway/src/app.service.ts`](../../gateway/src/app.service.ts) chỉ trả `{ status: "ok", persistence: "postgres" }`; `web/` chưa có footer hiển thị commit SHA.<br>2) **Chưa có cơ chế & tài liệu rollback** về bản phát hành trước (`deploy/deploy.sh` mới chỉ deploy tiến).<br>3) [`.gitignore`](../../.gitignore) **chưa liệt kê `ACCESS.md`**; chưa có tài khoản chấm điểm tách riêng mật khẩu thật.<br>4) `docker-compose.prod.yml` đang đặt mặc định `MAX_LLM_CALLS_PER_LAB=25` & `WORKER_CONCURRENCY=2` → cần rà soát lại cho PA#5 & ghi rõ nơi cấu hình từng môi trường trong `PA5.md`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |    **D1, N1**    |
| **2** | **Publishing, appeals and real-time results** | **20** | Đã có tạo lab 4 bước ([`TaCreateLabPage.tsx`](../../web/src/pages/ta/TaCreateLabPage.tsx)), SSE realtime qua Postgres `LISTEN`/`NOTIFY` + Caddy/Nginx unbuffered ([`submission-events.service.ts`](../../gateway/src/submissions/submission-events.service.ts), [`StudentLabSolvePage.tsx`](../../web/src/pages/student/StudentLabSolvePage.tsx)), cổng Publish (`POST /labs/:labId/publish`), và API khiếu nại ([`submissions.service.ts`](../../gateway/src/submissions/submissions.service.ts), [`postgres.store.ts`](../../gateway/src/persistence/postgres.store.ts)): chặn khiếu nại trước Publish (`409 lab-not-published`), chặn khiếu nại chéo SV (`403`), chặn mở lại theo `FAQ-14` (`409 appeal-already-resolved`), lưu `resolvedBy`/`resolvedAt`/`taDecisionReason`. | 1) Kiểm tra & hoàn thiện hiển thị UI sau khi chấp nhận/bác khiếu nại: đảm bảo hiển thị **tên người quyết định** (`resolvedByName`), **thời điểm** (`resolvedAt`), **lý do** (`taDecisionReason`), cập nhật điểm công bố tức thì và giữ lịch sử khiếu nại/chỉnh điểm tay (`FAQ-12`, `FAQ-13`, `FAQ-14`).<br>2) Kiểm chứng thực tế trên HTTPS deployment luồng SSE từ `QUEUED` → kết quả cuối **không cần reload trang**.<br>3) Viết kịch bản E2E tự động bao phủ đủ **6 bước walkthrough** của Tiêu chí 2 (gồm cả bước 2 khiếu nại sớm bị chặn, bước 5 bác có lý do + kiểm chứng quy tắc `FAQ-14` / `FAQ-12` + chấp nhận khiếu nại đổi điểm, bước 6 SV1 khiếu nại bài SV2 bị `403`).<br>4) Trích dẫn đầy đủ các mục FAQ (`FAQ-02`, `FAQ-08`, `FAQ-11`, `FAQ-12`, `FAQ-13`, `FAQ-14`) vào `PA5.md` và quay video walkthrough ≤ 10 phút sau khi tag `pa5`.                                                                                                                                                                                                                                                                                                                                                         |    **D2, N1**    |
| **3** | **Logs, metrics and traces**                  | **20** | PR #64 đã xây dựng [`gateway/src/observability/`](../../gateway/src/observability/) (`GET /admin/observability`, `GET /admin/metrics` Prometheus) và [`AdminObservabilityPage.tsx`](../../web/src/pages/admin/AdminObservabilityPage.tsx) có độ sâu hàng đợi + `oldestPendingAgeSec`, thời gian chấm `p50`/`p95`, số lần gọi/độ trễ/lỗi/timeout LLM, chi phí USD vs cap, tỉ lệ TA bác.                                                                                                                                                                                                                                                                                                                                                                                           | **Thiếu 5 mảnh lớn để đạt 18–20/20:**<br>1) **Structured logs đồng bộ & tra cứu theo 1 `submissionId`:** [`gateway/src/configure-app.ts`](../../gateway/src/configure-app.ts) chưa gắn `submissionId`; [`judge/src/queue/worker.ts`](../../judge/src/queue/worker.ts) phần `handleJudgeJob` vẫn dùng `console.log` text thuần; [`checker/src/server.py`](../../checker/src/server.py) `log_message` còn text thuần; chưa có giao diện/công cụ tra cứu log read-only.<br>2) **Distributed trace xuyên hàng đợi:** Hiện mới sinh `traceId` cục bộ ở bước `CHECK`, chưa nối từ HTTP request → queue wait → sandbox judge → hard rules → từng model call (model, tokens, cost) → lưu verdict, và chưa có màn hình Trace Waterfall.<br>3) **Thiếu 2 chỉ số dashboard bắt buộc:** **HTTP request rate & error rate (4xx/5xx)** và **tỉ lệ `unsure` (%)**.<br>4) **Chưa có SLO + Alert đã từng bắn thật (fired ≥ 1 lần)** kèm lịch sử/thông báo khớp timestamp log.<br>5) **Chưa có quyền truy cập Read-Only** (`ObservabilityController` đang yêu cầu `ADMIN` toàn quyền) & cần test tự động khẳng định **0 API key / 0 tên hoặc MSSV sinh viên lọt vào prompt trong log** _(nếu lộ sẽ bị phạt trần tối đa 4 điểm!)_. |  **D3, D4, K1**  |
| **4** | **Load test: 80 submissions at once**         | **20** | **Chưa có** thư mục `load/`, chưa có `load/Dockerfile` hay `load/RESULT.md`. Chưa từng chạy tải 80 bài đồng thời qua Docker sandbox thật trên deployment.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | 1) Xây dựng `load/` + `load/Dockerfile` chạy độc lập dạng container (không mount volume, chỉ mạng + env URL & credentials): **80 tài khoản SV khác nhau**, mỗi SV nộp 1 bài C++17 vào cùng 1 lab trong **≤ 10 giây**, bật nguyên **Docker sandbox ON** theo Brief §5, in đủ **9 chỉ số** rubric yêu cầu.<br>2) Chạy tải thực tế lên public deployment, chụp ảnh dashboard Tiêu chí 3 lúc đang tải, xác định **tài nguyên bão hòa đầu tiên**, tạo **commit tối ưu thật** dựa trên số liệu, chạy lại đạt **80/80 hoàn tất < 15 phút, 0 trùng lặp, 0 lỗi 5xx**.<br>3) Viết `load/RESULT.md` đầy đủ (ngày giờ, URL, commit, output, ảnh dashboard, nút cổ chai, commit sửa, ghi chú nếu chạm cost cap).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |    **D5, K2**    |
| **5** | **One incident post-mortem**                  | **20** | **Chưa có** thư mục `docs/postmortem/`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Chọn **1 sự cố có thật** (từ deployment, load test 80 bài hoặc vận hành thực tế có log/alert/commit thật, không sửa lịch sử git sau sự kiện), viết `docs/postmortem/<YYYY-MM-DD>-<slug>.md` đủ **7 mục** (Summary, Impact, Timeline có timezone + dẫn chứng từng dòng, Detection đối chiếu alert Tiêu chí 3, Root cause sâu có bằng chứng, Fix kèm commit & kiểm chứng, Follow-up có owner + status với ≥ 1 mục đã xong & ≥ 1 mục cải thiện phát hiện).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |    **D6, K2**    |
| **6** | **AI-LOG.md & Đóng gói `pa5`**                | **10** | [`AI-LOG.md`](../../AI-LOG.md) đã duy trì tới PA#4.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Bổ sung đầy đủ các mục PA#5 (deployment, dashboard & alert, load script, post-mortem) kèm dòng `Changed \| Rejected` thật (≥ 1 lỗi AI mắc phải + check/log bắt được lỗi đó), **model chạy production & chi phí thực tế của 1 lab đọc từ metrics**. Hoàn thiện `PA5.md`, `ACCESS.md` (ngoài git), `SELF_ASSESSMENT_REPORT.md`, video walkthrough, tag `pa5`, nén ZIP nộp trước 22:00 ngày 16/12/2026.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | **N2 + cả nhóm** |

---

## 2. Cơ cấu phân bổ khối lượng (Nguyễn Nhật Duy `70%` · Khoa `15%` · Ninh `15%`)

Phân bổ theo yêu cầu nhóm, lấy **tổng khối lượng PA#5 = `100%` (`40 giờ` / `20 SP`, quy ước `1 SP = 2 giờ`)**, phân chia rõ file và module để tránh xung đột khi mở PR song song:

| Thành viên                  |    MSSV    | Tỷ trọng | Quy đổi (SP / Giờ) | Các Task phụ trách                     | Phạm vi thư mục / đầu ra chính                                                                                                                                                                                                                                                                                            |
| --------------------------- | :--------: | -------: | :----------------: | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Nguyễn Nhật Duy**         | `23120244` |  **70%** | **14 SP (28 giờ)** | **`D1`, `D2`, `D3`, `D4`, `D5`, `D6`** | `gateway/` (version, observability logs/traces/SLO/alerts, observer role, appeals polish), `judge/` (JSON logs, trace propagation, tuning), `web/` (footer SHA, Observability Logs/Traces/Alerts UI, Appeals UI), `deploy/rollback.sh`, `load/` + `load/RESULT.md`, `scripts/e2e-pa5-walkthrough.mjs`, `docs/postmortem/` |
| **Huỳnh Đăng Khoa**         | `23120285` |  **15%** |  **3 SP (6 giờ)**  | **`K1`, `K2`**                         | `checker/` (structured JSON logs, tách span timing `hardRulesMs` + `modelSpans`, chống lộ API key/PII trong log, chịu tải 80 bài) + kiểm chứng/follow-up Post-mortem & `AI-LOG.md`                                                                                                                                        |
| **Phạm An Ninh** _(Leader)_ | `23120314` |  **15%** |  **3 SP (6 giờ)**  | **`N1`, `N2`**                         | Vận hành VPS HTTPS `pa5` (duy trì sống 17/12–23/12), diễn tập rollback trên VPS, tạo `ACCESS.md`, quay video walkthrough ≤ 10 phút, tổng hợp `PA5.md`, `SELF_ASSESSMENT_REPORT.md`, `AI-LOG.md`, push tag `pa5` & nộp ZIP                                                                                                 |
| **Tổng cộng**               |     —      | **100%** | **20 SP (40 giờ)** | **10 tasks**                           | Phủ trọn 6/6 tiêu chí (100 điểm) + toàn bộ yêu cầu Hand-in PA#5                                                                                                                                                                                                                                                           |

---

## 3. Danh sách Task chi tiết theo thành viên

### Nguyễn Nhật Duy · `23120244` · **`70%` khối lượng (`14 SP` / `28 giờ`)**

- [ ] **D1 · Version Endpoint, UI Footer Commit Hash, Rollback Script & Chặn commit `ACCESS.md` (`10%` · `2 SP` · Tiêu chí 1).**
  - _Nhánh:_ `feat/pa5-version-and-rollback`
  - **Version endpoint & Footer hiển thị commit `pa5`:**
    - Cập nhật [`gateway/src/app.controller.ts`](../../gateway/src/app.controller.ts) & [`gateway/src/app.service.ts`](../../gateway/src/app.service.ts): thêm endpoint công khai `GET /version` (và alias `/v1/version`) trả `{ commit, buildTime, service: "leetkob-gateway" }` đọc từ biến môi trường `APP_COMMIT_SHA` (cũng bổ sung trường `commit` vào `GET /health`).
    - Cập nhật [`gateway/Dockerfile`](../../gateway/Dockerfile), [`web/Dockerfile`](../../web/Dockerfile), [`docker-compose.yml`](../../docker-compose.yml) và [`docker-compose.prod.yml`](../../docker-compose.prod.yml): truyền `ARG APP_COMMIT_SHA` / `VITE_APP_COMMIT_SHA` để build nhúng đúng commit hash của bản phát hành.
    - Thêm component footer nhẹ trên [`web/src/`](../../web/src/) hiển thị rõ mã phiên bản / commit hash (ví dụ `Build: <short-sha>`) ở mọi trang sau khi đăng nhập và trang `/login`.
  - **Cơ chế Rollback một lệnh & Bảo vệ `ACCESS.md`:**
    - Cập nhật [`deploy/deploy.sh`](../../deploy/deploy.sh): tự đọc `APP_COMMIT_SHA="$(git rev-parse --short=12 HEAD)"` (hoặc truyền vào), gắn tag bản hiện tại thành `:previous` trước khi build bản mới, sao lưu DB (`pg_dump -Fc`) vào thư mục backup cục bộ trước khi chạy migration.
    - Tạo **`deploy/rollback.sh`**: khôi phục container về tag `:previous` (hoặc checkout tag/commit trước + build lại an toàn), kèm hướng dẫn khôi phục DB nếu có migration không tương thích ngược; cập nhật [`deploy/README.md`](../../deploy/README.md).
    - Thêm `ACCESS.md` (và `ACCESS.*.md`) vào [`.gitignore`](../../.gitignore); bổ sung script hoặc tài liệu tạo nhóm tài khoản chấm điểm riêng (không dùng mật khẩu cá nhân).
  - **Tiêu chuẩn hoàn thành (DoD):** Unit/contract test cho `GET /version` & footer; `deploy/deploy.sh` & `deploy/rollback.sh` qua `bash -n`; `git check-ignore ACCESS.md` trả khớp; 4 quality gates xanh.

- [ ] **D2 · Hoàn thiện Publishing, Appeals, Realtime SSE & Bộ kiểm thử E2E 6 bước Walkthrough (`10%` · `2 SP` · Tiêu chí 2).**
  - _Nhánh:_ `feat/pa5-appeals-realtime-walkthrough`
  - **Rà soát & củng cố luồng Appeals + UI theo `FAQ-02`, `FAQ-08`, `FAQ-11`, `FAQ-12`, `FAQ-13`, `FAQ-14`:**
    - Trong [`gateway/src/submissions/submissions.service.ts`](../../gateway/src/submissions/submissions.service.ts) (`toGradeAppealView`): bổ sung `resolvedByName` (tên/username TA quyết định) bên cạnh `resolvedBy`, `resolvedAt` và `taDecisionReason` để giao diện sinh viên và TA hiển thị đầy đủ **ai đã quyết định, lúc nào và vì sao** mà không hiện mỗi raw ID.
    - Kiểm tra trên [`StudentLabSolvePage.tsx`](../../web/src/pages/student/StudentLabSolvePage.tsx) và [`TaReviewQueuePage.tsx`](../../web/src/pages/ta/TaReviewQueuePage.tsx):
      - Khi TA **chấp nhận** khiếu nại → điểm công bố trên màn hình SV tự cập nhật đúng công thức `FAQ-11` và giữ nguyên bản ghi người duyệt, thời điểm, lý do.
      - Khi TA **bác** khiếu nại → sinh viên thấy rõ trạng thái bị bác + lý do TA nhập; cố gửi khiếu nại lần 2 hoặc mở lại đều bị từ chối rõ ràng theo **`FAQ-14`** (`409 appeal-already-resolved`), đồng thời xác nhận luồng TA sửa điểm tay sau Publish (`FAQ-12`) vẫn hoạt động độc lập.
      - Kiểm tra chặt phản hồi RFC 9457 (`application/problem+json`) khi: (a) SV2 khiếu nại **trước Publish** (`409 lab-not-published`), (b) SV1 khiếu nại bài của **SV2** (`403 Forbidden`).
    - Kiểm tra luồng SSE realtime ([`submission-events.service.ts`](../../gateway/src/submissions/submission-events.service.ts), `StudentLabSolvePage.tsx`): trạng thái bài nộp đổi trực tiếp trên trang sinh viên từ `QUEUED` → `JUDGING` → kết quả cuối (`AC`/`WA`/...) **không cần reload trang** qua Nginx + Caddy.
  - **Kịch bản E2E tự động 6 bước:**
    - Viết `scripts/e2e-pa5-walkthrough.mjs` trong [`scripts/`](../../scripts/) chạy được vào cả local lẫn URL public HTTPS, thực thi trọn vẹn **6 bước Tiêu chí 2** của rubric (bao gồm kiểm chứng SSE nhận sự kiện realtime trực tiếp, kiểm chứng cả nhánh từ chối có lý do lẫn nhánh chấp nhận đổi điểm, kiểm chứng lỗi bước 2 & bước 6), và cập nhật contract test trong `gateway/test/` + `web/src/`.
  - **Tiêu chuẩn hoàn thành (DoD):** Contract tests + Vitest + `e2e-pa5-walkthrough.mjs` chạy xanh 100%; liệt kê rõ danh sách mã FAQ đã áp dụng để đưa vào `PA5.md`.

- [ ] **D3 · Structured Logs Thống Nhất, Distributed Trace Xuyên Hàng Đợi & Kiểm toán Chống Lộ Secret/PII (`15%` · `3 SP` · Tiêu chí 3 — Phần A).**
  - _Nhánh:_ `feat/pa5-structured-logs-and-tracing` _(Tier 2: cập nhật migration DB & contract nội bộ trước khi code)_
  - **Thống nhất Structured JSON Logs (`level`, `time`, `service`, `submissionId`, `traceId`):**
    - Cập nhật [`gateway/src/configure-app.ts`](../../gateway/src/configure-app.ts) và các điểm tạo/chấm/duyệt bài trong `gateway/src/submissions/`: mọi log dòng liên quan đến submission đều xuất JSON chuẩn gồm `{ ts, level, service, traceId, requestId, submissionId, labId, event, durationMs, ... }`.
    - Cập nhật [`judge/src/queue/worker.ts`](../../judge/src/queue/worker.ts) & [`judge/src/main.ts`](../../judge/src/main.ts): chuyển toàn bộ `console.log('[judge-worker] ...')` ở `handleJudgeJob`, `handleCheckJob`, lỗi và lease heartbeat sang JSON có cấu trúc đầy đủ `ts`, `level`, `service: "judge-worker"`, `traceId`, `jobId`, `submissionId`.
  - **Trace xuyên hàng đợi (End-to-End Trace Propagation):**
    - Tạo migration `0006_add_observability_traces_and_alerts.{up,down}.sql` trong [`gateway/migrations/`](../../gateway/migrations/):
      - Lưu `trace_id` vào `submissions` / `submission_jobs` (truyền `requestId`/`traceId` từ HTTP `POST /labs/:labId/submissions` qua hàng đợi sang `judge-worker` và header `X-Request-Id` sang `checker` — phối hợp format trả về với Khoa ở `K1`).
      - Tạo bảng `submission_trace_spans` (ghi lại từng bước có `started_at`, `ended_at`, `duration_ms`, `status`, `service`, `span_name`, `metadata_json`):
        1. `http.submit` (Gateway nhận & enqueue)
        2. `queue.wait_judge` (thời gian nằm chờ trong hàng đợi JUDGE)
        3. `judge.sandbox` (biên dịch & chạy các test trong Docker sandbox)
        4. `queue.wait_check` (thời gian nằm chờ trong hàng đợi CHECK)
        5. `checker.hard_rules` (luật cứng AST từ `K1`)
        6. `checker.llm_call` (mỗi lần gọi mô hình là 1 span riêng gồm `model`, `inputTokens`, `outputTokens`, `estimatedCostUsd`, `status`)
        7. `store.verdict` (lưu kết quả & findings vào DB)
      - Tạo bảng `observability_logs` (hoặc đồng bộ log có chỉ mục theo `submission_id` & `trace_id`) để tra cứu **mọi dòng log của 1 bài nộp từ cả `gateway`, `judge-worker`, `checker` chỉ bằng 1 `submissionId`**.
  - **Chống án phạt nặng Tiêu chí 3 (tối đa 4 điểm nếu lộ secret/PII):**
    - Rà soát và viết test tự động khẳng định **tuyệt đối không có** `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` / `JWT_SECRET` và **không có tên hay MSSV sinh viên bên trong prompt được log** ở bất kỳ bảng DB log hay stdout/stderr nào.
  - **Tiêu chuẩn hoàn thành (DoD):** Migration `up`/`down` sạch; gửi 1 bài C++17 và truy vấn theo 1 `submissionId` ra đủ dòng log cả 3 service + đủ 7 bước span trace có thời lượng & model/tokens/cost; test redaction/privacy xanh 100%.

- [ ] **D4 · Dashboard Đầy Đủ 6 Nhóm Chỉ Số, Vai Trò Read-Only Observer & SLO Alert Có Lịch Sử Bắn Thật (`12%` · `2.5 SP` · Tiêu chí 3 — Phần B).**
  - _Nhánh:_ `feat/pa5-observability-dashboard-slo-alerts` _(phụ thuộc `D3`)_
  - **Bổ sung đủ toàn bộ chỉ số Dashboard theo Rubric:**
    - Mở rộng [`gateway/src/observability/`](../../gateway/src/observability/) và [`web/src/pages/admin/AdminObservabilityPage.tsx`](../../web/src/pages/admin/AdminObservabilityPage.tsx):
      - **Request rate & error rate:** Đếm theo cửa sổ trượt (1m / 5m / 15m / tổng) số request HTTP, tỉ lệ lỗi `4xx`, `5xx` và latency (xuất thêm ra Prometheus `/admin/metrics`).
      - **Share of `unsure` (%):** Tính rõ tổng số finding, số `unsure`, tỉ lệ `% unsure` (và phân rã theo `unsureReason`).
      - Giữ nguyên & trau chuốt các chỉ số đã có: queue depth & `oldestPendingAgeSec`, judge time (`avg`/`p50`/`p95`), model calls (`count`, `latency`, `errors`, `timeouts`), model spend vs cap (`per-lab` & `total`), TA rejection rate.
      - Thêm 3 khu vực tương tác trên trang Observability:
        1. **Log Explorer:** ô nhập `submissionId` (hoặc `traceId`) → hiện toàn bộ dòng log có cấu trúc (`ts`, `level`, `service`, `event`, `durationMs`, ...) theo thứ tự thời gian.
        2. **Trace Waterfall Viewer:** chọn `submissionId` → hiện biểu đồ thanh ngang thời gian từ HTTP request → queue → sandbox → hard rules → từng model call (kèm tên model, tokens, USD) → stored verdict.
        3. **SLO & Alert History Panel:** hiển thị định nghĩa SLO, trạng thái hiện tại (`OK` / `BREACHING`), và lịch sử các lần alert đã bắn (`FIRING` / `RESOLVED`, thời điểm, giá trị đo, ngưỡng, thông báo đã gửi).
  - **Quyền Read-Only cho Giảng viên (`ACCESS.md`):**
    - Bổ sung vai trò **`OBSERVER`** (chỉ có quyền `GET` các route `/admin/observability`, `/admin/metrics`, `/admin/logs`, `/admin/traces`, `/admin/alerts`; mọi request `POST`/`PATCH`/`DELETE` hoặc truy cập lớp/lab/chấm điểm đều trả `403 Forbidden`), mở tuyến UI `/admin/observability` cho cả `ADMIN` và `OBSERVER` ở chế độ chỉ đọc.
  - **SLO & Alert Engine bắn thật:**
    - Thiết lập SLO rõ ràng (ví dụ: **SLO-1:** `95% bài nộp nhận kết quả judge trong <= 60 giây` / `oldestPendingAgeSec <= 45s`, và **SLO-2:** `HTTP 5xx rate < 1%` hoặc `LLM spend >= 80% cap`).
    - Cài vòng lặp đánh giá SLO định kỳ trong Gateway (`setInterval` cấu hình qua env), ghi mọi chuyển trạng thái `FIRING` / `RESOLVED` vào bảng `slo_alert_events` (kèm log JSON cùng timestamp) và bắn webhook thông báo thật (Discord/Slack/Telegram Webhook cấu hình qua `ALERT_WEBHOOK_URL` — giữ an toàn nếu trống ở local/CI).
    - **Kích hoạt thực tế ít nhất 1 lần** (trong lúc chạy load test `D5` hoặc diễn tập có kiểm soát) để lịch sử alert có bằng chứng bắn thật khớp 100% thời gian trong log.
  - **Tiêu chuẩn hoàn thành (DoD):** Unit/contract test cho `OBSERVER` (read-only), HTTP metrics, `unsure` share, Trace/Log query, và Alert evaluator; chụp ảnh màn hình Dashboard + Trace Waterfall + Alert History rõ nét.

- [ ] **D5 · Container Load Test 80 Bài Đồng Thời (`load/`), Tối Ưu Nút Cổ Chai & `load/RESULT.md` (`15%` · `3 SP` · Tiêu chí 4).**
  - _Nhánh:_ `feat/pa5-load-test-80-submissions` _(phối hợp với `K2`)_
  - **Xây dựng bộ Load Test đóng gói Container (`load/`):**
    - Tạo thư mục `load/` ở gốc repo gồm script (Node.js 22 hoặc k6/Python) + **`load/Dockerfile`** (non-root `USER`, không mount volume, chỉ dùng mạng, truyền `BASE_URL` và thông tin đăng nhập/lab qua `-e`).
    - Kịch bản bắt buộc tuân thủ từng chữ của Rubric:
      1. Chuẩn bị **80 tài khoản sinh viên khác nhau** (đăng ký mới bằng prefix duy nhất hoặc dùng pool 80 tài khoản seed sẵn vào cùng lớp, tham gia cùng 1 lab — thực hiện xong trước khi bấm giờ gửi bài).
      2. Bắn **đồng thời 80 bài nộp C++17 hợp lệ** (mỗi SV đúng 1 bài, có `Idempotency-Key` riêng cho từng SV, tự retry có backoff nếu nhận `429`) sao cho **toàn bộ 80 request được gửi đi trong vòng `<= 10 giây`** (tuyệt đối không gửi tuần tự từng cái một!).
      3. Theo dõi đến khi 80/80 bài đạt kết quả chấm cuối cùng (hoặc dừng sau tối đa 15 phút), kiểm tra lại danh sách bài nộp trên server để đếm chính xác số bài bị tạo trùng (`duplicated` phải = `0`).
      4. Xuất báo cáo rõ đủ **9 chỉ số bắt buộc**: (1) số bài được chấp nhận, (2) số bài đạt kết quả judge cuối, (3) số bài lỗi kèm mã HTTP, (4) số bài bị tạo 2 lần, (5) độ trễ từ lúc nộp đến kết quả judge (**`p50`** và **`p95`**), (6) tổng thời gian làm rỗng hàng đợi (`queue drain time`), (7) số bài đi tới mô hình LLM, (8) tổng chi phí USD các lần gọi mô hình (đọc từ API metrics/trace), (9) tổng thời gian gửi 80 request (`<= 10s`).
    - Đảm bảo **Docker sandbox theo Brief §5 luôn BẬT** (`SANDBOX_MODE=docker`, `--network none`, non-root, `--read-only`, `--pids-limit`, `--memory`).
  - **Chạy tải thực tế, tìm nút cổ chai & tối ưu:**
    - Chạy vòng 1 nhắm vào deployment công khai (cấu hình ban đầu `WORKER_CONCURRENCY=2`, `MAX_LLM_CALLS_PER_LAB=...`, DB pool, Nginx/Caddy) → **chụp ảnh Dashboard Tiêu chí 3 ngay lúc cao điểm tải**, ghi nhận thành phần nào bão hòa đầu tiên (judge workers, CPU, RAM, Docker daemon, DB connections, hay model rate limit / cost cap).
    - Tạo **1 commit tối ưu cụ thể** giải quyết nút cổ chai đó (ví dụ tinh chỉnh `WORKER_CONCURRENCY`, `DB_POOL_MAX`, `CHECKER_MIN_INTERVAL_MS`, `MAX_LLM_CALLS_PER_LAB`, Nginx `worker_connections`, hoặc xử lý `429`/retry) → deploy lại và chạy vòng 2 chứng minh **80/80 hoàn tất trong < 15 phút, 0 trùng lặp, 0 lỗi 5xx**.
    - Viết **`load/RESULT.md`** đầy đủ: ngày giờ chạy (UTC+7), URL & commit hash, toàn văn output của script, ảnh chụp dashboard trong lúc chạy, phân tích nút cổ chai đầu tiên, link commit đã sửa vì nút cổ chai đó, và giải thích rõ nếu cost cap chuyển bài sang `unsure`.
  - **Tiêu chuẩn hoàn thành (DoD):** Chạy thử lệnh `docker run --rm --network ...` không gắn `-v` (zero mounts) thành công sạch sẽ; 80/80 bài về đích < 15 phút, `0` duplicate, `0` `5xx`; `load/RESULT.md` đầy đủ bằng chứng + commit tối ưu.

- [ ] **D6 · Viết Incident Post-Mortem 7 Mục Chuẩn Mực (`8%` · `1.5 SP` · Tiêu chí 5).**
  - _Nhánh:_ `docs/pa5-incident-postmortem` _(phối hợp bằng chứng với `K2` & `N1`)_
  - Chọn **1 sự cố thực sự đã xảy ra** trong hệ thống (ưu tiên sự cố thực tế ghi nhận được trong quá trình triển khai PA#5 / chạy load test 80 bài / kẹt hàng đợi / cạn quota / lỗi sandbox — có log thật, alert Tiêu chí 3 bắn thật và commit sửa thật; tuyệt đối không bịa sự cố và không rewrite commit lịch sử).
  - Tạo **`docs/postmortem/<YYYY-MM-DD>-<slug>.md`** đủ **7 mục bắt buộc**:
    1. **Summary:** 2–3 câu tóm tắt sự cố, tác động và cách khắc phục.
    2. **Impact:** Ai bị ảnh hưởng, bao nhiêu người/bài nộp, kéo dài bao lâu, và **có điểm số nào bị sai ở bất kỳ thời điểm nào không**.
    3. **Timeline:** Chuỗi mốc thời gian kèm múi giờ (`UTC+7`, từ dấu hiệu đầu tiên đến khi khắc phục xong); **100% các mốc đều trỏ tới bằng chứng thật** (dòng log + ID, lịch sử alert, commit SHA, CI run).
    4. **Detection:** Phát hiện bằng cách nào, trễ bao lâu sau khi sự cố bắt đầu, và **alert ở Tiêu chí 3 hôm nay có bắt được ngay không**.
    5. **Root cause:** Cơ chế kỹ thuật đầy đủ theo dõi được trong bằng chứng (đi sâu nhiều tầng "tại sao", không dừng ở "lỗi người dùng" hay "AI sinh sai").
    6. **Fix:** Link commit/PR khắc phục + kiểm chứng (test/load test/log) chứng minh sự cố đã hết.
    7. **Follow-up:** Bảng hành động phòng ngừa gồm **Owner** và **Status** (`Done` / `In Progress` / `Planned`), trong đó **ít nhất 1 mục đã `Done` kèm link commit**, và **ít nhất 1 mục cải thiện khả năng phát hiện** (thêm alert, metric, hoặc regression test).
  - **Tiêu chuẩn hoàn thành (DoD):** Kiểm tra chéo 100% mốc thời gian trong Timeline khớp từng phút với git history + log + alert history thật trên hệ thống; cập nhật `AI-LOG.md` với ít nhất 1 lỗi AI đã bị bắt khi soạn thảo (ví dụ AI suy đoán mốc thời gian không khớp log).

---

### Huỳnh Đăng Khoa · `23120285` · **`15%` khối lượng (`3 SP` / `6 giờ`)**

- [ ] **K1 · Nâng Cấp `checker/` Cho Structured Logs, Trace Spans Chi Tiết & Bảo Đảm Không Lộ Secret/PII (`8%` · `1.5 SP` · Tiêu chí 3).**
  - _Nhánh:_ `feat/pa5-checker-trace-spans-and-logs` _(phối hợp schema nội bộ với Duy ở `D3`)_
  - Cập nhật [`checker/src/server.py`](../../checker/src/server.py) & [`checker/src/semantic_checker.py`](../../checker/src/semantic_checker.py):
    - Thay hàm `CheckerRequestHandler.log_message` (đang in `[checker-http] ...` text thuần) bằng JSON có cấu trúc `{ ts, level, service: "checker", requestId, submissionId, event, ... }`.
    - Đo riêng thời lượng bước luật cứng AST (`hardRulesMs`, `startedAt`, `endedAt`) và đảm bảo mỗi phần tử trong `callLogs[]` trả về từ `POST /check` mang đủ `startedAt`, `endedAt`, `latencyMs`, `model`, `inputTokens`, `outputTokens`, `estimatedCostUsd`, `status` để `judge-worker` (`D3`) ghi thành các span con trong Trace Waterfall.
    - Xác minh [`checker/src/llm_client.py`](../../checker/src/llm_client.py) và `server.py` không bao giờ ghi raw prompt chứa định danh sinh viên hoặc header `x-api-key` / `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` vào `stderr`/`stdout` kể cả khi xảy ra exception hay timeout.
  - Viết unit test trong `checker/tests/` chứng minh: (1) response `POST /check` chứa đầy đủ `hardRulesMs` + span timing cho từng lần gọi model, (2) capture toàn bộ `stdout`/`stderr` trong cả ca thành công lẫn ca lỗi/timeout/injection đều **không chứa** API key hay tên/MSSV sinh viên.
  - **Tiêu chuẩn hoàn thành (DoD):** `pytest`, `ruff`, `mypy` và `MODEL_OFF=1` offline pass 100%; ghép thông với `judge-worker` của `D3` hiển thị rõ span AST và span model trong Trace Waterfall.

- [ ] **K2 · Kiểm Chứng Tải & Chi Phí `checker/` Dưới 80 Bài Đồng Thời + Đóng Góp Follow-Up Post-Mortem (`7%` · `1.5 SP` · Tiêu chí 4, 5 & 6).**
  - _Nhánh:_ `fix/pa5-checker-load-hardening`
  - Phối hợp cùng Duy (`D5`) chạy kiểm thử tải 80 bài đồng thời qua `checker` (với model thật `claude-haiku-4-5-20251001` trên `api.mwapi.dev` và `cost cap` hợp lý):
    - Rà soát độ an toàn luồng (thread-safety) của `ThreadingHTTPServer`, `CHECKER_MIN_INTERVAL_MS`, retry/backoff khi gặp `429`/`5xx`, đảm bảo 80 bài nộp đồng thời không gây crash, deadlock hoặc rò rỉ bộ nhớ trên container `checker`.
    - Đo và đối chiếu **chi phí thực tế của 1 lab 80 bài** trực tiếp từ metrics/database (không ước lượng giấy) để ghi vào `load/RESULT.md` và `AI-LOG.md`.
  - Thực hiện hoặc kiểm chứng **1 hạng mục Follow-up** trong Post-mortem (`D6`, ví dụ thêm regression test / guardrail metric / điều chỉnh timeout hoặc retry) và ghi đầy đủ mục `AI-LOG.md` (có `Changed | Rejected` thật) cho phần `checker/` & load test.
  - **Tiêu chuẩn hoàn thành (DoD):** 0 crash/0 lỗi `5xx` từ `checker` trong lượt chạy 80 bài; số liệu chi phí thực tế khớp giữa DB `model_call_logs`, Dashboard và `load/RESULT.md`.

---

### Phạm An Ninh · `23120314` (Leader) · **`15%` khối lượng (`3 SP` / `6 giờ`)**

- [ ] **N1 · Triển Khai Public HTTPS Bản `pa5`, Diễn Tập Rollback, Tạo `ACCESS.md` & Quay Video Walkthrough (`8%` · `1.5 SP` · Tiêu chí 1, 2 & Hand-in).**
  - Sau khi các PR của Duy (`D1`–`D6`) và Khoa (`K1`–`K2`) đã merge vào `main` và xanh CI:
    - Chạy triển khai bản chính thức của commit `pa5` lên VPS công khai `https://leetkob.mangament.io.vn/` qua `./deploy/deploy.sh`, xác nhận HTTPS hoạt động ổn định, `GET /api/version` và footer trên UI hiển thị chính xác commit hash của `pa5`.
    - Chạy diễn tập `deploy/rollback.sh` (kiểm chứng thực tế quay về bản trước rồi nâng lại bản `pa5`) để đảm bảo hướng dẫn rollback trong `PA5.md` chạy thật không lỗi.
    - Khởi tạo tài khoản chấm điểm tách biệt mật khẩu cá nhân và soạn **`ACCESS.md`** (chỉ lưu local để đưa vào ZIP, tuyệt đối không commit): gồm Admin, **Read-Only Observer** (truy cập dashboard/logs/traces/alerts), TA 1, TA 2, Student 1, Student 2 (và tài khoản/credentials chạy `load/` nếu cần).
    - Sau khi đẩy tag `pa5` và deploy xong đúng commit `pa5`, quay **1 video màn hình liên tục `<= 10 phút`** trên URL công khai `https://leetkob.mangament.io.vn/` thực hiện đủ **6 bước của Tiêu chí 2** (bao gồm quay rõ trạng thái judge tự cập nhật không reload trang), upload unlisted lấy link đưa vào `PA5.md`.
    - Theo dõi giữ VPS & HTTPS deployment sống liên tục **từ 17/12 đến 22:00 ngày 23/12/2026** (chú ý không deploy lại hoặc đổi commit khác `pa5` sau hạn nộp!).
  - **Tiêu chuẩn hoàn thành (DoD):** URL HTTPS sống ổn định trên 2 lần kiểm tra độc lập cách nhau > 6 giờ; `GET /api/version` = commit `pa5`; toàn bộ tài khoản trong `ACCESS.md` đăng nhập thành công; video walkthrough rõ nét ≤ 10 phút quay sau khi tag `pa5`.

- [ ] **N2 · Hoàn Thiện `PA5.md`, `AI-LOG.md`, `SELF_ASSESSMENT_REPORT.md`, Push Tag `pa5` & Đóng Gói ZIP Nộp Bài (`7%` · `1.5 SP` · Tiêu chí 6 & Hand-in).**
  - _Nhánh:_ `docs/pa5-submission-handover`
  - Tạo **`PA5.md`** ở thư mục gốc repo gồm đủ **7 nội dung rubric yêu cầu**:
    1. URL công khai (`https://leetkob.mangament.io.vn/`) và version endpoint (`/api/version` + footer).
    2. Cách deploy (1 lệnh `./deploy/deploy.sh`), nơi lưu cấu hình từng môi trường, và quy trình rollback (`./deploy/rollback.sh`).
    3. Các mục FAQ nhóm áp dụng cho Tiêu chí 2 (`FAQ-02`, `FAQ-08`, `FAQ-09`, `FAQ-10`, `FAQ-11`, `FAQ-12`, `FAQ-13`, `FAQ-14`).
    4. Link tới công cụ observability (dashboard, log search, trace waterfall, alert history).
    5. Định nghĩa SLO và Alert giám sát nó (kèm bằng chứng thời gian alert đã bắn thật).
    6. Lệnh `docker run` chính xác cho bộ load test + link tới `load/RESULT.md`.
    7. Link tới Incident Post-Mortem (`docs/postmortem/<YYYY-MM-DD>-<slug>.md`) + link video walkthrough unlisted.
  - Rà soát & hoàn thiện **`AI-LOG.md`** (đủ 4 mảng: deployment, dashboards/alerts/traces, load script, post-mortem; có `Changed | Rejected` thật cùng lỗi AI + check/log phát hiện; ghi rõ **model production và chi phí 1 lab đo từ metrics**).
  - Cập nhật **`SELF_ASSESSMENT_REPORT.md`**: đủ 6 dòng tiêu chí PA#5 (`10 + 20 + 20 + 20 + 20 + 10 = 100`), mỗi dòng dẫn link bằng chứng cụ thể (file/commit/PR/CI/dashboard/dòng log), mục _What we did not manage_, chấm trung thực để độ lệch nằm gọn trong `±10` (0 bị trừ Honesty Adjustment).
  - Gắn annotated tag **`pa5`** trên commit cuối cùng của `main`, push tag lên GitHub công khai, đảm bảo CI xanh trên tag `pa5`.
  - Đóng gói file **`23120244-23120285-23120314_<tổng>.zip`** (bao gồm `.git` + `ACCESS.md` + `SELF_ASSESSMENT_REPORT.md`; giải nén kiểm tra lại không lọt `.env`, `marking.env`, `node_modules`, và xác nhận `git ls-files ACCESS.md` rỗng) rồi nộp lên Classroom trước **22:00 thứ Tư, 16/12/2026**.

---

## 4. Lịch phối hợp & Thứ tự phụ thuộc (03/12 – 16/12/2026)

```mermaid
flowchart TD
    subgraph W1["Chặng 1 · 03/12 – 07/12: Nền tảng Deploy, Walkthrough & Observability"]
        D1["Duy (D1 · 10%): GET /version, Footer SHA, deploy/rollback.sh, .gitignore ACCESS.md"]
        D2["Duy (D2 · 10%): Hoàn thiện Appeals UI/API + SSE + E2E 6 bước walkthrough"]
        K1["Khoa (K1 · 8%): Checker JSON logs, hardRulesMs + modelSpans, test chống lộ PII/Key"]
        D3["Duy (D3 · 15%): Gateway/Judge JSON logs, Trace xuyên queue, migration 0006, privacy test"]
    end

    subgraph W2["Chặng 2 · 08/12 – 11/12: Dashboard, SLO/Alert & Load Test 80 Bài"]
        D4["Duy (D4 · 12%): Dashboard đủ 6 nhóm metric, Log/Trace UI, OBSERVER role, SLO & Alert bắn thật"]
        D5["Duy (D5 · 15%): load/ + Dockerfile (80 SV trong <=10s), chạy tải, tìm bottleneck, tối ưu, RESULT.md"]
        K2["Khoa (K2 · 7%): Chịu tải Checker 80 bài, chốt chi phí thực 1 lab & hỗ trợ follow-up"]
    end

    subgraph W3["Chặng 3 · 12/12 – 14/12: Post-Mortem & Diễn tập Public Deployment"]
        D6["Duy (D6 · 8%): Viết docs/postmortem/YYYY-MM-DD-slug.md (7 mục, dẫn chứng từng mốc + follow-up)"]
        N1["Ninh (N1 · 8%): Deploy commit pa5 lên VPS HTTPS, test rollback, tạo ACCESS.md"]
    end

    subgraph W4["Chặng 4 · 15/12 – 16/12 (trước 22:00): Tag pa5, Video & Đóng gói Nộp bài"]
        N2["Ninh (N2 · 7%): PA5.md, AI-LOG.md, SELF_ASSESSMENT_REPORT.md, push tag pa5, quay video <=10p, nộp ZIP"]
    end

    K1 --> D3
    D3 --> D4
    D1 --> D5
    D4 --> D5
    K2 --> D5
    D4 --> D6
    D5 --> D6
    D1 --> N1
    D2 --> N1
    D4 --> N1
    D5 --> N1
    D6 --> N2
    N1 --> N2
```

| Mốc chốt                   | Người giao → Người nhận                             | Điều kiện hoàn thành để chuyển bước                                                                                                                                                                                                                                      |
| -------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Tối 05/12**              | Khoa (`K1`) & Duy (`D1`, `D2`) → Duy (`D3`)         | `GET /version`, UI footer, `rollback.sh`, `e2e-pa5-walkthrough.mjs` và `checker` trả `hardRulesMs` + `modelSpans` + JSON logs đã merge vào `main`.                                                                                                                       |
| **Tối 08/12**              | Duy (`D3`, `D4`) → Duy (`D5`) & Ninh (`N1`)         | Tra cứu log theo 1 `submissionId`, Trace Waterfall xuyên hàng đợi, Dashboard đủ 6 nhóm chỉ số, tài khoản `OBSERVER` read-only và SLO Alert đã hoạt động xanh CI.                                                                                                         |
| **Tối 11/12**              | Duy (`D5`) & Khoa (`K2`) → Duy (`D6`) & Ninh (`N1`) | Load test 80 SV trong `load/` (Docker không mount) chạy đạt **80/80 < 15 phút, 0 trùng, 0 `5xx`** trên deployment thật (sandbox ON); đã có ảnh dashboard lúc tải, commit tối ưu nút cổ chai và `load/RESULT.md`.                                                         |
| **Tối 13/12**              | Duy (`D6`) & Khoa (`K2`) → Ninh (`N2`)              | Hoàn tất `docs/postmortem/<YYYY-MM-DD>-<slug>.md` đủ 7 mục, 100% mốc timeline khớp log/alert/commit thật, ≥ 1 follow-up đã `Done` & link commit, ≥ 1 follow-up cải thiện phát hiện.                                                                                      |
| **Chiều 15/12**            | Ninh (`N1`, `N2`) + Cả nhóm duyệt chéo              | Chốt commit `pa5`, push tag `pa5`, deploy đúng commit `pa5` lên `https://leetkob.mangament.io.vn/`, xác nhận `GET /api/version` & footer khớp `pa5`, quay xong video walkthrough ≤ 10 phút, hoàn thiện `PA5.md`, `AI-LOG.md`, `SELF_ASSESSMENT_REPORT.md` & `ACCESS.md`. |
| **Trước 22:00 ngày 16/12** | Ninh (`N2`)                                         | Kiểm tra bản giải nén `23120244-23120285-23120314_<tổng>.zip` (có `.git` + `ACCESS.md`, không dính `.env` / `node_modules`) và nộp trên Classroom; giữ VPS sống nguyên bản `pa5` đến **22:00 ngày 23/12/2026**.                                                          |

---

## 5. Bảng kiểm bắt lỗi AI ("Catching your assistant") & Checklist trước giờ nộp PA#5

Mỗi PR và lần duyệt cuối phải kiểm tra trực tiếp từng điều kiện sau (tránh các bẫy bị trừ điểm nặng trong [PA5_rubric.md](../rubric/PA5_rubric.md)):

- [ ] **An toàn tuyệt đối cho Log (Tránh trần 4/20 điểm ở Tiêu chí 3):** Kiểm tra toàn bộ log xuất ra từ `gateway`, `judge-worker`, `checker` và bảng DB: **0** lần xuất hiện `ANTHROPIC_API_KEY` / `GEMINI_API_KEY`, **0** tên hoặc MSSV sinh viên lọt vào bên trong prompt được ghi log.
- [ ] **Trace thật xuyên hàng đợi (không đứt ở queue):** Chọn 1 `submissionId` bất kỳ từ walkthrough → tra bằng đúng 1 ID ra đủ log của cả `gateway` + `judge-worker` + `checker`, và mở Trace thấy đủ thời lượng từ HTTP → Queue → Sandbox → Hard rules → từng Model call (kèm tên model + tokens/cost) → Stored verdict.
- [ ] **SLO Alert đã từng bắn thật:** Kiểm tra lịch sử alert hiển thị ít nhất 1 lần `FIRING` có timestamp khớp đúng với log tương ứng (không phải alert cấu hình xong chưa bao giờ kích hoạt).
- [ ] **Load test trung thực & Sandbox luôn BẬT (Tránh điểm 0–4 ở Tiêu chí 4):** Xác nhận script trong `load/` thực sự gửi **80 tài khoản SV khác nhau** trong **`<= 10 giây`** (không gửi tuần tự từng cái một!), chạy qua `docker run` **không mount volume**, giữ nguyên `SANDBOX_MODE=docker` (Brief §5), đạt **80/80**, `0` duplicate, `0` `5xx`, và `load/RESULT.md` chỉ rõ nút cổ chai + link commit sửa thật.
- [ ] **Post-mortem sự cố thật 100% (Tránh 0 điểm & trừ Honesty Adjustment):** Không có placeholder; mọi mốc Timeline khớp chính xác git history/log/alert thật (không `git rebase`/`amend` sau sự cố); có ≥ 1 follow-up đã xong + ≥ 1 follow-up cải thiện phát hiện.
- [ ] **Deployment đúng commit `pa5` & `ACCESS.md` không lọt vào Git:** `GET /api/version` và footer trên `https://leetkob.mangament.io.vn/` khớp `git rev-parse pa5`; `git status` & `git log -- ACCESS.md` hoàn toàn sạch; `ACCESS.md` chỉ tồn tại trong file `.zip` nộp bài và mọi tài khoản (bao gồm Read-Only Observer và Student 2) đều đăng nhập chạy thử thành công.
- [ ] **Video walkthrough quay SAU khi tag `pa5` & Hồ sơ nộp khớp:** Video liên tục ≤ 10 phút trên URL public quay sau khi deploy commit `pa5`; `AI-LOG.md` ghi rõ model production và **chi phí 1 lab đo từ metrics**; tên file `23120244-23120285-23120314_<tổng>.zip` khớp đúng tổng điểm tự đánh giá trong `SELF_ASSESSMENT_REPORT.md`.
