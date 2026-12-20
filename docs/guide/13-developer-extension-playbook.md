# 13. Playbook Mở rộng Tính năng cho Developer Mới

> **Mục tiêu:** Cung cấp công thức từng bước ("Step-by-step Recipes") để thêm API, thêm bảng/cột DB, thêm luật AST Hard Rule hoặc chỉnh sửa UI mà **tuân thủ 100% quy tắc trong [`AGENTS.md`](../../AGENTS.md)** và vượt qua toàn bộ CI Quality Gates ngay lần đầu.

---

## 1. Quy trình Nhánh, Quyền hạn & Bàn giao Bắt buộc (`AGENTS.md`)

1. **Không bao giờ code trực tiếp trên `main`:**
   ```bash
   git checkout main && git pull --ff-only
   git checkout -b feat/<ten-ngan-gon>   # hoặc fix/*, docs/*, chore/*, test/*
   ```
2. **Kiểm tra Phân quyền 3 Tầng (Three-Tier Permissions):**
   - **Tier 2 (Phải hỏi xác nhận trước khi sửa):** Sửa schema DB (`gateway/migrations/`), sửa contract trong `docs/contract/`, sửa `.github/workflows/ci.yml`, hoặc cài thêm package mới.
   - **Tier 3 (Cấm tuyệt đối):** Không commit secret/API key, không sửa `leetkob-eval/` (`eval.mjs`, `labels.jsonl`, `.cpp`), không nhắc tên đề dev-set trong `checker/src/`, không tắt/làm yếu test để ép CI xanh.
3. **Trước khi commit/push:**
   - Chạy đủ 4 cổng chất lượng ở thư mục gốc:
     ```bash
     npm run lint && npm run format:check && npm run typecheck && npm run test
     ```
   - Nếu có thay đổi biến môi trường, lệnh CLI hoặc bước cài đặt → cập nhật [`README.md`](../../README.md) trong cùng nhánh.
   - Ghi thêm mục mới vào cuối [`AI-LOG.md`](../../AI-LOG.md) theo đúng cấu trúc (`Tool`, `Asked for`, `Kept`, `Changed`, `Rejected`, `Validation`).

---

## 2. Công thức 1: Thêm một HTTP API Endpoint Mới từ Đầu đến Cuối

Ví dụ cần thêm một endpoint mới trên Gateway và nối lên Frontend:

1. **Bước 1 — Viết Contract trước (`docs/contract/*.md`):**
   - Đọc skill [`.agents/skills/write-api-contract/SKILL.md`](../../.agents/skills/write-api-contract/SKILL.md).
   - Quy định rõ: Method & Path (hỗ trợ cả `/` và `/v1/`), bảng phân quyền cho đủ **4 vai trò** (`STUDENT`, `TA`, `ADMIN`, `OBSERVER` — nhớ chặn `OBSERVER` `403` nếu không phải endpoint đọc observability!), headers (`Content-Type`, `Idempotency-Key` nếu là `POST`), request/response JSON schema, danh mục lỗi RFC 9457, quy tắc cursor pagination nếu trả danh sách.
2. **Bước 2 — Cài đặt Dual Persistence (`PostgresPersistence` + `InMemory`):**
   - Thêm câu lệnh SQL parameterized (`$1, $2...`) vào [`gateway/src/persistence/postgres.store.ts`](../../gateway/src/persistence/postgres.store.ts) và hàm map dữ liệu ở [`mappers.ts`](../../gateway/src/persistence/mappers.ts) (nhớ đổi điểm sang centipoints / tiền sang microdollars).
   - Thêm logic tương đương trên bộ nhớ vào `*.store.ts` (`AuthStore` / `ClassesStore` / `LabsStore` / `SubmissionStore`) để toàn bộ contract test chạy offline không cần Postgres.
3. **Bước 3 — Service & Controller (`gateway/src/<module>/`):**
   - Gắn `@UseGuards(JwtAuthGuard)` (hoặc `ClassOwnershipGuard`).
   - Validate `assertJsonContentType()` cho `POST`/`PATCH`, gom đầy đủ lỗi từng trường và ném `problemException(HttpStatus.BAD_REQUEST, detail, undefined, errors)` ([`http-problems.ts`](../../gateway/src/common/http-problems.ts)).
   - Kiểm tra quyền sở hữu lớp/bài nộp trực tiếp từ Store/DB (không chỉ dựa vào JWT claims).
4. **Bước 4 — Viết Contract Tests (`gateway/test/*.contract.spec.ts`):**
   - Dùng helper [`gateway/test/support/test-app.ts`](../../gateway/test/support/test-app.ts) (khởi tạo app qua đúng `configureApplication(app)` như production).
   - Test đủ: `200`/`201` (cả path gốc và `/v1/...`), `400` (kèm `errors[]`), `401` (thiếu/hết hạn/sai chữ ký/dùng nhầm refresh token), `403` (sai role, cross-class TA, cross-student IDOR, `OBSERVER`), `404`, `409`, `415`, và kiểm chứng **DB không bị thay đổi sau mọi lỗi `4xx`**.
5. **Bước 5 — Nối lên Frontend (`web/src/api/`):**
   - Khai báo method trên [`LeeTkobApiClient`](../../web/src/api/client.interface.ts).
   - Cài đặt gọi thật trong [`HttpApiClient`](../../web/src/api/http-client.ts) và mô phỏng tương ứng trong [`MockApiClient`](../../web/src/api/mock-client.ts).
   - Viết test Vitest kiểm tra giao diện cho cả trạng thái thành công và khi hiển thị lỗi `ProblemBanner` / `ForbiddenPanel`.

---

## 3. Công thức 2: Thêm Migration SQL Mới (Zero-Downtime Expand-Migrate-Contract)

1. Tạo cặp file đánh số tiếp theo trong `gateway/migrations/`:
   - `0008_<mo_ta>.up.sql` (bắt đầu bằng `SET lock_timeout = '2s';`)
   - `0008_<mo_ta>.down.sql` (hoàn tác sạch sẽ theo thứ tự ngược lại)
2. **Quy tắc an toàn:**
   - Chỉ mở rộng (**Expand**): thêm bảng mới hoặc cột nullable / có default tĩnh; không đổi tên hay xóa cột đang được code cũ đọc trong cùng 1 bước deploy.
   - Đẩy mọi bất biến xuống `NOT NULL`, `CHECK`, `UNIQUE`, `FOREIGN KEY` và đánh index đúng theo thứ tự cột `WHERE` trước, cột `ORDER BY` sau.
3. Mở [`gateway/src/persistence/migrations.ts`](../../gateway/src/persistence/migrations.ts):
   - Khai báo hằng phiên bản mới, cập nhật `LATEST_MIGRATION_VERSION`, và **nhớ thêm phiên bản mới vào mảng `versionsToCheck` trong `assertMigrationsApplied()`**.
4. Viết/cập nhật test kiểm chứng up + rollback down trong [`gateway/test/database-hardening.spec.ts`](../../gateway/test/database-hardening.spec.ts).

---

## 4. Công thức 3: Mở rộng Luật C++ AST hoặc Tinh chỉnh Prompt LLM trong `checker/`

1. **Khi sửa AST Hard Rules ([`checker/src/hard_rules.py`](../../checker/src/hard_rules.py)):**
   - Đảm bảo không quét nhầm vào `_IGNORED_SUBTREE_TYPES` (`comment`, `string_literal`, `raw_string_literal`, `char_literal`, `concatenated_string`).
   - Kiểm tra cả trường hợp gọi trực tiếp (`std::foo`), gọi qua `using namespace std;`, `namespace s = std;`, macro `#define`, và trường hợp sinh viên tự định nghĩa hàm trùng tên (`trap`).
   - Thêm unit test vào [`checker/tests/test_hard_rules.py`](../../checker/tests/test_hard_rules.py).
2. **Khi chỉnh sửa Prompt ngữ nghĩa ([`checker/src/sanitizer.py`](../../checker/src/sanitizer.py)):**
   - **Tuyệt đối tổng quát (Problem-Agnostic):** Không được nhắc tới `sort-merge`, `binary-search`, `dynamic-array`, `reverse-words`, `gcd-euclid`, `reverse-recursive` hay tên file `s01..s09` — chạy `pytest checker/tests/test_pa3_anti_overfit.py` để xác nhận.
   - Không bao giờ đưa mức trừ (`deduction`) vào prompt hoặc cho phép LLM xuất khóa điểm.
3. **Chạy kiểm chứng Offline & Online:**
   ```bash
   # 1. Lint + Format + Strict Mypy + Pytest offline ($0.00):
   python3 -m ruff check checker
   python3 -m ruff format --check checker
   python3 -m mypy checker/src checker/tests
   python3 -m pytest checker

   # 2. Chạy offline MODEL_OFF=1 trên cả 2 bộ eval và chấm bằng eval.mjs:
   (cd checker && MODEL_OFF=1 python3 -m src --data ../leetkob-eval -o /tmp/dev-off.jsonl)
   node leetkob-eval/eval.mjs --data leetkob-eval --predictions /tmp/dev-off.jsonl

   (cd checker && MODEL_OFF=1 python3 -m src --data ../leetkob-eval-team -o /tmp/team-off.jsonl)
   node leetkob-eval/eval.mjs --data leetkob-eval-team --predictions /tmp/team-off.jsonl
   ```
   *(Nếu sửa logic ảnh hưởng semantic verdicts, chạy thêm real-model eval với `ANTHROPIC_API_KEY` để đảm bảo `wrongful = 0`, `recall >= 90%`, `unsure <= 20%` trên cả hai tập.)*
