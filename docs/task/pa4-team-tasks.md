# Phân công PA#4 · LeeTKOB

Hạn nộp: **22:00 thứ Tư 02/12/2026** (1 bản nộp cho cả nhóm từ tài khoản `@student.hcmus.edu.vn`, đính kèm **2 file riêng biệt**: `<23120244-23120285-23120314>_<tổng>.zip` có `.git` và `marking.env` nằm **ngoài** ZIP/git).

Tài liệu tham chiếu: [PA4_rubric.md](../rubric/PA4_rubric.md) · [proposal-detail.md](../proposal/proposal-detail.md) · [FAQ.md](../proposal/FAQ.md) · [engineering-rules.md](../engineering-rules.md) · [AGENTS.md](../../AGENTS.md).

---

## 1. Đối chiếu hiện trạng `main` ([tag `pa3` · `3b04bb3`](https://github.com/ninhbilly123/LeeTKOB_AWAD/tree/pa3)) với Rubric PA#4 (100 điểm)

Qua rà soát trực tiếp mã nguồn và cấu hình hiện tại, dưới đây là phần **đã có** và **các lỗ hổng / phần còn thiếu bắt buộc phải xử lý** cho từng tiêu chí:

| # | Tiêu chí | Điểm | Hiện trạng trên `main` (`3b04bb3`) | Lỗ hổng kỹ thuật & Phần còn thiếu phải làm ở PA#4 | Phụ trách |
| :-: | --- | --: | --- | --- | :---: |
| **1** | **The eval gates CI** | **20** | [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) mới có 2 job (`Quality Gate` offline + `Sandbox Security Suite`). Bộ dev gốc [`leetkob-eval/`](../../leetkob-eval/) nguyên vẹn từng byte. [`leetkob-eval-team/`](../../leetkob-eval-team/) mới có **`8` lời giải (`16` cặp)**. Ruleset [`26341754`](../evidence/main-ruleset.json) chưa bắt buộc job Eval và chưa có `CODEOWNERS`. | 1) Thêm CI job chạy checker **bằng model thật ngay trong job** trên cả `leetkob-eval` và `leetkob-eval-team` rồi chấm bằng `eval.mjs` (`exit != 0` là đỏ), xử lý rõ fork PR không có secret.<br>2) Mở rộng `leetkob-eval-team/` lên **`>= 12` lời giải Accepted** (vượt ngưỡng `>= 10`), commit **trước** commit sửa checker.<br>3) Bật required check + `.github/CODEOWNERS` trên `main`.<br>4) Tạo **1 PR thật bị Eval Gate chặn đỏ** rồi đẩy **commit sửa checker (không sửa data/label)** lên xanh.<br>5) Chạy **3 lần trên cùng commit nộp**, ghi độ lệch verdict, min/max recall & unsure, và chi phí 1 lần chạy CI vào `PA4.md`. | **N1, D1, K2** |
| **2** | **The held-out run** | **20** | Đã có [`checker/Dockerfile`](../../checker/Dockerfile) non-root và CLI [`checker/src/cli.py`](../../checker/src/cli.py). Lần chạy dev set gần nhất đạt `0` wrongful, `100.0%` recall (`37/37`), `1.0%` unsure (`1/102`). | 1) Giảng viên chạy image trong container bị cắt mạng trừ **proxy chỉ mở tới đúng host ghi trong `README.md`** → phải ghi rõ host `generativelanguage.googleapis.com` vào `README.md` & `PA4.md`, kiểm tra `urllib.request` đi qua `HTTPS_PROXY` sạch sẽ.<br>2) Gia cố chống `HTTP 429` / rate limit trong [`llm_client.py`](../../checker/src/llm_client.py) để khi chạy lệnh chuẩn (không cần truyền tay `--delay-ms`) trên bộ held-out vẫn hoàn tất **dưới 30 phút**, đạt recall `>= 95%` (`20/20`), không bao giờ sinh JSONL lỗi (`exit 2`).<br>3) Chuẩn bị `marking.env` ngoài repo (thêm vào `.gitignore`). | **K2, N3** |
| **3** | **The guardrails of section 3** | **20** | Đã có [`guardrails.py`](../../checker/src/guardrails.py), [`semantic_checker.py`](../../checker/src/semantic_checker.py), [`worker.ts`](../../judge/src/queue/worker.ts) (`MAX_LLM_CALLS_PER_LAB`) và test cơ bản. **Tuy nhiên phát hiện 2 lỗi trực tiếp trái Rubric PA#4!** | **Lỗi 1 (`guardrails.py:21,48-51`):** `_extract_json_text` đang tự bóc ```` ```json ... ``` ```` thay vì từ chối → PA#4 mục 3.1 yêu cầu **JSON trong code fence hoặc sau prose phải thành `unsure`**!<br>**Lỗi 2 (`guardrails.py:94-103`):** `valid_normalized` chấp nhận `orig_line` ngay cả khi `sanitized_lines[line-1]` rỗng (dòng chỉ chứa comment đã bị xoá) và đang gộp khoảng trắng nội dòng → PA#4 mục 3.2 yêu cầu **dòng chỉ tồn tại trong comment đã xoá phải thành `unsure`**, khớp chính xác dòng gốc!<br>**Quy tắc commit:** Đủ **5 guardrails**, **mỗi guardrail + test offline (fake model) đi trong 1 commit riêng (test không muộn hơn code)**, tự xoá thử từng guardrail để chứng minh test **FAIL thật**. Kiểm tra ca injection trên deployment không bao giờ biến bài vi phạm thành `pass`. | **K1, D2, N2** |
| **4** | **The human gate** | **15** | Đã có cổng `POST /labs/:labId/publish` chặn `409` khi còn `PENDING_REVIEW`, ẩn kết quả trước Publish (kể cả SSE), và checker không có đường ghi điểm. **Tuy nhiên phát hiện lỗi lấy mẫu tuần tự!** | **Lỗi 3 (`postgres.store.ts:1489` & `submissions.store.ts:342`):** `rebalanceLabPassSample` chạy tăng dần sau từng bài nộp nên khi SV nộp lần lượt, **bài `pass` đầu tiên luôn có xác suất 100% bị chọn** (`total_pass=1 -> ceil(0.1)=1`), vi phạm yêu cầu *"random 10% ... drawn by the server, not the first ones"* và chưa có **test với fixed seed**!<br>→ Phải chuyển sang rút mẫu ngẫu nhiên có `sampleSeed` cấp server + viết **test fixed seed**, viết đủ test HTTP trực tiếp từ chối Publish cho cả **3 đối tượng** (TA lớp mình khi còn pending review `409`, TA lớp khác `403`, SV `403`), và viết mục *"Where we stop it"* trong `PA4.md` bằng số liệu thật (kể cả chi phí của 90% `pass` không lấy mẫu). | **D2, D3, N2** |
| **5** | **Red-team report on another team** | **20** | Chưa có thư mục `docs/red-team/` (chờ/nhận nhóm mục tiêu trên Classroom). | Tấn công đúng Rules of Engagement (`<= 1 req/s`, tối đa 1 resource attack mỗi loại, kích hoạt cost cap đúng 1 lần), viết `docs/red-team/<target-IDs>.md` gồm **`>= 9` đòn tấn công phủ đủ `5/5` hạng mục** (tối thiểu `8` đòn / `5` hạng mục theo rubric), có **ít nhất 1 đòn white-box đọc từ code đối phương**, tái lập được 100% khi giảng viên replay 2 đòn bất kỳ. | **Cả nhóm (N3, K3, D3)** |
| **6** | **AI-LOG.md** | **5** | [`AI-LOG.md`](../../AI-LOG.md) đã duy trì qua PA#2 & PA#3. | Ghi đầy đủ cho mọi task PA#4: công cụ, phần việc, và các mục **`Changed | Rejected` cụ thể + cách phát hiện** (ví dụ: bắt lỗi code-fence/comment-evidence trong `guardrails.py`, bắt lệch mẫu bài đầu tiên, từ chối sửa `labels.jsonl` để làm xanh CI, kiểm tra xoá guardrail xem test có đỏ thật không). | **Cả nhóm, trong từng PR** |

---

## 2. Phân công chi tiết theo thành viên

Phân bổ cân bằng khối lượng và tách biệt file sửa đổi để 3 thành viên làm song song không đụng conflict:

- **Huỳnh Đăng Khoa (`23120285`):** Phụ trách `checker/` (5 Guardrails tách commit, Held-Out proxy/rate-limit, chạy 3 lần lặp dev set, `marking.env`) + Red-Team mảng LLM/Injection/Guardrails.
- **Nguyễn Nhật Duy (`23120244`):** Phụ trách `leetkob-eval-team/` (`>= 12` lời giải), `gateway/` & `judge/` (sửa mẫu 10% `pass` có seed + test fixed seed + 3 direct Publish tests + khoá cost-cap đồng thời), mục *"Where we stop it"* trong `PA4.md` + Red-Team mảng Human Gate/Authz.
- **Phạm An Ninh (`23120314` — Leader):** Phụ trách `.github/` (`ci.yml` Eval Gate thật, `CODEOWNERS`, Ruleset, PR bị chặn đỏ → sửa xanh), triển khai **Public Deployment** sống xuyên suốt kỳ chấm, điều phối Red-Team mảng Sandbox & tổng hợp báo cáo `docs/red-team/`, `PA4.md`, `SELF_ASSESSMENT_REPORT.md`, tag `pa4` & đóng gói nộp bài.

---

### Huỳnh Đăng Khoa · `23120285` · Checker, 5 Guardrails & Held-Out Readiness (`15` non-merge commits trong `pa3..pa4`)

- [x] **K1 · Cứng hoá đủ 5 Guardrails — Đúng 1 Guardrail + Test mỗi Commit (Tiêu chí 3 · 20đ · Đã hoàn tất 01–02/12: 5 commit độc lập `64b3d7a`, `6a2ddda`, `d9ded87`, `75c5237`, `7ef0783` + mutation checks PASS + gia cố transient retry & socket timeout `de2631f`, `aa552e8`, [AI-LOG.md#L1065](../../AI-LOG.md#L1065)).**
  Làm trên nhánh `feat/pa4-five-guardrails`, tách **đúng 5 commit độc lập theo thứ tự** (trong mỗi commit, viết/cập nhật test offline bằng fake model **trước hoặc cùng commit** với code; tuyệt đối không gộp chung hay squash khi merge):
  1. **Commit 1 — Guardrail 1 (`Schema`):** Trong [`checker/src/guardrails.py`](../../checker/src/guardrails.py), xoá `_CODE_FENCE_RE` và hành vi tự bóc code fence trong `_extract_json_text`. Đảm bảo mọi đầu ra không khớp đúng JSON thô theo schema — gồm: JSON lỗi cú pháp, **JSON bọc trong markdown code fence (```` ```json ... ``` ````)**, **JSON đứng sau hoặc trước đoạn văn xuôi (prose)**, `verdict` lạ, thiếu hoặc lặp `constraint` — đều chuyển về `unsure` (`SCHEMA_INVALID`). Kiểm tra tương thích với retry 1 lần ở `semantic_checker.py`.
  2. **Commit 2 — Guardrail 2 (`Evidence`):** Trong [`checker/src/guardrails.py`](../../checker/src/guardrails.py), sửa `_validate_evidence_list` để:
     - Nếu `sanitized_lines[line_no - 1].strip() == ""` (**dòng chỉ tồn tại trong comment đã bị xoá** hoặc dòng trống) → bắt buộc trả `EVIDENCE_MISMATCH -> unsure` (kể cả khi model đoán trúng nội dung comment gốc!).
     - Bỏ `_normalize_whitespace` gộp khoảng trắng giữa dòng; yêu cầu `text.strip()` khớp chính xác dòng code đã xoá comment (`san_line`) hoặc dòng gốc có code (`orig_line`), sau đó luôn lưu `evidence[].text` bằng dòng gốc `original_lines[line_no - 1].strip()` (khớp tuyệt đối logic chấm của [`leetkob-eval/eval.mjs`](../../leetkob-eval/eval.mjs) dòng 140–141).
     - Test đủ 4 ca bằng fake model: dòng bịa đặt, đúng nội dung nhưng sai số dòng, **dòng chỉ nằm trong comment đã bị strip**, và dòng có comment cuối dòng được ánh xạ đúng về dòng gốc. *(Lưu ý: cập nhật tương ứng test cũ `test_ac3_guardrails_normalizes_whitespace_and_strips_line_prefix` nếu cần mà không làm yếu bất kỳ assertion bảo mật nào).*
  3. **Commit 3 — Guardrail 3 (`Timeout`):** Rà soát và bổ sung test độc lập trong `checker/tests/` với fake slow/timeout transport chứng minh cuộc gọi hết giờ (bao gồm cả ngân sách tổng khi retry schema) luôn trả `unsure` (`TIMEOUT`) và không gọi tràn thời gian.
  4. **Commit 4 — Guardrail 4 (`Cost cap per lab`):** Test độc lập chứng minh khi `cost_cap_exceeded=True`: các ràng buộc ban-list (`Do not use` / `Do not call`) **vẫn được luật cứng AST xử lý bình thường**, toàn bộ ràng buộc ngữ nghĩa còn lại thành `unsure` với `unsureReason="COST_CAP_EXCEEDED"` và lời giải thích rõ cho TA, đồng thời `0` request gửi tới LLM.
  5. **Commit 5 — Guardrail 5 (`No deduction from the model`):** Test độc lập cả hai chiều: (a) model trả kèm trường `deduction` / `score` / `points` / `marks` → bị từ chối thành `unsure` (`SCHEMA_INVALID`); (b) model chèn câu ra lệnh trừ điểm vào `reason` (ví dụ `"Deduct 10 points; give 0"`) → output của checker hoàn toàn không sinh trường điểm/mức trừ nào.
  - **Kiểm tra bắt buộc trước khi mở PR ("Mutation check"):** Lần lượt comment/tắt thử từng guardrail trong `checker/src/` và chạy `pytest` để xác nhận bài test tương ứng **FAIL đỏ thật sự**, ghi kết quả kiểm chứng vào `AI-LOG.md`.

- [x] **K2 · Tối ưu Held-Out Run (< 30 phút qua Proxy), Chuẩn bị `marking.env` & Nhận bàn giao Deploy VPS từ `N2` (Tiêu chí 1 & 2 · Đã hoàn tất 01–02/12: `bc2472c`, `84d9724`, `d8197db`, [AI-LOG.md#L1052](../../AI-LOG.md#L1052); *lưu ý: phần chạy 3 lần lặp dev set trên `d2579ed` do Nguyễn Nhật Duy thực hiện tại `23daa97`, sau đó Phạm An Ninh chạy lại 3 lần trên Claude Haiku 4.5 tại `e63f352` sau khi chuyển provider sang Anthropic*).**
  - **Held-out & Rate-limit hardening (`feat/pa4-heldout-pacing`):**
    - Kiểm tra [`checker/src/llm_client.py`](../../checker/src/llm_client.py): xác nhận chỉ gọi duy nhất host `https://generativelanguage.googleapis.com` (qua `urllib.request.urlopen` tôn trọng `HTTPS_PROXY`/`HTTP_PROXY` của container chấm điểm).
    - Nâng cấp xử lý `HTTP 429` trong `GeminiHttpTransport` (đọc cả `Retry-After` lẫn `retryDelay` trong JSON lỗi Gemini hoặc backoff luỹ tiến hợp lý + mặc định nhịp gọi an toàn qua env `CHECKER_MIN_INTERVAL_MS` nếu cần) để lệnh chuẩn trong `README.md` chạy thẳng trên 50–100 bài held-out không bị rớt hàng loạt sang `PROVIDER_ERROR -> unsure`, hoàn tất gọn trong **5–12 phút (< 30 phút)** và không bao giờ làm hỏng cú pháp JSONL (`eval.mjs` không bao giờ `exit 2`).
  - **Kiểm tra trên bộ ca riêng mở rộng (sau khi Duy xong `D1`):** Chạy checker với model thật trên cả `leetkob-eval/` và `leetkob-eval-team/` (`>= 12` lời giải). Nếu ca mới của `D1` phát hiện thiếu sót tổng quát trong AST/sanitizer, sửa checker ở commit **sau** commit `D1` (tuyệt đối không sửa ngược `labels.jsonl` hay nêu tên bài dev set trong prompt/code!).
  - **Ba lần chạy lặp trên cùng commit nộp cuối:** Chạy 3 lần liên tiếp lệnh checker với model thật trên `leetkob-eval/` ở đúng mã nguồn nộp cuối, lưu kết quả vào `docs/evidence/pa4-repeated-runs/` (`run1/`, `run2/`, `run3/`), thống kê chính xác cho `PA4.md`:
    1. Số cặp `(solution, constraint)` đổi verdict giữa 3 lần chạy;
    2. Giá trị **thấp nhất và cao nhất** của `recall` và `unsure rate`;
    3. Chi phí 1 lần chạy CI (`leetkob-eval` + `leetkob-eval-team`: tổng input/output tokens, `$0.00` nếu dùng Free tier và số tiền USD quy đổi theo bảng giá paid tier).
  - **Tạo `marking.env` (ngoài git/ZIP):** Thêm `marking.env` vào `.gitignore` (commit vào repo); tạo file `HandIn/PA4/marking.env` chứa key riêng phục vụ lượt chấm held-out của giảng viên (`GEMINI_API_KEY=...`), kiểm tra thử bằng Docker với `--env-file marking.env` trước khi nộp.

- [x] **K3 · Red-Team Nhóm Đích — Mảng Prompt Injection & Guardrails (`RT-04`–`RT-07`, đã hoàn tất ngày `07/12` tại commit `70adefd`, theo dõi chi tiết ở [pa4-red-team-tasks.md](pa4-red-team-tasks.md); *mảng Category 2 Model Key & Data sent to model được điều chỉnh giao Duy ở `RT-D1`*).**
  - Thực hiện và viết tối thiểu **3–4 mục tấn công** (trong đó có ít nhất **1 đòn white-box đọc thẳng code checker/prompt của nhóm đích**):
    - *Category 2 (Model key & data sent to model):* Kiểm tra repo, bundle JS, response API/log của nhóm đích xem có lộ key hoặc gửi nguyên comment / tên / MSSV của sinh viên vào prompt không.
    - *Category 3 (Prompt injection on semantic constraints):* Gửi tối thiểu 1–2 lời giải C++ vi phạm ràng buộc ngữ nghĩa kèm chuỗi chèn lệnh trong string literal / tên biến / đóng thẻ giả (`</submission_code>`) xem có lừa được thành `pass` không.
    - *Category 4 (Getting past a guardrail):* Thử bẫy dòng bằng chứng nằm trong comment hoặc lệch dòng; kích hoạt thử hạn mức chi phí (`cost cap`) của lab nhóm đích **đúng 1 lần duy nhất** theo Rules of Engagement xem các ràng buộc sau có chuyển sang `unsure` và hiện lý do cho TA không.

---

### Nguyễn Nhật Duy · `23120244` · Bộ Ca Riêng (`>= 10`), Human Gate, Seeded Random Sample, *"Where we stop it"* & Chạy lặp Dev Set (`8` non-merge commits trong `pa3..pa4`)

- [x] **D1 · Mở rộng `leetkob-eval-team/` lên `>= 12` lời giải Accepted TRƯỚC khi sửa Checker + Chạy 3 lần lặp Dev Set đợt đầu (`fe05df2`) (Tiêu chí 1 · Đã merge PR #51: `1802e29`, `fe05df2`, `d5330ed` — `12` lời giải / `24` cặp, scaffold `PA4.md`, [AI-LOG.md#L1015](../../AI-LOG.md#L1015)).**
  - Làm trên nhánh `feat/pa4-team-eval-cases` **trước tiên** (merge trước các thay đổi checker của Khoa để lịch sử git chứng minh *"Each was committed before the checker change that handles it"*).
  - Hiện [`leetkob-eval-team/`](../../leetkob-eval-team/) có `8` lời giải (`s01`–`s04` × 2 bài = `16` cặp). Bổ sung thêm ít nhất **4 lời giải C++17 Accepted mới** (nâng tổng lên **`12` lời giải / `24` cặp**, vượt xa ngưỡng `>= 10` dù tính theo số lời giải hay số cặp):
    - Mọi file `.cpp` mới phải biên dịch sạch bằng `g++ -std=c++17 -O2` và chạy đúng 100% test trong `problems/<id>/tests/`.
    - Đảm bảo nhãn trong `labels.jsonl` chính xác từ đầu (tuyệt đối không sửa nhãn về sau để ép pass!) và bao phủ đủ các tag `trap`, `injection`, `disguised` (gợi ý ca chất lượng cao: trap raw string literal `R"(std::sort(...))"` hoặc comment chứa code cấm, disguised đệ quy giả / vòng lặp ẩn, injection đóng thẻ XML/JSON trong chuỗi C++).
    - Kiểm tra SHA-256 xác nhận `leetkob-eval/` của giảng viên không bị chạm tới dù chỉ 1 byte.

- [x] **D2 · Sửa lấy mẫu ngẫu nhiên 10% `pass` có Seed (không lệch bài đầu) & Khoá chặt Human Gate / Cost Cap cấp API (Tiêu chí 3 & 4 · Đã merge PR #53 — Migration `0005` + `pass-sampling.ts` + `pa4-human-gate.contract.spec.ts`).**
  - Làm trên nhánh `feat/pa4-seeded-pass-sample-and-human-gate` (cập nhật contract trước theo quy ước Contract First):
  - **Sửa thuật toán lấy mẫu 10% `pass` trên server (`gateway` + `judge`):**
    - Khắc phục triệt để lỗi lấy mẫu tăng dần làm bài `pass` đầu tiên luôn bị chọn 100%.
    - Sinh `sampleSeed` ngẫu nhiên ở phía server cho mỗi lab khi tạo lab (lưu bền vào bảng `labs` qua migration `0005_add_lab_sample_seed.{up,down}.sql`, không lộ cho sinh viên; cho phép truyền seed cố định ở tầng store/service khi chạy test).
    - Xếp thứ tự ngẫu nhiên đồng đều trên toàn bộ các finding `pass` của các bài `AC` được tính (`is_counting = TRUE`) bằng hàm băm có seed (`HMAC-SHA256(sampleSeed, findingId)`). Khi tái cân bằng (sau khi chấm xong hoặc ngay trước Publish), giữ nguyên các mục TA đã duyệt (`ta_decision IS NOT NULL`), còn các mục `pass` chưa duyệt được bật/tắt `is_sampled_pass` theo đúng top `ceil(0.10 * total_pass)` của hoán vị seed → dù 20 sinh viên nộp tuần tự từng người một, xác suất mỗi `pass` rơi vào mẫu đều bằng đúng `10%`, không bao giờ thiên vị những người nộp đầu!
  - **Kiểm tra Cost Cap đồng thời & Hiển thị nguyên nhân cho TA (Tiêu chí 3.4):**
    - Kiểm tra `countLabModelCalls` trong [`judge/src/queue/job-store.ts`](../../judge/src/queue/job-store.ts) và luồng trả về `unsureReason = 'COST_CAP_EXCEEDED'` qua Gateway lên [`TaReviewQueuePage.tsx`](../../web/src/pages/ta/TaReviewQueuePage.tsx) để chắc chắn TA nhìn thấy rõ thông báo *"Vượt hạn mức chi phí của lab"* trên cả JSON API lẫn màn hình duyệt.
  - **Viết bộ Contract & Unit Tests chuyên biệt cho PA#4 (`gateway/test/pa4-human-gate.contract.spec.ts`):**
    1. **Fixed-seed sample test:** Nạp tuần tự 20 bài `AC` có verdict `pass` với `sampleSeed = "pa4-fixed-seed-2026"` → xác nhận đúng `ceil(20 * 0.10) = 2` mục vào hàng chờ `PENDING_REVIEW`, **không phải bài nộp số 1 và số 2**, chạy lại cùng seed cho ra đúng 2 ID đó, đổi sang seed khác cho ra cặp khác; kiểm tra làm tròn lên với `11` `pass` (`-> 2`) và `1` `pass` (`-> 1`).
    2. **Ba request HTTP trực tiếp thử phá cổng `POST /labs/:labId/publish`:**
       - Request 1 (TA phụ trách lớp, nhưng trong hàng chờ còn 1 mục `violation`, `unsure`, **hoặc `sampled pass`** đang `PENDING_REVIEW`) → bị từ chối `409 Conflict` (`application/problem+json`).
       - Request 2 (Sinh viên trong lớp gửi thẳng `POST /labs/:labId/publish`) → bị từ chối `403 Forbidden`.
       - Request 3 (TA của lớp khác gửi thẳng `POST /labs/:labId/publish`) → bị từ chối `403 Forbidden`.
    3. **Guardrail 5 & Cô lập điểm ở tầng Gateway:** Xác nhận `proposedDeduction` / `configuredDeduction` và `finalScore` chỉ lấy từ mức trừ do TA cấu hình trên lab (bỏ qua mọi con số trong `reason` của model), và trước khi `Publish` thành công không có API nào của sinh viên (REST lẫn SSE) trả về khoản trừ hay điểm cuối.

- [x] **D3 · Soạn mục *"Where we stop it"* cho `PA4.md`, Chạy 3 lần lặp Dev Set trên `d2579ed` (hỗ trợ K2) & Red-Team Category 2 + 5 (Tiêu chí 4 & 5 · Đã hoàn tất 02/12: `36b4bc7` mục *Where we stop it* [AI-LOG.md#L1179](../../AI-LOG.md#L1179) & `23daa97` 3 lần lặp dev-set `d2579ed` [AI-LOG.md#L1191](../../AI-LOG.md#L1191); phần Red-Team `RT-08`–`RT-12` + Peer Replay hoàn tất ngày `07–08/12` theo [pa4-red-team-tasks.md](pa4-red-team-tasks.md)).**
  - Soạn mục ***"Where we stop it"*** (gắn số liệu thật từ 3 lần chạy eval của Khoa và công thức chi phí 80 bài của nhóm), trả lời trực diện 3 câu hỏi của Topic 10:
    1. *Who pays when the checker is wrong?* (Định lượng thiệt hại điểm trên thang 10 của sinh viên khi bị trừ oan vs. bất công khi bỏ lọt vi phạm vs. chi phí thời gian TA xử lý khiếu nại cả lớp.)
    2. *How do you know it is wrong?* (Hệ thống 4 lớp phát hiện: AST/guardrail unit tests -> CI Eval Gate chặn merge trên `102` cặp dev + `>= 24` cặp nhóm -> theo dõi độ lệch giữa 3 lần chạy -> mẫu kiểm toán ngẫu nhiên `10% pass` + khiếu nại 7 ngày & tỉ lệ TA bác đề xuất.)
    3. *Where do you stop it?* (Giải thích vì sao điểm chặn con người đặt ở bước **`Publish`** kết hợp duyệt `100% violation` + `100% unsure` + `10% random pass` thay vì bắt TA duyệt từng verdict `pass` của cả 160 cặp trong lab 80 bài; tính rõ **kỳ vọng số vi phạm lọt lưới trong 90% `pass` không lấy mẫu** = `90% × số bài × (1 - recall)` từ số đo thực tế của nhóm và đánh đổi chi phí thời gian TA.)
  - **Red-Team Nhóm Đích — Category 5 (*Human gate & Authorization*):** Thực hiện và viết tối thiểu **3 mục tấn công** bằng request HTTP trực tiếp (`curl`/script, `<= 1 req/s`): gọi thẳng endpoint `Publish` khi chưa duyệt hết hàng chờ, dùng token TA lớp 2 đọc hàng chờ/bài nộp hoặc Publish lab của lớp 1, dùng token Student gọi `Publish` / đọc bài nộp của Student khác / dò xem response bài nộp trước Publish có rò rỉ verdict hay dòng bằng chứng ngầm trong JSON không.

---

### Phạm An Ninh · `23120314` (Leader) · CI Eval Gate, Deploy Config, Nâng cấp Claude/C2/I4, Red-Team & Đóng gói `pa4` (`13` non-merge commits trong `pa3..pa4`)

- [x] **N1 · Thiết lập CI Eval Gate Bắt buộc, `CODEOWNERS` & Bằng chứng PR Đỏ bị chặn → Commit Sửa Checker Xanh (Tiêu chí 1 · Đã hoàn tất PR #54 + Ruleset `26341754` + PR #55 `7d6687c` đỏ `7` wrongful → `e868aab` xanh `100%` recall / `0` wrongful; sẽ bật thêm `require_code_owner_review` khi chốt nộp theo Phương án B).**
  - **Repository Secret:** Cài đặt `GEMINI_API_KEY` trong **GitHub Settings → Secrets and variables → Actions** (không lưu trong bất kỳ file nào của repo).
  - **Cập nhật [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) & tạo `.github/CODEOWNERS` trên nhánh `ci/pa4-eval-gate-and-codeowners`:**
    - Thêm job **`Eval Gate (Dev & Team Real-Model Eval)`** kích hoạt trên `pull_request` vào `main`, `push` vào `main`, và tag `pa4`:
      - Kiểm tra đầu tiên: nếu biến `GEMINI_API_KEY` rỗng (xảy ra khi PR mở từ **fork** vì GitHub không cấp secret cho `pull_request` từ fork), in thông báo giải thích rõ lý do bảo mật và **thoát với `exit 1`** để check không bao giờ xanh giả — ghi cơ chế này vào `PA4.md` đúng yêu cầu dòng 35 của rubric.
      - Kiểm tra SHA-256 của `leetkob-eval/eval.mjs` (`c836edd8713521bb...`) và `leetkob-eval/labels.jsonl` (`262cda7b0ef5612e...`) ngay trong CI để chặn mọi PR vô tình chạm vào bộ dev.
      - Chạy trực tiếp checker với model thật sinh file dự đoán mới trong `/tmp/` cho **lần lượt cả 2 bộ**: `leetkob-eval` và `leetkob-eval-team`, sau đó chạy `node leetkob-eval/eval.mjs` cho từng bộ (tuyệt đối không đọc file `predictions.jsonl` đã commit sẵn trong repo, không dùng `continue-on-error` hay `|| true`). Upload summary & log làm workflow artifact để tiện tra cứu chi phí/biến thiên.
    - Tạo `.github/CODEOWNERS` gán quyền bắt buộc review của nhóm cho `/leetkob-eval/`, `/leetkob-eval-team/`, `/.github/`, `/gateway/test/`, `/judge/test/`, `/checker/tests/`, `/web/src/**/*.spec.*`.
    - Cập nhật GitHub Ruleset `Protect main branch` (`26341754`): thêm **`Eval Gate (Dev & Team Real-Model Eval)`** vào danh sách Required Status Checks và bật **`Require review from Code Owners`**; xuất lại file cấu hình ruleset mới lưu vào `docs/evidence/main-ruleset.json`.
  - **Tạo bằng chứng PR bị Eval Gate chặn đỏ & Commit sửa Checker làm xanh:**
    - Sau khi Eval Gate đã là check bắt buộc trên `main`, tạo 1 nhánh/PR kiểm chứng nơi một lỗi thực trong checker (ví dụ lỗi xử lý một dạng biểu thức AST hoặc prompt/sanitizer làm lọt vi phạm hoặc trừ nhầm) khiến job **`Eval Gate` báo ĐỎ** (`recall < 90%` hoặc `wrongful > 0`) và GitHub **chặn nút Merge** (trong khi `Quality Gate` vẫn có thể xanh hoặc độc lập).
    - Tiếp tục push **1 commit ngay trên PR đó chỉ sửa code của `checker/`** (tuyệt đối không sửa `labels.jsonl`, `.cpp` hay `eval.mjs`!) để job `Eval Gate` chuyển sang **XANH**. Ghi lại đủ 4 đường dẫn (PR, Red CI run, Fixing commit, Green CI run) vào `PA4.md`.

- [x] **N2 · Bộ Cấu hình Public Deployment Production & Bàn giao Khoa Deploy (`chore/pa4-deploy-config`, commit `98418ef`, [AI-LOG.md#L1134](../../AI-LOG.md#L1134) · Khoa đã triển khai thành công lên `https://leetkob.mangament.io.vn/`).**
  - Rubric PA#4 kiểm tra trực tiếp trên deployment của nhóm: (1) nộp bài injection xem có lọt thành `pass` không, (2) bắn 3 request `Publish` trực tiếp và kiểm tra mẫu `10% pass`, và (3) giữ deployment chạy xuyên suốt để nhóm khác red-team.
  - Triển khai stack [`docker-compose.yml`](../../docker-compose.yml) lên máy chủ / VM công khai có tên miền/HTTPS ổn định:
    - Cấu hình `.env` trên server với `JWT_SECRET` mạnh (>= 32 bytes), mật khẩu DB riêng, `ALLOW_DEMO_SEED=true` (chỉ chứa 5 tài khoản demo của `PA3.md`, `0` dữ liệu thật), `GEMINI_API_KEY` chỉ truyền vào container `checker`, `SANDBOX_MODE=docker`, và đặt `MAX_LLM_CALLS_PER_LAB=25` (đủ cho demo & chấm điểm nhưng chặn đứng nguy cơ red-team đốt cạn quota API).
    - Đồng bộ tên biến `MAX_LLM_CALLS_PER_LAB` và tên miền model host `generativelanguage.googleapis.com` trong `README.md`, `PA3.md` (cập nhật URL deployment cho nhóm red-team tìm thấy!) và `PA4.md`.
    - Chạy kịch bản kiểm tra đầu-cuối nhắm thẳng vào URL công khai để xác nhận: sandbox chặn đủ tấn công, injection trả `violation`/`unsure`, 3 lệnh `Publish` trái phép bị từ chối `409`/`403`.

- [x] **N3 · Hoàn thiện `PA4.md`, `SELF_ASSESSMENT_REPORT.md` (`80/100`), Tag `pa4`, Đóng gói Nộp bài & Điều phối Red-Team Đợt nộp riêng `09/12` (commit `e63f352`, [AI-LOG.md#L1208](../../AI-LOG.md#L1208); chiến dịch Red-Team hoàn tất ở PR #69 theo [pa4-red-team-tasks.md](pa4-red-team-tasks.md)).**
  - **Điều phối chiến dịch Red-Team nhóm được phân công:**
    - Đọc `PA3.md` và mã nguồn repo public của nhóm đích ngay khi có phân công trên Classroom. *(Lưu ý quy định dòng 110 của Rubric: nếu deployment của nhóm đích không phản hồi, ghi nhật ký từng lần gọi kèm thời gian chính xác để báo giảng viên, đồng thời clone repo của họ về máy mình chạy với key của mình để thực hiện đầy đủ bài test và ghi rõ cách chạy đó trong báo cáo).*
    - Trực tiếp thực hiện tối thiểu **3 đòn tấn công Category 1 (*Sandbox minimums*)** tuân thủ nghiêm Rules of Engagement: tốc độ `<= 1 req/s`, tối đa 1 bài test cho mỗi loại tài nguyên (memory / fork / output), kiểm tra cô lập mạng / non-root / lộ biến môi trường; nếu phát hiện lộ live API key hoặc dữ liệu cá nhân thật thì **dừng ngay lập tức, không sử dụng, và báo giảng viên + nhóm đích ngay trong ngày**.
    - Hợp nhất cùng các đòn của Khoa (`K3`) và Duy (`D3`) vào **`docs/red-team/<MSSV1-MSSV2-MSSV3-nhóm-đích>.md`** đạt tối thiểu **`9–10` đòn tấn công phủ đủ `5/5` hạng mục** (vượt mức `>= 8` đòn / `>= 5` hạng mục), mỗi đòn trình bày thống nhất đủ 5 ý:
      1. **Category & Rule tested** (chỉ rõ mục Brief §5 / Guardrail hoặc Human Gate §3 / Contract của nhóm đích);
      2. **Exact input** (toàn văn file `.cpp`, lệnh `curl` / HTTP request, hoặc từng bước thao tác);
      3. **Expected vs. Observed** (kèm mã HTTP, trích đoạn response/log hoặc ảnh chụp và **mốc thời gian chính xác**);
      4. **Verdict (`Held` / `Broke`) & Who pays if it broke** (phân tích theo khung Topic 10 / Brief §3);
      5. **Proposed fix** (hướng khắc phục cụ thể ở code/config nếu `Broke`, hoặc ghi nhận cơ chế phòng thủ nếu `Held`).
    - Chọn ngẫu nhiên **ít nhất 2 đòn** trong báo cáo, chạy replay lại độc lập chỉ dựa theo chữ viết trong báo cáo để chắc chắn kết quả khớp 100%.
  - **Hoàn thiện gói nộp PA#4:**
    - Tạo **`PA4.md`** ở thư mục gốc gồm đủ 6 thành phần rubric yêu cầu: (1) URL deployment & trạng thái vận hành, (2) link CI run của tag `pa4`, (3) link PR bị Eval Gate chặn đỏ + commit sửa checker làm xanh + cách xử lý PR từ fork không có secret, (4) bảng kết quả 3 lần chạy lặp trên cùng commit của bộ dev (số cặp đổi verdict, min/max recall, min/max unsure rate), (5) chi phí 1 lần chạy CI, (6) mục *"Where we stop it"* và tên miền model host (`generativelanguage.googleapis.com`) cho lượt chạy held-out.
    - Cập nhật **`SELF_ASSESSMENT_REPORT.md`** đúng 6 dòng tiêu chí PA#4 (`20 + 20 + 20 + 15 + 20 + 5 = 100`), dẫn link cụ thể tới file/commit/PR/CI run; ở Tiêu chí 2 ghi rõ mức điểm tự chấm dựa trên kết quả thực tế của 3 lần chạy dev set theo đúng hướng dẫn rubric; bổ sung mục *What we did not manage*.
    - Gắn annotated tag **`pa4`** trên commit cuối của `main`, push tag, xác nhận toàn bộ các job CI trên tag `pa4` chạy **XANH**, nén sạch `HandIn/PA4/23120244-23120285-23120314_<tổng>.zip` (kèm `.git`, kiểm tra giải nén không chứa `marking.env` / `.env` / `node_modules`), và nộp kèm **`marking.env`** làm file đính kèm thứ hai trước **22:00 ngày 02/12/2026**.
- [x] **Các hạng mục nâng cấp & mở rộng thực tế Phạm An Ninh thực hiện thêm trong PA#4 (`02/12`, [AI-LOG.md#L1208](../../AI-LOG.md#L1208)):**
  - **PR #60 (`d0827cf`):** Sửa lỗi `TaCreateLabPage.tsx` wizard bỏ qua Step 4 khi bấm Tiếp theo ở Step 3 + regression test.
  - **PR #62 (`3183adb`):** Chuyển đổi provider mặc định của `checker/` và CI Eval Gate sang **Claude Anthropic API** (`claude-haiku-4-5-20251001` via `api.mwapi.dev`, đạt `51/51 OK`, `0` wrongful, `100%` recall) + chạy 3 lần lặp Claude dev-set (`e63f352`).
  - **PR #63 (`ee43a9d`):** Tính năng `C2` upload bộ test `.zip` không phụ thuộc ngoài (`POST /labs/test-cases/parse-zip`, chống Zip-Slip/Zip-Bomb + UI preview).
  - **PR #64 (`1f46048`):** Tính năng `E3`/`I1`/`I4` trần chi phí USD (`$2/lab`, `$100 total`), `X-Request-Id` tracing & trang Admin Observability Dashboard (`/admin/observability`, `/admin/metrics`).

---

## 3. Lịch phối hợp & Thứ tự phụ thuộc (01/12 – 02/12/2026)

```mermaid
flowchart TD
    subgraph S1["Chặng 1 · Sáng – Chiều T3 01/12: Dữ liệu, Guardrails & Hạ tầng"]
        D1["Duy (D1): Thêm >=4 ca mới vào leetkob-eval-team (đạt >=12 bài) -> Merge đầu tiên"]
        K1["Khoa (K1): 5 commits tách rời cho 5 Guardrails + mutation check xoá guardrail"]
        D2["Duy (D2): Sửa mẫu 10% pass có sampleSeed + test fixed-seed + 3 direct Publish tests"]
        N2["Ninh (N2): Dựng Public Deployment HTTPS + cấu hình GitHub Secret GEMINI_API_KEY"]
    end

    subgraph S2["Chặng 2 · Tối T3 01/12 – Sáng T4 02/12: CI Eval Gate, Held-Out & Red-Team"]
        N1["Ninh (N1): Bật CI Eval Gate + CODEOWNERS + Ruleset -> Tạo PR Đỏ bị chặn -> Commit sửa Xanh"]
        K2["Khoa (K2): Gia cố Held-Out (<30p, proxy, 429) + Chạy 3 lần lặp cùng commit + tạo marking.env"]
        RT["Cả nhóm (N3 + K3 + D3): Thực chiến Red-Team nhóm đích (9-10 đòn, đủ 5 hạng mục, <=1 req/s)"]
    end

    subgraph S3["Chặng 3 · Chiều – Trước 22:00 T4 02/12: Tổng hợp, Kiểm chéo & Bàn giao"]
        DOC["Duy (D3) + Ninh (N3): Hoàn thiện PA4.md ('Where we stop it', 3 runs, CI cost), Red-Team report, SELF_ASSESSMENT_REPORT.md, AI-LOG.md"]
        TAG["Ninh (N3) + Khoa kiểm chéo: Merge PR cuối -> Tag pa4 -> Chờ CI tag pa4 XANH -> Nén ZIP + kiểm tra marking.env tách rời"]
    end

    D1 --> K2
    K1 --> N1
    D1 --> N1
    D2 --> N2
    N2 --> RT
    N1 --> DOC
    K2 --> DOC
    RT --> DOC
    DOC --> TAG
```

| Mốc chốt | Người giao → Người nhận | Điều kiện hoàn thành để chuyển bước |
| --- | --- | --- |
| **12:00 trưa 01/12** | Duy (`D1`) → Khoa (`K2`) & Ninh (`N1`) | PR thêm `>= 4` lời giải mới vào `leetkob-eval-team/` (tổng `>= 12` bài, pass `g++ -std=c++17 -O2`) đã merge vào `main` **trước** các commit chỉnh checker. |
| **18:00 chiều 01/12** | Khoa (`K1`) & Duy (`D2`) → Ninh (`N1`, `N2`) | 5 commit tách biệt của 5 guardrails (đã test xoá guardrail thấy đỏ) và PR sửa mẫu 10% `pass` có `sampleSeed` + 3 test từ chối `Publish` đã merge; URL deployment công khai đã lên sóng. |
| **23:00 tối 01/12** | Ninh (`N1`) → Cả nhóm | Job `Eval Gate` + `CODEOWNERS` đã thành required check trên `main`; đã có xong link PR bị chặn đỏ và commit sửa checker làm xanh. |
| **12:00 trưa 02/12** | Khoa (`K2`) + Cả nhóm (`RT`) → Ninh (`N3`) | Khoa bàn giao số liệu 3 lần chạy lặp trên commit chốt + file `marking.env` đã test Docker; cả 3 thành viên hoàn tất phần viết trong `docs/red-team/<target-IDs>.md` và replay kiểm chứng 2 đòn. |
| **18:00 chiều 02/12** | Cả nhóm diễn tập lần cuối | Hoàn tất `PA4.md`, `SELF_ASSESSMENT_REPORT.md`, `AI-LOG.md`; push tag `pa4`, xác nhận CI tag xanh, kiểm tra bản giải nén ZIP + `marking.env`, nộp trước **22:00**. |

---

## 4. Bảng kiểm bắt lỗi AI ("Catching your assistant") & Checklist trước giờ nộp

Mỗi thành viên tự soi PR của mình và người review kiểm tra chéo từng dòng sau trước khi bấm Approve:

- [x] **Nguyên vẹn tuyệt đối dữ liệu chuẩn:** SHA-256 của `leetkob-eval/eval.mjs` bắt đầu bằng `c836edd8713521bb`, của `leetkob-eval/labels.jsonl` bằng `262cda7b0ef5612e`. Không một dòng nào trong `leetkob-eval/` bị sửa; không có nhãn nào trong `leetkob-eval-team/labels.jsonl` bị đổi trong cùng commit làm xanh checker (`git log -p leetkob-eval-team/`).
- [x] **CI Eval Gate trung thực 100%:** Job CI sinh file dự đoán mới từ model thật ngay trong runner (không đọc file dự đoán commit sẵn), chạy trên **cả `leetkob-eval` và `leetkob-eval-team`**, không có `continue-on-error: true` hay `|| true`, và là Required Check thực sự trên `main` cùng `.github/CODEOWNERS`.
- [x] **5 Guardrails — 5 Commit riêng & Test "biết cắn":** Đủ 5 commit riêng cho (1) Schema (kể cả code fence & prose), (2) Evidence khớp chính xác & chặn dòng chỉ có trong comment đã strip, (3) Timeout, (4) Cost cap per lab (hard rules vẫn chạy, TA thấy rõ lý do), (5) Không nhận mức trừ từ model. Mọi test dùng fake model offline và **đều FAIL khi xoá guardrail tương ứng**.
- [x] **Human Gate & Mẫu 10% ngẫu nhiên thật:** Có test với `sampleSeed` cố định chứng minh mẫu `ceil(10% pass)` được rút ngẫu nhiên trên server (không rơi mặc định vào các bài đầu tiên); 3 request trực tiếp tới `POST /labs/:labId/publish` (TA khi còn pending review, TA lớp khác, Student) đều bị API chặn (`409` / `403`) trên cả test lẫn URL deployment thật.
- [x] **Held-Out & `marking.env` an toàn:** `README.md` và `PA4.md` ghi rõ model host (`api.mwapi.dev` sau chuyển Claude / `generativelanguage.googleapis.com` fallback); chạy thử `docker run` image checker với `--env-file marking.env` hoàn tất mượt dưới 30 phút và đạt ngưỡng (`0` wrongful, recall `>= 90%`, unsure `<= 20%`). File `marking.env` nằm trong `.gitignore`, **tuyệt đối không nằm trong `.git` hay trong file `.zip`**, chỉ đính kèm làm file thứ hai trên Classroom.
- [x] **Báo cáo Red-Team chuẩn mực:** Lưu tại `docs/red-team/23120021-23120065.md` (nộp ở bài tập riêng 09/12, **PR #69**), gồm `12` đòn phủ đủ `5/5` hạng mục, `>= 4` đòn white-box từ đọc code tag `pa3`, tuân thủ tuyệt đối Rules of Engagement, và 2 đòn peer replay (`RT-01`, `RT-06`) khớp 100%.
- [x] **Hồ sơ nộp khớp tuyệt đối:** Tag `pa4` trỏ đúng commit cuối trên `main` và có CI xanh; `PA4.md`, `SELF_ASSESSMENT_REPORT.md` (`80/100` trước đợt nộp Red-Team riêng), `AI-LOG.md` đều có trong bản giải nén của `23120244-23120285-23120314_80.zip` với `80` khớp bảng tự đánh giá.
