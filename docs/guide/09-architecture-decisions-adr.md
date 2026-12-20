# 09. Lý giải Quyết định Kiến trúc & Trade-offs (Architecture Decision Records — ADR)

> **Mục tiêu:** Giải thích **"Tại sao lại thiết kế như vậy?" (Why & Trade-offs)** cho các lựa chọn kỹ thuật quan trọng nhất của LeeTKOB. Tài liệu này đặc biệt hữu ích khi onboarding chuyên sâu hoặc trả lời vấn đáp/bảo vệ đồ án.

---

## ADR-01: Dùng PostgreSQL 16 (`SKIP LOCKED` + `LISTEN/NOTIFY`) thay vì Redis / BullMQ / RabbitMQ

### Bối cảnh
Hệ thống cần một hàng đợi tin cậy để đẩy bài nộp từ `gateway` sang `judge-worker`, lưu `Idempotency-Key` trong 24h, lưu trạng thái refresh token, và đẩy thông báo chấm bài realtime qua SSE.

### Quyết định
Hợp nhất toàn bộ vào **PostgreSQL 16** thông qua bảng `submission_jobs` (Transactional Outbox + `FOR UPDATE SKIP LOCKED`), `idempotency_records`, `refresh_tokens`, và 2 kênh `pg_notify` (`submission_jobs_ready`, `submission_updates`). **Không triển khai Redis hay RabbitMQ.**

### Lý do & Ưu điểm
1. **Loại bỏ hoàn toàn lỗi Dual-Write:** Trong [`PostgresPersistence.createSubmissionAtomic()`](../../gateway/src/persistence/postgres.store.ts), việc ghi `submissions`, `submission_jobs`, `idempotency_records` và phát `pg_notify` nằm trong **cùng 1 ACID transaction**. Không bao giờ xảy ra tình trạng DB đã lưu bài nộp nhưng broker sập nên mất job (hoặc ngược lại).
2. **Tiết kiệm RAM trên VPS giới hạn (`2–4 GB RAM`):** Bớt hẳn 1–2 container hạ tầng tốn bộ nhớ, dành toàn bộ RAM cho PostgreSQL và các container `leetkob-cpp-sandbox:pa3` khi chạy burst 80 bài đồng thời.
3. **Độ trễ thấp như Push Broker:** Kết hợp `LISTEN submission_jobs_ready` giúp worker thức dậy trong vài mili-giây mà vẫn có fallback polling `1000ms` và `requeueStaleJobs` nếu rớt kết nối.

### Đánh đổi (Trade-offs)
- Ở quy mô hàng chục nghìn job/giây, bảng queue trên Postgres sẽ chịu áp lực `VACUUM` do `UPDATE` liên tục. Tuy nhiên với quy mô môn học (burst 80–500 bài nộp quanh thời điểm deadline), PostgreSQL 16 xử lý dư sức dưới `< 5ms` mỗi lần claim nhờ partial index `idx_jobs_claimable`.

---

## ADR-02: Tự viết C Wrapper `sandbox-exec.c` (Zero Host Mount) thay vì Bind-Mount hay Judge0

### Bối cảnh
Cần biên dịch (`g++ -std=c++17 -O2`) và chạy code C++17 không tin cậy của sinh viên theo 9 yêu cầu cô lập tối thiểu của môn học (`Brief §5` & `FAQ-05`), đồng thời đo chính xác CPU time và RAM (`MLE` vs `RE`).

### Quyết định
Tự đóng gói image [`judge/sandbox/Dockerfile`](../../judge/sandbox/Dockerfile) kèm C POSIX wrapper [`sandbox-exec.c`](../../judge/sandbox/sandbox-exec.c), truyền toàn bộ mã nguồn, binary ELF và test input qua **`stdin`/`stdout` framing**, quản lý container qua [`docker-socket-proxy`](../../docker-compose.yml).

### Lý do & Ưu điểm
1. **Zero Host Volume Mounts (`VOLUMES=0`):** Nhiều hệ thống chấm bài truyền thống ghi code ra `/tmp/host_dir` rồi `docker run -v /tmp/host_dir:/work`. Cách đó dễ gặp lỗi lệch đường dẫn khi chạy Docker-in-Docker / sibling containers, rủi ro symlink/permission (`UID 65534`), và phải mở quyền `VOLUMES=1` trên Docker API. Truyền qua `stdin`/`stdout` giúp bật `--read-only` rootfs tuyệt đối và khóa cứng `VOLUMES=0` ở `docker-proxy`.
2. **Đo tài nguyên chính xác không tính overhead khởi tạo Docker:** `sandbox-exec.c` dùng `wait4(-1, &st, 0, &ru)` ngay bên trong container để lấy `ru_utime + ru_stime` và `ru_maxrss` thực tế của tiến trình bài làm, đồng thời thu hồi mọi tiến trình con mồ côi (`orphan processes`).
3. **Phân biệt rõ `MLE` (tới 512 MB):** Như ghi chú ở `FAQ-05`, Judge0 mặc định không có verdict `MLE` riêng và giới hạn RAM mặc định thấp hơn; tự kiểm soát `--memory <M>m --memory-swap <M>m` + `docker inspect .State.OOMKilled` giúp phân loại chính xác `MLE`, `TLE`, `RE`, `CE`, `WA`, `AC`.

### Đánh đổi (Trade-offs)
- Hiện tại [`DockerSandboxRunner.evaluate()`](../../judge/src/sandbox/docker-runner.ts) khởi tạo 1 container mới hoàn toàn cho **mỗi test case** để đảm bảo test sau không đọc được dữ liệu còn sót trong `/tmp` của test trước. Đổi lại, nếu một bài có rất nhiều test case (ví dụ 50 tests), tổng thời gian tạo/xóa container tuần tự sẽ tăng tuyến tính (~150–300ms/container).

---

## ADR-03: Dùng SQL Thuần (`pg`) & Hand-Written Validation thay vì ORM (TypeORM/Prisma) & `class-validator`

### Bối cảnh
Dự án đòi hỏi các ràng buộc CSDL rất chặt (partial unique index, composite FK `ON DELETE SET NULL (constraint_id)`, advisory lock, `FOR UPDATE SKIP LOCKED`, CTE phức tạp) và định dạng lỗi HTTP chuẩn **RFC 9457** có mảng `errors[]` đa trường.

### Quyết định
Dùng trực tiếp thư viện `pg` (`Pool` / `Client`) với file migration `.up.sql`/`.down.sql` thuần trong [`gateway/migrations/`](../../gateway/migrations/0001_init_pa3_schema.up.sql), và viết hàm validate tường minh ném `problemException()` ([`http-problems.ts`](../../gateway/src/common/http-problems.ts)).

### Lý do & Ưu điểm
1. **Toàn quyền kiểm soát SQL & Khóa đồng thời:** Không bị ORM sinh ngầm truy vấn N+1 hoặc che giấu cơ chế khóa (`pg_advisory_xact_lock`, CTE `requeueStaleJobs`, `percentile_cont` trong observability).
2. **Zero-Downtime Migration minh bạch:** Kiểm soát từng câu `SET lock_timeout = '2s'`, `CHECK`, partial index đúng chuẩn Session 04.
3. **Kiểm soát 100% Contract RFC 9457:** Tránh việc `ValidationPipe` mặc định của NestJS trả format `{ statusCode, message: string[], error }` lệch chuẩn `application/problem+json` hoặc lộ thông tin reflection.

### Đánh đổi (Trade-offs)
- File [`postgres.store.ts`](../../gateway/src/persistence/postgres.store.ts) khá dài (~3.915 LOC) và mọi thay đổi phải duy trì song song ở cả adapter PostgreSQL lẫn adapter In-Memory (`*.store.ts`).

---

## ADR-04: Tách `judge-worker` (Node.js) và `checker` (Python) thành 2 Service/Container riêng biệt

### Bối cảnh
Sau khi chấm test C++ đạt `AC`, hệ thống cần phân tích C++ AST và gọi LLM API.

### Quyết định
Tách thành 2 container riêng: `judge-worker` (Node.js 22, nối mạng `default` + `sandbox_ctrl`) và `checker` (Python 3.12, chỉ nối mạng `default`, không mở port ra host).

### Lý do & Ưu điểm
1. **Ranh giới Cô lập Secret (Blast-Radius Isolation):** `judge-worker` là tiến trình tương tác trực tiếp với Docker daemon (qua `docker-proxy`) để chạy code không tin cậy của sinh viên. Bằng cách **cấm tuyệt đối LLM API key trong `judge-worker`** ([`judge/src/config.ts`](../../judge/src/config.ts) tự crash nếu phát hiện key) và đặt key duy nhất ở `checker`, ngay cả khi có lỗ hổng ở tầng điều phối sandbox thì kẻ tấn công cũng không đọc được biến môi trường chứa `ANTHROPIC_API_KEY`.
2. **Đúng công cụ cho đúng việc:** Hệ sinh thái `tree-sitter-cpp` trên Python 3.12 gọn nhẹ, dễ viết cả HTTP microservice nội bộ (`server.py`) lẫn CLI độc lập (`python -m src`) để giảng viên chạy chấm bộ **held-out eval** trong một container offline/online đơn lẻ theo yêu cầu đề bài.

### Đánh đổi (Trade-offs)
- Thêm 1 bước gọi HTTP nội bộ (`judge-worker` → `http://checker:8000/check`), đòi hỏi xử lý đồng bộ ngân sách timeout (worker phải chừa 3s buffer dưới `CHECKER_TIMEOUT_MS` trong [`checker-http.client.ts`](../../judge/src/checker/checker-http.client.ts)).

---

## ADR-05: Đánh giá Từng Semantic Constraint trong Prompt Riêng + Ép JSON bằng Anthropic `tool_use`

### Bối cảnh
Một bài lab có thể gồm nhiều ràng buộc khác nhau (ví dụ `C1`: cấm container chuẩn, `C2`: tự cấp phát mảng động tăng kích thước, `C3`: giải phóng mọi vùng nhớ đã cấp phát).

### Quyết định
1. Chạy **AST Hard Rules trước**; constraint nào giải quyết được bằng AST thì cắt luôn, không gửi cho LLM.
2. Với các semantic constraints còn lại, lặp và gọi LLM **từng constraint một** (`single_batch = [semantic_constraint]` trong [`semantic_checker.py`](../../checker/src/semantic_checker.py)).
3. Dùng **Forced Tool Use** (`submit_constraint_verdicts` trong [`llm_client.py`](../../checker/src/llm_client.py)) cho Claude API.

### Lý do & Ưu điểm
1. **Chống "Bleed" & Phạt đúp (Anti-Double-Penalization):** Khi gộp nhiều ràng buộc vào chung 1 prompt, LLM rất dễ lấy vi phạm của `C1` (dùng `std::vector` thay vì `new[]`) để đánh `violation` luôn cho `C3` ("không thấy gọi `delete[]`"), gây ra **wrongful deduction** (chỉ tiêu gắt nhất của `eval.mjs`: phải bằng `0`). Tách riêng từng constraint giúp model xét đúng nghĩa đen (vacuously satisfied → `pass`).
2. **Tương thích Proxy & Triệt tiêu Markdown Fence:** Gọi qua proxy `https://api.mwapi.dev` với chuẩn `anthropic-version: 2023-06-01`, `tools` + `tool_choice` tương thích 100% và trả thẳng JSON object vào `block["input"]`, loại bỏ hoàn toàn lỗi `SCHEMA_INVALID` do model bọc ```` ```json ````.

### Đánh đổi (Trade-offs)
- Nếu 1 bài có $M$ semantic constraints ($M > 1$), số lượt gọi LLM và input tokens cho phần mã nguồn sẽ nhân lên $M$ lần, và các lượt gọi chia sẻ chung một `total_deadline`. Với thực tế các bài lab thường chỉ có 1–2 semantic constraints (còn lại là hard rules tốn `$0`), chi phí thực đo vẫn rất thấp (~`$0.18` cho cả 1 lab 80 bài với Claude Haiku 4.5).

---

## ADR-06: Zero-Dependency UI Utilities & Dual API Client (`HttpApiClient` + `MockApiClient`) ở Frontend

### Bối cảnh
Frontend cần chạy mượt trong 3 hoàn cảnh: (1) kết nối backend thật ở production, (2) chạy Vitest unit/UI-invariant tests 100% offline trong vài giây, và (3) cho phép dev UI hoặc demo giao diện ngay cả khi chưa bật Docker/Postgres.

### Quyết định
Chỉ cài `react` + `react-dom`; tự viết Router, `SafeMarkdown`, Browser ZIP Parser, và duy trì 2 triển khai của interface [`LeeTkobApiClient`](../../web/src/api/client.interface.ts): [`HttpApiClient`](../../web/src/api/http-client.ts) và [`MockApiClient`](../../web/src/api/mock-client.ts).

### Lý do & Ưu điểm
1. **Bảo mật Supply Chain & Chống XSS:** Không kéo hàng chục dependency npm cho markdown hay zip giải nén trên trình duyệt; [`SafeMarkdown`](../../web/src/utils/safe-markdown.tsx) dựng trực tiếp cây React element (không bao giờ gọi `dangerouslySetInnerHTML`), triệt tiêu bề mặt XSS khi hiển thị đề bài do TA nhập.
2. **Kiểm thử UI siêu tốc & Độc lập:** Bộ 15 file test Vitest kiểm tra toàn bộ luồng role, SSE, khiếu nại, sửa ràng buộc, observability chỉ mất vài giây mà không cần dựng backend.

### Đánh đổi (Trade-offs)
- [`mock-client.ts`](../../web/src/api/mock-client.ts) lớn (~2.559 LOC) và mỗi khi thêm method vào `LeeTkobApiClient` cần cập nhật cả `HttpApiClient` lẫn `MockApiClient` (hoặc đánh dấu optional `?` trên interface).
