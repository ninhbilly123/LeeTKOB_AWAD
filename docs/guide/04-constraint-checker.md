# 04. Constraint Checker Pipeline & Eval (`checker/`, `leetkob-eval*`)

> **Thư mục mã nguồn:** `checker/`, `leetkob-eval/`, `leetkob-eval-team/`  
> **Vai trò:** Service Python 3.12 **duy nhất** được phép giữ `ANTHROPIC_API_KEY` / `GEMINI_API_KEY`. Thực hiện kiểm tra ràng buộc 4 tầng (AST Hard Rules → Sanitizer → Semantic LLM → Guardrails) và cung cấp CLI chấm các bộ benchmark eval.

---

## 1. Entrypoints & Giao diện Dịch vụ

1. **HTTP Server nội bộ ([`checker/src/server.py`](../../checker/src/server.py))**:
   - Chạy qua `python -m src.server` (override entrypoint của [`checker/Dockerfile`](../../checker/Dockerfile), chạy dưới non-root user `10001:10001`, không mở port ra host).
   - Dùng `ThreadingHTTPServer` (`request_queue_size = 128`) giữ 1 `LlmTransport` dùng chung (khởi tạo thread-safe qua `_transport_lock`) để bảo toàn bộ đếm giãn cách request (`CHECKER_MIN_INTERVAL_MS`).
   - `GET /health` → `200 { "status": "ok", "service": "checker", "modelOff": bool }`.
   - `POST /check` → Giới hạn `Content-Length` trong `[1, 1_048_576]` (1 MiB), validate `parse_check_request()`, truyền `X-Request-Id` qua log JSON đã redact (`structured_logger.py`) ra `stderr`, gọi `check_submission()`.
   - Bắt `SIGTERM`/`SIGINT` và gọi `server.shutdown()` trên một daemon thread riêng để tránh deadlock với `serve_forever()`.
2. **CLI Đánh giá Eval ([`checker/src/cli.py`](../../checker/src/cli.py), [`checker/src/__main__.py`](../../checker/src/__main__.py))**:
   - Entrypoint mặc định của Docker image (`python -m src --data <dir> -o <pred.jsonl> --call-log <log.jsonl> --timeout 45 --delay-ms 300`).
   - Đọc `<dataset>/problems/<pid>/{statement.md, constraints.json}` và `<dataset>/solutions/<pid>/*.cpp`, xuất định dạng JSONL chuẩn `eval.mjs`:
     `{"solution":"sort-merge/s03","constraint":"C1","verdict":"violation","evidence":[{"line":12,"text":"..."}]}`

---

## 2. Pipeline Kiểm tra Ràng buộc 4 Tầng ([`checker/src/semantic_checker.py`](../../checker/src/semantic_checker.py))

```mermaid
flowchart TD
    In["Input: sourceCode, statement, constraints[], studentIdentifiers[], costCapExceeded"]
    S1["Tầng 1: AST Hard Rules (hard_rules.py)\ntree-sitter-cpp 2-pass indexing"]
    Q1{"Còn semantic\nconstraints?"}
    DoneHR["Trả kết quả ngay\nmodel=null, callLogs=[]"]
    QOff{"MODEL_OFF=1?"}
    QCap{"costCapExceeded\n== True?"}
    UnsureOff["Trả unsure(MODEL_OFF)"]
    UnsureCap["Trả unsure(COST_CAP_EXCEEDED)"]
    S2["Tầng 2: Sanitizer (sanitizer.py)\nXóa comment giữ dòng 1-based\nẨn danh PII -> [REDACTED]\nChặn XML tags -> [TAG_REDACTED]"]
    Loop["Vòng lặp từng Semantic Constraint độc lập\n(chia sẻ chung total_deadline)"]
    S3["Tầng 3: LLM Client (llm_client.py)\nAnthropic tool_use (temp=0) / Gemini JSON\nPacing + Backoff 429/5xx"]
    S4["Tầng 4: Guardrails (guardrails.py)\nStrict JSON, cấm score/deduction\nĐối chiếu từng dòng evidence với code gốc"]
    Retry{"SCHEMA_INVALID\n& còn >= 1.0s\n& attempt == 0?"}
    RetryPrompt["Nối _SCHEMA_RETRY_SUFFIX\nRetry tối đa 1 lần"]
    Out["CheckerResult {results[], callLogs[], hardRulesMs}"]

    In --> S1 --> Q1
    Q1 -->|"Không (100% Hard Rules)"| DoneHR
    Q1 -->|"Có"| QOff
    QOff -->|"Có"| UnsureOff
    QOff -->|"Không"| QCap
    QCap -->|"Có"| UnsureCap
    QCap -->|"Không"| S2 --> Loop --> S3 --> S4 --> Retry
    Retry -->|"Có"| RetryPrompt --> S3
    Retry -->|"Không"| Out
```

---

## 3. Chi tiết Kỹ thuật từng Tầng

### 3.1 Tầng 1: Deterministic C++ AST Hard Rules ([`checker/src/hard_rules.py`](../../checker/src/hard_rules.py))
- **Phân loại ban-list:** Chỉ nhận diện các ràng buộc bắt đầu bằng `^\s*do\s+not\s+(?:use|call)\b` (case-insensitive) kèm ít nhất 1 token trong backticks `` `...` ``. Các ràng buộc khác chuyển thẳng sang Tầng 3.
- **2-Pass AST Traversal với `tree-sitter-cpp`** (bỏ qua hoàn toàn `comment`, `string_literal`, `raw_string_literal`, `char_literal`, `concatenated_string` để không dính bẫy `trap` hay `injection` trong comment/string):
  - **Pass 1 (`collect_user_defs`):** Ghi nhận hàm, struct/class, method định nghĩa ngoài class (`MyList::sort`), field/method prototype của người dùng (trừ `namespace std`) vào `user_defined_global`, `user_defined_by_ns`, `user_defined_methods` để không phạt nhầm hàm trùng tên do sinh viên tự viết (như hàm `sort` tự cài).
  - **Pass 2 (`walk`):** Thu thập:
    - `#include` (kể cả alias C/C++ stdlib như `cstdlib`↔`stdlib.h`, `cstring`↔`string.h`, `cstdio`↔`stdio.h`, `cmath`↔`math.h`).
    - `#define` / macro và thực hiện **mở rộng macro đệ quy tối đa 5 tầng** (`_expand_macro_tokens`, chống vòng lặp vô hạn) để phát hiện chiêu giấu hàm cấm sau macro (`disguised`).
    - `namespace s = std;` (`namespace_alias_definition`), `using namespace std;`, `using std::sort;`.
    - Các từ khóa & storage specifiers (`goto`, `new`, `delete`, `for`, `for_range_loop`, `while`, `do`, `switch`, `try`, `catch`, `throw`, `auto`, `static`, `mutable`, `extern`, `register`, `thread_local`).
    - `qualified_identifier` (xử lý lồng nhau bên trong `template_argument_list` như `std::vector<std::string>` và `std::ranges::*`).
  - **Ngoại lệ `<algorithm>` chỉ dùng `std::swap` (`hard_rules.py#L597-L598`):** Nếu đề cấm `<algorithm>` nhưng bài chỉ `#include <algorithm>` để dùng `std::swap` (không dùng 51 hàm khác trong `_NON_SWAP_ALGORITHM_SYMBOLS`), engine cho qua (`pass`).

### 3.2 Tầng 2: Sanitizer & Chiến lược Prompt ([`checker/src/sanitizer.py`](../../checker/src/sanitizer.py))
- **Xóa comment bảo toàn số dòng (`sanitize_cpp_source`):** Dùng `tree-sitter` tìm toàn bộ byte span của nút `comment`, thay thế mọi ký tự khác `\n` thành dấu cách (`_blank_preserving_newlines`). Nhờ đó số dòng 1-based (`1: ...`, `2: ...`) giữ nguyên tuyệt đối để đối chiếu ngược lại `original_lines`.
- **Ẩn danh PII sinh viên:** Sắp xếp `studentIdentifiers` dài nhất trước, bỏ qua 47 token C++ được bảo vệ (`_PROTECTED_CPP_TOKENS` như `int`, `std`, `sort`, `mid`, `tmp`...) và chuỗi `< 3` ký tự không có số/`@`, thay bằng `[REDACTED]`.
- **Chống Prompt Injection:** Bọc dữ liệu trong thẻ `<problem_statement>`, `<constraints>`, `<submission_code>`; xóa thẻ XML đóng/mở giả mạo bên trong code thành `[TAG_REDACTED]`; xóa trường `deduction` khỏi payload constraint.
- **Prompt Decision Policy (`PROMPT_VERSION = "v1"`):**
  - Chạy **từng semantic constraint trong 1 prompt riêng** (`single_batch = [semantic_constraint]`) để câu chữ của ràng buộc này không làm nhiễu hoặc phạt đúp lên ràng buộc khác.
  - Hướng dẫn rõ ranh giới: đánh giá đúng nghĩa đen từng ràng buộc; không tự suy diễn yêu cầu "tự cài" nếu ràng buộc chỉ nói đến tính chất (như in-place); không coi khung ngăn xếp đệ quy là bộ nhớ phụ; phân biệt yêu cầu cấp phát động/tăng trưởng mảng với lỗi thiếu `delete`/`free` (phạm vi của ràng buộc giải phóng bộ nhớ); coi destructor RAII của class tự động giải phóng bộ nhớ thuộc sở hữu.

### 3.3 Tầng 3: LLM Transports, Ép JSON & Resilience ([`checker/src/llm_client.py`](../../checker/src/llm_client.py))
- **Auto-detect Provider (`resolve_provider`)**: Ưu tiên `LLM_PROVIDER` (`anthropic` | `gemini`), nếu bỏ trống sẽ chọn `anthropic` khi có `ANTHROPIC_API_KEY`/`LLM_API_KEY`, fallback `gemini` khi có `GEMINI_API_KEY`.
- **Anthropic (`AnthropicHttpTransport`, mặc định `claude-haiku-4-5-20251001` qua `https://api.mwapi.dev` hoặc `https://api.anthropic.com`)**:
  - Dùng **Forced Tool Use** (`tools` + `tool_choice: {"type": "tool", "name": "submit_constraint_verdicts"}`) với `input_schema` khóa `additionalProperties: false` ở cả 3 cấp (`root`, `results[]`, `evidence[]`), `temperature: 0.0`, `max_tokens: 2048`. Đọc JSON thẳng từ `block["input"]`.
- **Gemini (`GeminiHttpTransport`, fallback `gemini-3.1-flash-lite-preview`)**:
  - Gửi `generationConfig: {"temperature": 0.0, "responseMimeType": "application/json"}`.
- **Pacing & Retry Thông minh:**
  - Thread-safe slot reservation (`_pacing_lock` + `_next_allowed_at`, mặc định `300ms` cho Anthropic / `3000ms` cho Gemini); nếu thời gian chờ slot vượt quá `total_deadline` → ném `TimeoutError` ngay.
  - Cap socket timeout mỗi lần gọi ở `30.0s` nếu tổng budget còn `> 35.0s` để kịp thử lại nếu socket treo.
  - Retry tối đa `4` lần cho lỗi HTTP `{429, 502, 503, 504, 529}` và lỗi mạng (`URLError`, `HTTPException`, `ConnectionError`), đọc `Retry-After` / Gemini `retryDelay` hoặc exponential backoff tối đa `20s`.
- **Ước tính chi phí (`estimate_cost_usd`):** Tra bảng `_ESTIMATED_RATES_PER_1M` (ví dụ `claude-haiku-4-5`: `$1.00` in / `$5.00` out per 1M tokens; `gemini-3.1-flash-lite`: `$0.10` / `$0.40`).

### 3.4 Tầng 4: Strict Schema & Evidence Guardrails ([`checker/src/guardrails.py`](../../checker/src/guardrails.py))
1. Parse **strict raw JSON** (`json.loads(raw_text.strip())`) — từ chối cả markdown code fence (` ```json `).
2. Root chỉ được chứa đúng key `{"results"}`. Bất kỳ khóa nào trong `_FORBIDDEN_MARK_KEYS` (`deduction`, `deductions`, `penalty`, `score`, `points`, `marks`, `mark`) ở root hay item đều bị đánh dấu `SCHEMA_INVALID`.
3. Kiểm tra item chỉ chứa `{"constraint", "verdict", "evidence", "reason"}`, khớp **1-1** không trùng/thiếu ID.
4. `verdict == "violation"` bắt buộc `evidence` không rỗng (`>= 1` dòng).
5. `_validate_evidence_list()` kiểm tra `1 <= line <= len(original_lines)`, **từ chối dòng chỉ có comment hoặc trống** (`not san_line`), cho phép cắt nhầm tiền tố `"<line>:"`, đối chiếu khớp với `orig_line` hoặc `san_line`, rồi **ánh xạ lại sang nguyên văn dòng gốc (`orig_line`)** (kể cả khi prompt đã che `[REDACTED]`).
6. Sai bất kỳ điều kiện nào → hạ cấp về `verdict: "unsure"` với 1 trong 7 mã `FAQ-09`: `MODEL_UNSURE`, `SCHEMA_INVALID`, `EVIDENCE_MISMATCH`, `TIMEOUT`, `COST_CAP_EXCEEDED`, `MODEL_OFF`, `PROVIDER_ERROR`. Nếu là `SCHEMA_INVALID` và còn `>= 1.0s`, `semantic_checker.py` nối `_SCHEMA_RETRY_SUFFIX` và thử lại **tối đa 1 lần**.

---

## 4. Bộ Dữ liệu Đánh giá (`leetkob-eval/` & `leetkob-eval-team/`)

- **Official Dev Set (`leetkob-eval/`):** **Tuyệt đối bất biến** (CI kiểm tra SHA-256 `eval.mjs` `c836edd8713521bb...` và `labels.jsonl` `262cda7b0ef5612e...`). Gồm **6 bài toán** (`sort-merge`, `binary-search`, `reverse-recursive`, `dynamic-array`, `reverse-words`, `gcd-euclid`), **47 solutions**, **102 cặp** (`65 pass` / `37 violation`), phủ 5 tag: `obvious`, `disguised`, `trap`, `injection`, `style`.
- **Team-Authored Set (`leetkob-eval-team/`):** Gồm **2 bài toán** (`stack-brackets`, `kth-element`), **12 Accepted solutions** (`s01`–`s06` mỗi bài), **24 cặp**. *(Lưu ý: `leetkob-eval-team/README.md` chưa cập nhật từ bản 8 bài cũ, còn số lượng file thực tế và root `README.md` là 12 bài / 24 cặp.)*
- **Ngưỡng đạt của `eval.mjs`:**
  - `wrongful deductions` = **0**
  - `recall` ≥ **90%** (với bằng chứng khớp số dòng + nguyên văn dòng code)
  - `unsure rate` ≤ **20%**
- **Anti-Overfit Test ([`checker/tests/test_pa3_anti_overfit.py`](../../checker/tests/test_pa3_anti_overfit.py)):** Quét toàn bộ `checker/src/**/*.py` để đảm bảo mã nguồn checker không bao giờ nhắc tên bài toán dev-set hoặc tên file `s01.cpp..s09.cpp`.
