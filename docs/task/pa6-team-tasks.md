# Phân công PA#6 · LeeTKOB (Final Demo & Individual Oral)

- **Hạn nộp `SELF_ASSESSMENT_REPORT.pdf`:** **22:00 Thứ Ba, 05/01/2027** (commit file `SELF_ASSESSMENT_REPORT.pdf` vào **thư mục gốc repo** trên `main`, 1 thành viên dán link commit đó lên Classroom PA#6 — **không nén ZIP**, không ghi điểm trong tên file).
- **Lịch Demo & Vấn đáp cá nhân:** **Từ 08:00 Thứ Năm, 07/01/2027** (online Google Meet, vào phòng trước ít nhất **15 phút**; mỗi nhóm 3 người ~**18 phút**: `1 phút` Check build + `7 phút` Main flow & failure cases + `4 phút` LLM workflow trực tiếp từ repo + `2 phút × 3` vấn đáp cá nhân).
- **Cơ chế điểm PA#6 (`15%` tổng kết môn):**
  - `Team mark (100)` = `Final Build (60: F1–F11)` + `LLM Workflow (40: W1–W4)` ± Honesty Adjustment (`±10` = `0`, `+11..+20` = `-3`, ...).
  - `Individual mark` = `min(100, team_mark × min(1.2, 3 × c / 100, oral_level_cap))`. Với tỷ lệ thống nhất **`34 / 33 / 33`** (cách `33.3%` trong vòng `±5` điểm → tính chia đều `factor = 1.0`), mức Oral Level quyết định hệ số tối đa (`A: 1.2`, `B: 1.0`, `C: 0.75`, `D: 0.5`, `E: 0`).
- **Tài liệu tham chiếu:** [PA6_rubric.md](../rubric/PA6_rubric.md) · [SELF_ASSESSMENT_REPORT.md](../../SELF_ASSESSMENT_REPORT.md) · [PA5.md](../../PA5.md) · [AGENTS.md](../../AGENTS.md) · [AI-LOG.md](../../AI-LOG.md).

---

## 1. Đối chiếu hiện trạng trước buổi Demo (01/01/2027)

| Hạng mục | Hiện trạng (`main` `52b7562` / VPS `f440362`) | Phần cần hoàn thiện trước 05–07/01/2027 | Phụ trách |
| --- | --- | --- | :---: |
| **`F7` / Rule `G4` (*a lab with a low cap*)** | `MAX_LLM_CALLS_PER_LAB=200` và `MAX_LLM_COST_USD_PER_LAB=$2.00` hiện đặt ở biến môi trường `judge-worker` ([config.ts](../../judge/src/config.ts#L121)), chưa có ô chỉnh cap riêng cho từng lab trên UI tạo lab. | Bổ sung trường tùy chọn **`maxLlmCalls`** (per-lab override, nullable, `CHECK > 0`, mặc định dùng `MAX_LLM_CALLS_PER_LAB`) qua DB migration `0008` → Gateway API → Judge Worker → UI `TaCreateLabPage.tsx` để giám khảo test trực tiếp lab cap thấp (ví dụ `maxLlmCalls = 1`) ngay trên VPS mà không cần restart container. | **P1 (Duy)** |
| **Xuất & nộp `SELF_ASSESSMENT_REPORT.pdf`** | Đã cập nhật xong bản nguồn [SELF_ASSESSMENT_REPORT.md](../../SELF_ASSESSMENT_REPORT.md) (tỷ lệ `34/33/33`, `W1` = PR #57, `W4.3` = `Tool: none` ở `AI-LOG.md:1546-1556`). Chưa xuất PDF. | Sau khi hoàn tất `P1` (cập nhật lại Mục 4 trong `SELF_ASSESSMENT_REPORT.md` và cập nhật link CI run mới nhất ở `W2.1`), xuất **`SELF_ASSESSMENT_REPORT.pdf`** ở thư mục gốc repo, kiểm tra trực quan mọi bảng giữ nguyên dạng bảng, merge lên `main` và nộp link commit trước **22:00 05/01/2027**. | **P2 (Ninh)** |
| **Đồng bộ VPS với commit demo (`Check the build`)** | VPS live `https://leetkob.mangament.io.vn/api/version` đang chạy `f440362341ab` (`pa5`). Đã qua hạn chấm PA#5 (`30/12/2026`). | Deploy bản `main` mới nhất (sau khi merge `P1` + `P2`) bằng `DEPLOY_MODE=tunnel ./deploy/deploy.sh`, xác nhận `/api/version` và `AppFooter` khớp tuyệt đối `git log -1`, kiểm tra lại kết nối live `api.mwapi.dev`, và mở sẵn SSH standby để demo nóng Rule `Q1` (`docker compose stop/start judge-worker`). | **P3 (Khoa)** |
| **Diễn tập Demo 18 phút (Build + Workflow)** | Chưa tổng duyệt full 3 máy share toàn màn hình qua Google Meet. | Chạy thử trọn bộ `1 phút` Check build + `7 phút` Main flow & failure cases (`T1`, `Q1`, `M1–M9`, `D1`, `G4–G5`, `H1–H3`, `A1–A3`) + `4 phút` Workflow `W1`–`W4` từ các link trong `SELF_ASSESSMENT_REPORT.pdf` + chạy sẵn CLI `checker` local cho câu hỏi Area D. | **P4 (Cả nhóm)** |
| **Chuẩn bị Vấn đáp cá nhân (Area A–D)** | Tỷ lệ chia đều `34/33/33`, mỗi thành viên phải tự trả lời câu hỏi về code/commit của mình và luồng chung (không được nhắc bài). | Mỗi thành viên rà lại các file/commit chính thuộc tên mình trên `git log --author`, `AI-LOG.md`, Post-mortem, và luyện giải thích trực tiếp trên code thật (không mở AI assistant trong lượt hỏi). | **P5 (Cả nhóm)** |

---

## 2. Danh sách Task chi tiết PA#6

- [ ] **P1 · Bổ sung cấu hình `maxLlmCalls` riêng cho từng Lab (Nguyễn Nhật Duy · Hoàn thiện demo sống Rule `G4` · Ưu tiên cao).**
  - _Nhánh:_ `feat/pa6-per-lab-llm-cap` _(Tier 2: xin duyệt contract & migration `0008` trước khi code)_
  - **Contract (`docs/contract/auth-and-labs.md`, `docs/contract/queue-and-judge.md`):**
    - Bổ sung trường tùy chọn `maxLlmCalls?: number | null` (số nguyên dương, ví dụ `1..5000`, `null` = dùng mặc định `MAX_LLM_CALLS_PER_LAB` của hệ thống) vào payload `POST /labs` và response `Lab` (ẩn khỏi `LabStudentView` để không lộ nội bộ cho SV), đồng thời đính kèm `maxLlmCalls` vào `submission_jobs.payload` gửi cho `judge-worker`.
  - **Database Migration (`gateway/migrations/0008_add_lab_max_llm_calls.{up,down}.sql`):**
    - Expand-only (`SET lock_timeout = '2s'`): thêm cột `max_llm_calls INTEGER NULL CHECK (max_llm_calls IS NULL OR max_llm_calls > 0)` vào bảng `labs`; cập nhật `gateway/src/persistence/migrations.ts` và các bài test chuỗi migration.
  - **Gateway (`gateway/src/labs/`, `gateway/src/persistence/postgres.store.ts`, `gateway/src/submissions/submissions.store.ts`):**
    - Validate `maxLlmCalls` trong `POST /labs` (trả RFC 9457 `400` nếu không phải số nguyên dương), lưu vào `labs`, và truyền `lab.maxLlmCalls` vào `buildSubmissionJob`.
  - **Judge Worker (`judge/src/queue/worker.ts`, `judge/src/types.ts`):**
    - Khi kiểm tra ngân sách dưới `withLabBudgetLock`, dùng `const effectiveMaxCalls = job.payload.maxLlmCalls ?? this.maxLlmCallsPerLab;` (vẫn giữ trần cứng `MAX_LLM_COST_USD_PER_LAB` & `MAX_LLM_COST_USD_TOTAL` làm lớp bảo vệ thứ 2).
  - **Web UI (`web/src/pages/ta/TaCreateLabPage.tsx`, `web/src/types/lab.ts`, `web/src/api/`):**
    - Thêm ô nhập tùy chọn *"Giới hạn lượt gọi LLM cho lab (tùy chọn — mặc định 200)"* ở bước cấu hình ràng buộc của Wizard tạo lab; hiển thị rõ mức cap của lab ở màn hình quản lý TA.
  - **Tests & Validation:**
    - Thêm unit/contract tests ở `gateway/test/` (tạo lab có/không có `maxLlmCalls`, validate `<= 0` → `400`, ẩn khỏi student view), `judge/test/cost-cap-and-trace.spec.ts` (lab đặt `maxLlmCalls: 1` → bài 1 gọi LLM, bài 2 thành `unsure` với `COST_CAP_EXCEEDED` trong khi hard rules vẫn chạy bình thường), và `web/src/api/`.
    - Chạy xanh 4 quality gates offline (`npm run lint`, `format:check`, `typecheck`, `test`) + CI xanh trên GitHub Actions.

- [ ] **P2 · Chốt & xuất `SELF_ASSESSMENT_REPORT.pdf` tại root repo trước 22:00 Thứ Ba, 05/01/2027 (Phạm An Ninh · Bắt buộc).**
  - Cả 3 thành viên (`23120244`, `23120285`, `23120314`) đọc kỹ và xác nhận toàn bộ nội dung [SELF_ASSESSMENT_REPORT.md](../../SELF_ASSESSMENT_REPORT.md) (đặc biệt Mục 1 tỷ lệ `34/33/33`, Mục 2 `F1`–`F11`, Mục 3 `W1`–`W4`, Mục 4).
  - Nếu `P1` đã merge trước `05/01`: cập nhật Mục `F7` & gỡ mục `P1` khỏi Mục 4 của `SELF_ASSESSMENT_REPORT.md`, đồng thời cập nhật link CI run xanh mới nhất ở dòng `W2.1`.
  - Xuất **`SELF_ASSESSMENT_REPORT.pdf`** trực tiếp tại thư mục gốc repo (`LeeTKOB_AWAD/SELF_ASSESSMENT_REPORT.pdf`) bằng Chromium print-to-PDF với CSS căn trang sạch; **kiểm tra trực quan từng trang PDF** xác nhận toàn bộ bảng (`Who did what`, `F1`–`F11`, `W1`–`W4`, `Team total`) hiển thị nguyên vẹn dạng bảng, không cắt chữ, không gãy cột.
  - Commit, push, mở PR, merge vào `main` và **dán link commit trên GitHub lên Assignment PA#6 trên Classroom trước 22:00 Thứ Ba, 05/01/2027**.

- [ ] **P3 · Triển khai bản `main` cuối lên VPS & kiểm tra sức khỏe Live (`api.mwapi.dev`, `Q1` SSH standby) (Huỳnh Đăng Khoa · Trước 06/01/2027).**
  - Sau khi `main` đã merge `P1` (nếu làm trước hạn) + `P2`, kéo `main` mới nhất trên VPS và chạy `DEPLOY_MODE=tunnel ./deploy/deploy.sh` (tự động chạy migration `0008` nếu có).
  - Kiểm tra:
    1. `GET https://leetkob.mangament.io.vn/api/version` và `AppFooter` trên web trả đúng `git rev-parse --short=12 main` khớp 100% `git log -1` trên máy demo.
    2. `GET https://leetkob.mangament.io.vn/api/health` trả `200 {"status":"ok","persistence":"postgres"}`.
    3. Thử nộp 1 bài thật có ràng buộc ngữ nghĩa để xác nhận `api.mwapi.dev` (`claude-haiku-4-5-20251001`) trả `LLM_OK` ổn định (không dính `404`/`PROVIDER_ERROR`) và còn đủ quota prepaid.
    4. Chuẩn bị sẵn phiên SSH vào VPS trong buổi sáng `07/01` để thực thi lệnh `docker compose -f docker-compose.yml -f docker-compose.prod.yml stop judge-worker` / `start judge-worker` ngay lập tức nếu giám khảo kiểm tra sống Rule **`Q1`**.

- [ ] **P4 · Diễn tập trọn vẹn kịch bản Demo 18 phút trên Google Meet (Cả nhóm · 06/01/2027).**
  - **Chuẩn bị trước giờ gọi tên (vào Meet sớm ≥ 15 phút, có sẵn thẻ sinh viên để giơ camera):**
    - Mỗi thành viên dùng máy riêng, camera & mic bật, repo clone đúng commit `main` đang chạy trên VPS.
    - Máy demo mở sẵn **6 cửa sổ/profile trình duyệt riêng** đã đăng nhập sẵn: `marking_admin`, `marking_ta1` (lớp A), `marking_ta2` (lớp B), `marking_student1` (lớp A), `marking_student2` (lớp A), và `marking_observer` (`/admin/observability`).
    - Mở sẵn 1 tab/thư mục bookmark chứa đúng các bằng chứng `W1`–`W4` trong `SELF_ASSESSMENT_REPORT.pdf` (PR #57, `docs/task/pa4-team-tasks.md`, CI runs `51021549964` / `46789335875` / `46790886860` / `46792137109`, `AGENTS.md`, `AI-LOG.md`, `.github/CODEOWNERS`, `.github/workflows/ci.yml`).
    - Terminal máy demo cài sẵn môi trường để chạy được ngay lệnh `pytest`, `npm run test`, `leetkob-eval/eval.mjs`, và CLI checker (`MODEL_OFF=1` + model thật có API key cục bộ cho câu hỏi Area D).
  - **Chạy nháp đúng khung thời gian:**
    1. **1 phút — Check build:** Mở `/api/version` + footer web + `git log -1` trên terminal.
    2. **7 phút — Main flow (`sort-merge` với deadline `+2 phút`, 1 hard rule + 1 LLM constraint) + Failure cases:**
       - `TA1` tạo lab → `SV1` nộp bài đúng, `SV2` nộp bài vi phạm → xem trạng thái SSE đổi realtime không reload → `SV2` thử khiếu nại trước Publish (`409`, **`A1`**) → `TA1` mở Review Queue, thử Publish khi chưa duyệt (`409`, **`H2`**) → duyệt & Publish → `SV1`/`SV2` xem điểm & khoản trừ → `SV2` khiếu nại, `TA1` bác/chấp nhận (`resolvedByName`/`resolvedAt`/`taDecisionReason`, **`A3`**) → `OBSERVER` mở Logs & 7-span Trace của `SV2`.
       - Chuẩn bị sẵn file/lệnh thử nhanh nếu giám khảo yêu cầu: attack sandbox `judge/attacks/01_network.cpp` hoặc `09a_env_secrets.cpp` (**`M1`/`M9`**), trap `sort` tự viết (**`D1`**), bài prompt injection (**`G5`**), lab `maxLlmCalls=1` (**`G4`**), `TA2` gọi thẳng API lab/queue lớp A (`403`, **`T1`/`H3`**), `SV1` khiếu nại bài `SV2` (`403`, **`A2`**), dừng/bật `judge-worker` (**`Q1`**).
    3. **4 phút — Trình bày LLM Workflow (không dùng slide, mở thẳng từ repo):** Lướt nhanh `W1.1`–`W1.5` (PR #57) → `W2.1`–`W2.3` → `W3.1`–`W3.3` → `W4.1`–`W4.3`.

- [ ] **P5 · Ôn tập Vấn đáp cá nhân theo 4 mảng (Area A, B, C, D — Cả nhóm · 06/01/2027).**
  - **Quy tắc phòng thi:** Tắt hoàn toàn AI assistant trong lượt trả lời; được mở code, `git log`/`git blame`/`git diff`, test, CI, dashboard; đồng đội giữ im lặng; nếu chưa nhớ ngay hãy nói *"Em chưa nhớ ngay, em xin mở file X để kiểm tra"* rồi tìm và giải thích chính xác.
  - **Phạm An Ninh (`23120314`) — Trọng tâm ôn:**
    - `judge/src/queue/worker.ts` (lease heartbeat, `locked_by` fencing, `withLabBudgetLock` chống TOCTOU, retry vs terminal `unsure`), `judge/sandbox/sandbox-exec.c` & `docker-runner.ts` (`M1`–`M9`, `wait4` rusage, `FAQ-05` `3×` wall time), `gateway/src/submissions/submission-events.service.ts` (SSE + PG `LISTEN/NOTIFY` vs WebSocket/polling), `.github/workflows/ci.yml` (`Eval Gate` fork-PR guard, SHA-256 check, `CODEOWNERS`), `gateway/src/observability/slo-alert.service.ts` (rolling `15m` SLO & `unsure_rate`), và toàn bộ luồng đầu-cuối (upload → queue → sandbox → checker → review queue → Publish).
  - **Nguyễn Nhật Duy (`23120244`) — Trọng tâm ôn:**
    - `gateway/src/submissions/` (idempotency SHA-256 + student/lab scope, RFC 9457 exception filter, `pass-sampling.ts` `HMAC-SHA256` seeded 10% sampling vs incremental bias, `publishLabAtomic` `FOR UPDATE`, `createGradeAppeal`/`resolveGradeAppeal` `FAQ-12`/`FAQ-13`/`FAQ-14`), `gateway/migrations/0005`–`0007`, `gateway/src/observability/` (7-span tracing, redactor chống lộ secret/PII, `OBSERVER` RBAC 22 route `403`, SLO alerts), `load/load-test.mjs` & Post-mortem `2026-12-21` (tín hiệu nào phát hiện đầu tiên, dòng log/trace nào chỉ ra nút cổ chai `WORKER_CONCURRENCY=2` & `MAX_LLM_CALLS_PER_LAB=25`, commit `7b53a88` cải thiện gì), và *Where we stop it* (tại sao chặn ở Publish + rủi ro 90% `pass` không lấy mẫu).
  - **Huỳnh Đăng Khoa (`23120285`) — Trọng tâm ôn:**
    - `checker/src/hard_rules.py` (Tree-sitter C++17 AST xử lý trap `sort`, comment, string literal, `#include <algorithm>` cho `std::swap`), `checker/src/sanitizer.py` (xóa comment & PII, data framing chống prompt injection), `checker/src/guardrails.py` & `semantic_checker.py` (cả 5 guardrails `G1`–`G5`, `64b3d7a`–`7ef0783`, mutation checks, `tool_use` schema), `checker/src/llm_client.py` (Anthropic + Gemini fallback, `HTTP 429` pacing, `30s` socket cap, `HTTPS_PROXY`), `checker/src/structured_logger.py` (redaction + `80`-way concurrency), `AGENTS.md` (3-tier permissions + sự cố 2026-11-04), và thực hành Area D chạy CLI `checker` dự đoán kết quả trên bài C++ bất kỳ.

---

## 3. Mốc thời gian thực hiện (01/01 – 07/01/2027)

| Ngày | Mốc chính | Đầu ra kiểm chứng |
| --- | --- | --- |
| **01/01/2027** | Chốt bản nháp [SELF_ASSESSMENT_REPORT.md](../../SELF_ASSESSMENT_REPORT.md), thêm mục `Tool: none` vào `AI-LOG.md` & tạo kế hoạch PA#6 | 3 thành viên đọc & đồng ý tỷ lệ `34/33/33` + nội dung báo cáo |
| **02/01 – 04/01/2027** | Thực hiện **`P1`** (per-lab `maxLlmCalls` UI/API/Worker) & chạy CI xanh | PR `P1` merge vào `main`, test `G4` lab cap thấp xanh 100% |
| **05/01/2027 (trước 22:00)** | Thực hiện **`P2`** — cập nhật `SELF_ASSESSMENT_REPORT.md` (nếu có `P1`), xuất **`SELF_ASSESSMENT_REPORT.pdf`** ở root, merge `main` & **nộp link commit lên Classroom** | `SELF_ASSESSMENT_REPORT.pdf` có mặt ở root `main`, bảng hiển thị chuẩn, đã nộp đúng hạn |
| **06/01/2027** | Thực hiện **`P3` + `P4` + `P5`** — Khoa redeploy VPS khớp `git log -1`, cả nhóm tổng duyệt Meet 18 phút & tự vấn đáp Area A–D | `/api/version` khớp `main`, `api.mwapi.dev` `LLM_OK`, chạy trơn tru main flow + workflow trong 12 phút |
| **07/01/2027 (08:00)** | **Final Demo & Individual Oral (Google Meet)** | Vào phòng sớm ≥ 15 phút, cầm sẵn thẻ SV, bật sẵn 6 cửa sổ tài khoản & các tab bằng chứng |
