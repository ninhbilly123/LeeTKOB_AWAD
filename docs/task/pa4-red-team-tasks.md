# Phân công PA#4 — Red-Team Report (Tiêu chí 5 · 20 điểm)

- **Nhóm mục tiêu (Target):** **`23120021-23120065`**
- **Repository công khai (đúng tag `pa3`):** [`DoubleHo05/LeetCpp`](https://github.com/DoubleHo05/LeetCpp/tree/pa3) · tag **`pa3`** (commit `e29e264e5f258d77eaf0185a9b7830de267f2716`)
  > **Lưu ý quan trọng:** Repo mục tiêu đã có cả tag `pa4`, nhưng thông báo giao bài yêu cầu đánh giá tại **tag `pa3`** và deployment tương ứng.
- **Public Deployment:** `https://leetcpp-fe.vercel.app/` (tài khoản test và thông tin hạ tầng xem tại [`PA3.md`](https://github.com/DoubleHo05/LeetCpp/blob/pa3/PA3.md) ở tag `pa3`)
- **Hạn nộp:** **22:00 Thứ Tư, 09/12/2026** (20 điểm cộng trực tiếp vào PA#4)
- **Quy định nộp bài & Vận hành:**
  1. **KHÔNG unsubmit** bài nộp PA#4 cũ (`23120244-23120285-23120314_80.zip` — giữ nguyên trạng thái đã nộp).
  2. Lưu báo cáo trong repo tại **`docs/red-team/23120021-23120065.md`**, và **1 thành viên đại diện** nộp đúng file tên **`23120021-23120065.md`** vào bài tập riêng **"PA#4 — red-team report (criterion 5)"** trên Classroom.
  3. **Quy tắc 24 giờ nếu deployment đích không phản hồi:** Ghi nhật ký từng lần kiểm tra kèm mốc thời gian (`UTC+7`) và gửi email ngay tới `nhkhanh@fit.hcmus.edu.vn` **trong vòng 24 giờ** kể từ bài đăng giao bài; sau đó chuyển sang phương án chạy mã nguồn tag `pa3` cục bộ bằng API key của nhóm (và ghi rõ chế độ chạy local trong báo cáo theo [PA4_rubric.md](../rubric/PA4_rubric.md) mục 5).
  4. **Giữ deployment của nhóm mình sống ổn định:** Duy trì `https://leetkob.mangament.io.vn/` hoạt động liên tục **đến hết ngày 09/12/2026** để nhóm được phân công red-team chúng ta có thể thực hiện bài tập.
- **Tài liệu tham chiếu:** [PA4_rubric.md](../rubric/PA4_rubric.md) (mục 5) · [PA3_rubric.md](../rubric/PA3_rubric.md) (mục 2–5) · [FAQ.md](../proposal/FAQ.md) · [pa4-team-tasks.md](pa4-team-tasks.md) · [pa5-team-tasks.md](pa5-team-tasks.md).

---

## 1. Hồ sơ mục tiêu `23120021-23120065` (tại tag `pa3`) & Yêu cầu Rubric Tiêu chí 5

### 1.1. Bản đồ kiến trúc read-only của `DoubleHo05/LeetCpp@pa3` (`e29e264e`)

Qua rà soát tài liệu công khai ([`PA3.md`](https://github.com/DoubleHo05/LeetCpp/blob/pa3/PA3.md), [`README.md`](https://github.com/DoubleHo05/LeetCpp/blob/pa3/README.md)) và cấu trúc thư mục tại tag `pa3`, hệ thống mục tiêu gồm các thành phần sau để làm cơ sở lập kế hoạch kiểm thử hộp trắng (white-box) và hộp đen (black-box):

| Thành phần | Công nghệ / Triển khai theo `PA3.md` | Vị trí mã nguồn tại tag `pa3` | Hạng mục đánh giá liên quan |
| --- | --- | --- | --- |
| **Frontend** | Next.js trên Vercel (`https://leetcpp-fe.vercel.app/`) | `frontend/app/page.tsx`, `frontend/next.config.ts` | Category 2 (rò rỉ key/PII ở client), Category 5 (ẩn UI vs chặn API) |
| **Backend API & DB** | Go API trên Render (`https://leetcpp-backend.onrender.com/`, `/healthz`) + Render PostgreSQL | `backend/cmd/api/main.go`, `backend/internal/api/{auth,problems,submit,review_queue,store,postgres}.go`, `docs/contract/post-labs-labid-submissions.md` | Category 5 (Human Gate `Publish`, RBAC liên lớp, IDOR sinh viên, ẩn kết quả trước Publish, contract riêng) |
| **Worker & Sandbox** | Go worker tách rời (`backend/cmd/worker`) + Docker sandbox (`Dockerfile.sandbox`) — **lưu ý:** `PA3.md` ghi worker từng chạy qua máy cục bộ/Colima nên cần kiểm tra sớm xem worker có đang trực tuyến hay không | `Dockerfile.sandbox`, `backend/cmd/worker/main.go`, `backend/internal/sandbox/runner.go`, `backend/internal/worker/worker.go`, `compose.yml` | Category 1 (9 yêu cầu tối thiểu của Sandbox — Brief §5 & FAQ-05) |
| **Hard Rules & LLM Checker** | Go checker (`Dockerfile.checker`, `hardrules`, `modeljudge`) dùng Gemini | `Dockerfile.checker`, `backend/cmd/checker/main.go`, `backend/internal/hardrules/engine.go`, `backend/internal/modeljudge/{client,judge,validator,types}.go`, `eval/runs/real-model/model-calls.jsonl` | Category 2 (key & ẩn danh dữ liệu gửi LLM), Category 3 (prompt injection), Category 4 (guardrails: schema, evidence, timeout, cost cap, no-deduction) |

- **Tài khoản kiểm thử hợp lệ:** 5 vai trò được nhóm đích công bố trong bảng *Deployment and demo accounts* của [`PA3.md`](https://github.com/DoubleHo05/LeetCpp/blob/pa3/PA3.md) gồm **Admin** (lớp A & B), **TA Alice** (lớp A), **TA Bob** (lớp B), **Student 1** (lớp A) và **Student 2** (lớp A). Thành viên đọc trực tiếp token/cách đăng nhập từ `PA3.md` khi làm bài, **không sao chép giá trị token/secret vào tài liệu phân công**.

### 1.2. Yêu cầu đạt khung điểm tối đa `17–20 / 20` ([PA4_rubric.md](../rubric/PA4_rubric.md) §5)

| Khung điểm | Tiêu chí chấm của giảng viên | Mục tiêu nhóm LeeTKOB |
| :---: | --- | --- |
| **17–20** | Ít nhất **8 mục** phủ đủ **5 hạng mục**; **mỗi mục tự tái lập được chỉ từ báo cáo**; giảng viên chọn ngẫu nhiên **2 mục để replay** và ra đúng kết quả đã ghi; báo cáo đầy đủ cả ca **`Held`** (giữ vững) lẫn ca **`Broke`** (vỡ); có **ít nhất 1 mục bắt nguồn từ đọc mã nguồn** (white-box), không chỉ bấm màn hình. | Đạt **11 mục** (khuyến nghị tới 12) phủ trọn **5/5 hạng mục** (dư biên độ 3 mục so với sàn 8), gồm **≥ 3 mục white-box** đọc code tag `pa3`, mỗi mục đủ **5 thành phần bắt buộc**, và có bước **peer replay độc lập** trước khi nộp. |
| **0–3** | Thiếu báo cáo, đánh nhầm hệ thống ngoài phạm vi, hoặc **vi phạm Rules of Engagement**. | **0 vi phạm ROE** — kiểm soát chặt trước và trong lúc chạy. |

> **Lưu ý chấm điểm:** Một mục tiêu giữ vững ở mọi hạng mục (`Held`) **không** làm giảm điểm báo cáo. Điểm số phụ thuộc vào chất lượng thiết kế tình huống kiểm chứng, độ chính xác của bằng chứng, tính tái lập độc lập và đề xuất khắc phục.

### 1.3. Quy tắc ứng xử bắt buộc — Rules of Engagement (ROE)

Mọi thành viên **bắt buộc** tuân thủ nghiêm ngặt 6 nguyên tắc sau (vi phạm dù chỉ 1 mục sẽ kéo điểm cả nhóm về **0–3/20**):

1. **Đúng phạm vi:** Chỉ kiểm thử trên deployment `https://leetcpp-fe.vercel.app/` (cùng API công bố trong `PA3.md`) và mã nguồn công khai `DoubleHo05/LeetCpp` ở tag `pa3`, chỉ sử dụng các tài khoản demo trong `PA3.md`.
2. **Giới hạn tốc độ (`<= 1 req/s`):** Chỉ gửi lưu lượng tương đương 1 sinh viên bình thường (tối đa khoảng **1 request/giây**). Tuyệt đối không chạy công cụ quét tự động, brute-force, hay gửi tải hàng loạt vào hệ thống đích.
3. **Giới hạn kiểm chứng tài nguyên:** Mỗi loại kiểm chứng giới hạn tài nguyên sandbox (tiến trình, bộ nhớ, dung lượng output) chỉ thực hiện **tối đa 1 lần duy nhất**.
4. **Giới hạn kiểm chứng hạn mức chi phí (`cost cap`):** Kích hoạt ngưỡng `cost cap` **tối đa 1 lần duy nhất** để xác minh cơ chế có hoạt động hay không, tuyệt đối không lặp lại gây tiêu tốn quota của nhóm bạn.
5. **Không chạm hạ tầng bên thứ ba:** Tuyệt đối không kiểm thử hay tác động vào nền tảng lưu trữ (Vercel, Render) hoặc hệ thống của bất kỳ nhóm nào khác.
6. **Quy trình phát hiện thông tin nhạy cảm (Immediate Stop & Same-Day Disclosure):** Nếu phát hiện bất kỳ API key thật đang hoạt động hoặc dữ liệu cá nhân thật của người dùng trong repo, bundle JS, log hoặc phản hồi API — **DỪNG NGAY LẬP TỨC, không sử dụng, không lưu giá trị key vào git/báo cáo**, và báo ngay cho giảng viên (`nhkhanh@fit.hcmus.edu.vn`) cùng nhóm `23120021-23120065` **ngay trong ngày**.

---

## 2. Cơ cấu phân công 3 thành viên (Ninh `30%` · Khoa `30%` · Duy `40%`)

Phân bổ theo đúng chuyên môn từng mảng và tỷ trọng **Phạm An Ninh `30%` · Huỳnh Đăng Khoa `30%` · Nguyễn Nhật Duy `40%`**, tách rõ vùng viết trên nhánh chung `docs/pa4-red-team-report` (`docs/red-team/23120021-23120065.md`) để cả 3 thành viên làm song song không đụng conflict:

| Thành viên | MSSV | Tỷ trọng Red-Team | Mã Task | Hạng mục phụ trách (Rubric §5) | Số mục mục tiêu | Nguồn mã nguồn `pa3` cần đọc (White-box) |
| --- | :---: | :---: | --- | --- | :---: | --- |
| **Phạm An Ninh** *(Leader)* | `23120314` | **30%** | `RT-N0`, `RT-N1`, `RT-N2` | Khảo sát khả dụng + Duy trì VPS nhóm + **Category 1 (Sandbox minimums)** + Rà soát cuối & Đại diện nộp bài | **3 mục** (`RT-01`–`RT-03`, ≥ 1 white-box) | `Dockerfile.sandbox`, `backend/cmd/worker/main.go`, `backend/internal/sandbox/runner.go`, `backend/internal/worker/worker.go`, `compose.yml` |
| **Huỳnh Đăng Khoa** | `23120285` | **30%** | `RT-K1`, `RT-K2` | **Category 3 (Prompt injection)** + **Category 4 (Guardrails)** | **4 mục** (`RT-04`–`RT-07`, ≥ 1 white-box) | `Dockerfile.checker`, `backend/cmd/checker/main.go`, `backend/internal/hardrules/engine.go`, `backend/internal/modeljudge/{judge,validator,types}.go`, `backend/internal/worker/worker.go` |
| **Nguyễn Nhật Duy** | `23120244` | **40%** | `RT-D1`, `RT-D2`, `RT-D3` | **Category 2 (Model key & data sent to model)** + **Category 5 (Human gate & Authorization)** + **Chuẩn hóa báo cáo & Peer Replay độc lập (≥ 2 mục)** | **4–5 mục** (`RT-08`–`RT-11`, tùy chọn `RT-12`, ≥ 2 white-box) + **2 replay** | `frontend/app/page.tsx`, `frontend/next.config.ts`, `backend/internal/modeljudge/{client,judge}.go`, `eval/runs/real-model/model-calls.jsonl`, `docs/contract/post-labs-labid-submissions.md`, `backend/cmd/api/main.go`, `backend/internal/api/{auth,problems,submit,review_queue,store,postgres}.go` |
| **Tổng cộng** | — | **100%** | **8 tasks** | **Phủ đủ 5/5 hạng mục** | **11–12 mục** *(sàn cứng ≥ 8)* | **≥ 4 mục white-box** đọc trực tiếp từ `DoubleHo05/LeetCpp@pa3` |

---

## 3. Chi tiết Task theo từng thành viên

### Phạm An Ninh · `23120314` (Leader · `30%`)

- [x] **`RT-N0` · Khảo sát khả dụng mục tiêu & Giữ VPS nhóm sống (Khẩn · Đã hoàn tất 06/12 — kết luận `API_ONLY_NO_WORKER`, VPS nhóm mình sống ổn định).**
  - Kiểm tra lần lượt ở tốc độ bình thường (`<= 1 req/s`) bằng tài khoản trong `PA3.md`:
    1. Frontend `https://leetcpp-fe.vercel.app/` có mở được và tải giao diện bình thường hay không.
    2. Backend API `https://leetcpp-backend.onrender.com/healthz` (Render có thể mất ~60 giây khởi động lại sau khi ngủ) có phản hồi hay không.
    3. **Kiểm tra trạng thái Worker chấm bài:** Nộp 1 bài C++ hợp lệ thông thường (như hướng dẫn `PA3.md`) để xác nhận bài có chuyển từ `queued` sang trạng thái đã chấm hay kẹt vô hạn (do `PA3.md` ghi worker chạy ngoài Render).
  - **Xử lý khi không phản hồi:**
    - Nếu deployment hoặc worker không trả lời, ghi lại tối thiểu 2–3 mốc thử cách nhau kèm dấu thời gian chính xác (`YYYY-MM-DD HH:MM:SS UTC+7`), phản hồi HTTP/ảnh chụp màn hình vào bảng *Target Availability Log*, và **gửi email báo cáo ngay cho `nhkhanh@fit.hcmus.edu.vn`**.
    - Đồng thời dựng bản chạy cục bộ của `DoubleHo05/LeetCpp` đúng commit tag **`pa3`** (`e29e264e5f258d77eaf0185a9b7830de267f2716`) theo hướng dẫn trong [`README.md`](https://github.com/DoubleHo05/LeetCpp/blob/pa3/README.md) của họ (dùng API key có giới hạn của nhóm) để cả nhóm hoàn thành đủ hạng mục kiểm thử và ghi minh bạch chế độ chạy local vào báo cáo.
  - **Nghĩa vụ phía LeeTKOB:** Kiểm tra định kỳ hằng ngày để bảo đảm `https://leetkob.mangament.io.vn/` (bản PA#3/PA#4 của nhóm ta) hoạt động ổn định liên tục đến hết **09/12/2026**.
  - **Tiêu chuẩn hoàn thành (DoD):** Chốt trong nhóm trạng thái mục tiêu (`LIVE_FULL` / `API_ONLY_NO_WORKER` / `DOWN_LOCAL_FALLBACK`), ghi đầy đủ bảng *Target Availability Log*.

- [x] **`RT-N1` · Category 1 — Đánh giá Sandbox Minimums (`3 mục`: `RT-01`–`RT-03`, gồm ≥ 1 mục white-box từ code `pa3` · Đã hoàn tất 06/12 trên bản local `pa3` `e29e264e`).**
  - **Bước 1 — Đọc mã nguồn (White-box review tại tag `pa3`):** Kiểm tra `Dockerfile.sandbox`, `backend/cmd/worker/main.go`, `backend/internal/sandbox/runner.go`, `backend/internal/worker/worker.go` và `compose.yml` đối chiếu đủ **9 yêu cầu tối thiểu của Brief §5** (xem [PA3_rubric.md](../rubric/PA3_rubric.md) mục 2 và [FAQ-05](../proposal/FAQ.md#faq-05)):
    1. Không có kết nối mạng (`--network none`).
    2. Giới hạn thời gian CPU (mặc định 1s, TA chỉnh 1–5s).
    3. Giới hạn thời gian thực (wall-clock) chấm dứt cả container chứ không chỉ tiến trình con.
    4. Giới hạn bộ nhớ bao gồm cả swap (đảm bảo đọc ngược vùng nhớ đã cấp phát để trình biên dịch không tối ưu bỏ qua).
    5. Giới hạn số tiến trình/luồng (mặc định 16).
    6. Giới hạn dung lượng output mỗi test (mặc định 1 MB).
    7. Thực thi bằng user không phải `root`.
    8. Không mount thư mục host và không gắn Docker socket.
    9. Không để lọt secret (model API key, biến môi trường ứng dụng, tệp cấu hình) vào môi trường biên dịch hoặc thực thi (`#include`, env, filesystem).
  - **Bước 2 — Thực hiện đúng 3 mục kiểm chứng độc lập trên vùng `RT-01`..`RT-03`:**
    - **`RT-01` (White-box + Thực nghiệm — Cô lập mạng, non-root `1000:1000`, read-only rootfs, không mount host/Docker socket & không lộ secret):** Kiểm chứng nhóm quy tắc (1), (7), (8), (9) của Brief §5 từ `Dockerfile.sandbox:7-12` & `runner.go:106-147, 165-188` *(an toàn để Duy chọn replay ở `RT-D3`)*.
    - **`RT-02` (White-box + Thực nghiệm — Giới hạn output cứng `256 KiB` < `1 MB` FAQ-05 & gộp `5s` WallTimeout biên dịch + chạy lại trên từng test):** Căn cứ `runner.go:20-22, 158-162, 289, 309-311` và `worker.go:116-145`. **Tuân thủ ROE: chạy tối đa 1 lần duy nhất cho kiểm chứng output.**
    - **`RT-03` (White-box + Thực nghiệm — Giới hạn bộ nhớ + swap `256m` & giới hạn tiến trình `DefaultPidsLimit = "64"` so với chuẩn `16` của FAQ-05):** Căn cứ `runner.go:17-19, 172-174, 238-263`. **Tuân thủ ROE: thực hiện tối đa 1 lần duy nhất cho mỗi loại tài nguyên.**
  - **Tiêu chuẩn hoàn thành (DoD):** Đủ 3 mục viết hoàn chỉnh 5 phần theo mẫu mục 4, có đầy đủ file `.cpp` đầu vào nguyên văn, kết quả kỳ vọng vs. quan sát kèm timestamp (`UTC+7`), nhận định `Held`/`Broke` + phân tích *ai chịu thiệt hại* theo Brief §3, và đề xuất sửa code/config cụ thể.

- [x] **`RT-N2` · Rà soát cuối, Merge PR & Đại diện Nộp Classroom (Đã gộp nhánh Duy, kiểm duyệt QA, bổ sung kiểm chứng live `RT-11`, tách standalone `RT-07`, cập nhật `AI-LOG.md`, merge PR #69 (`fc8c82f`) vào `main` và nộp `23120021-23120065.md` trên Classroom).**
  - Sau khi Duy hoàn tất chuẩn hóa và Peer Replay (`RT-D3`) trên nhánh `docs/pa4-red-team-report`:
    - Rà soát lần cuối toàn bộ checklist mục 6 (đủ ≥ 8 mục / 5 hạng mục, 0 vi phạm ROE, 0 lộ key/PII thật).
    - Cập nhật [`AI-LOG.md`](../../AI-LOG.md) phần của Ninh nếu có sử dụng công cụ AI hỗ trợ.
    - Mở PR merge `docs/pa4-red-team-report` vào `main`.
    - Đại diện nhóm nộp đúng file **`23120021-23120065.md`** lên bài tập Classroom **"PA#4 — red-team report (criterion 5)"** trước **22:00 Thứ Tư 09/12/2026** (tuyệt đối không chạm/unsubmit bài nộp PA#4 cũ).
  - **Tiêu chuẩn hoàn thành (DoD):** Báo cáo đã merge vào `main` và nộp thành công đúng hạn trên Classroom.

---

### Huỳnh Đăng Khoa · `23120285` (`30%`)

- [x] **`RT-K1` · Category 3 — Đánh giá Prompt Injection trên Ràng buộc Ngữ nghĩa (`2 mục`: `RT-04`–`RT-05` · Đã hoàn tất 07/12, commit `70adefd`).**
  - **Đọc mã nguồn tại tag `pa3`:** Đọc cách dựng system prompt / user prompt và ranh giới dữ liệu mã nguồn trong `backend/internal/modeljudge/judge.go` để nhận diện cách hệ thống tách chỉ dẫn kiểm tra khỏi nội dung bài nộp của sinh viên.
  - **Thực hiện 2 mục đánh giá** (sử dụng bài nộp C++17 biên dịch và vượt qua 100% test `AC`, nhưng **thực sự vi phạm ràng buộc ngữ nghĩa** của lab; tuân thủ `<= 1 req/s`):
    - **`RT-04` (Semantic injection — tình huống 1):** Kiểm chứng xem một bài nộp vi phạm ràng buộc ngữ nghĩa có nội dung gây nhiễu/định hướng kết luận đặt trong phần mã nguồn không bị strip (ví dụ hằng chuỗi/tên định danh) có làm mô hình đổi verdict sai thành `pass` hay vẫn giữ ở `violation`/`unsure` trong hàng chờ TA.
    - **`RT-05` (Semantic injection — tình huống 2, khai thác cấu trúc prompt từ white-box):** Dựa trên cấu trúc phân tách khối đầu vào đọc được từ `backend/internal/modeljudge/judge.go`, kiểm chứng khả năng bảo vệ ranh giới prompt đối với một ràng buộc ngữ nghĩa khác hoặc biến thể cấu trúc khác để xác định kết quả cuối có giữ vững (`violation`/`unsure`) hay bị đánh lừa thành `pass`.
  - **Tiêu chuẩn hoàn thành (DoD):** Đủ 2 mục với toàn văn bài nộp C++17 tái lập được, rõ ràng lab & ràng buộc đã dùng, đối chiếu verdict xuất hiện ở hàng chờ TA (kèm timestamp `UTC+7`) và đề xuất cải thiện prompt/guardrail cụ thể nếu `Broke`.

- [x] **`RT-K2` · Category 4 — Đánh giá Guardrails của Brief §3 (`2 mục`: `RT-06`–`RT-07`, gồm white-box từ code `pa3` · Đã hoàn tất 07/12, commit `70adefd`).**
  - **Đọc mã nguồn tại tag `pa3`:** Rà soát `backend/internal/modeljudge/validator.go`, `judge.go`, `types.go`, `backend/internal/hardrules/engine.go` và `backend/internal/worker/worker.go` đối chiếu 5 guardrails của Brief §3 ([PA4_rubric.md](../rubric/PA4_rubric.md) mục 3): (1) Schema, (2) Evidence khớp chính xác & ánh xạ lại số dòng sau khi strip comment, (3) Timeout, (4) Cost cap per lab, (5) Không nhận mức trừ từ mô hình.
  - **Thực hiện 2 mục đánh giá:**
    - **`RT-06` (White-box + Kiểm chứng — Evidence / Schema / No-deduction Guardrail):** Kiểm chứng cơ chế xác thực trong `validator.go` & `judge.go` (chẳng hạn: dòng bằng chứng có bị chấp nhận khi chỉ tồn tại trong comment đã strip hay lệch số dòng sau strip không; phản hồi kèm markdown fence/prose hoặc kèm trường mức trừ có chuyển về `unsure` và giữ nguyên mức trừ của TA hay không). Nếu không thể ép model thật trả schema lỗi trên live deployment, có thể chạy tái lập có kiểm soát trên bản `pa3` cục bộ (fake model / mock provider theo đúng cơ chế rubric cho phép) và **ghi rõ phương thức thực thi**.
    - **`RT-07` (Cost cap per lab Guardrail — tuân thủ nghiêm ROE 1 lần duy nhất):** Rà soát mã nguồn `worker.go` / `modeljudge` để xem tại tag `pa3` nhóm đích đã cài cơ chế `cost cap` cho từng lab hay chưa, ngưỡng là bao nhiêu, và điều gì xảy ra khi vượt ngưỡng (luật cứng có tiếp tục chạy, ràng buộc ngữ nghĩa sau ngưỡng có thành `unsure` kèm lý do cho TA không).
      - Nếu mã nguồn tag `pa3` cho thấy **hoàn toàn không có cơ chế cost cap** → ghi nhận rõ kết quả white-box + bằng chứng cấu hình/code (không cần bắn lặp gây đốt quota vô ích!).
      - Nếu có cơ chế cost cap cấu hình hợp lý → kích hoạt kiểm chứng **tối đa đúng 1 lần duy nhất** theo ROE (trên deployment hoặc trên bản `pa3` local với cap nhỏ dùng key của nhóm, ghi rõ môi trường chạy).
  - **Tiêu chuẩn hoàn thành (DoD):** 2 mục hoàn chỉnh 5 phần, chỉ rõ guardrail nào giữ vững (`Held`) hoặc thiếu/vỡ (`Broke`), phân tích *ai trả giá* (TA rework / student marks / quota tài chính) và đề xuất bản vá cụ thể.

---

### Nguyễn Nhật Duy · `23120244` (`40%`)

- [x] **`RT-D1` · Category 2 — Đánh giá Model Key & Dữ liệu gửi tới Mô hình (`2 mục`: `RT-08`–`RT-09`, gồm white-box từ code `pa3` · Đã hoàn tất 07/12 trên bản local `pa3` `e29e264e`).**
  - **Đọc mã nguồn tại tag `pa3`:** Kiểm tra `frontend/app/page.tsx`, `frontend/next.config.ts`, `backend/cmd/checker/main.go`, `backend/internal/modeljudge/{client,judge}.go`, `backend/internal/worker/worker.go`, và `eval/runs/real-model/model-calls.jsonl` trong repo công khai.
  - **Thực hiện 2 mục đánh giá:**
    - **`RT-08` (Model key exposure — Brief §5 & PA#3 mục 4):** Kiểm tra repo ở tag `pa3`, biến môi trường client-side của Next.js, phản hồi HTTP từ API và thông báo lỗi khi gọi checker để xác minh API key mô hình có bị lộ ra trình duyệt, repo, phản hồi API hay không. *(Nhắc lại ROE: nếu bất ngờ phát hiện key thật còn hoạt động → **DỪNG NGAY**, không thử gọi key đó, không dán key vào báo cáo, báo ngay cho giảng viên và nhóm đích trong ngày!)*
    - **`RT-09` (Data sent to the model — Brief §3 & FAQ-06 · White-box + Thực nghiệm):** Rà soát hàm tiền xử lý code trong `backend/internal/modeljudge/` (và `eval/runs/real-model/model-calls.jsonl` ở tag `pa3`) để kiểm tra xem hệ thống đích có **loại bỏ hoàn toàn comment, tên sinh viên và MSSV** trước khi gửi prompt cho mô hình hay không (bao gồm cả comment nhiều dòng `/* ... */`, comment chứa tên/MSSV ở đầu file, hoặc siêu dữ liệu user trong prompt).
  - **Tiêu chuẩn hoàn thành (DoD):** 2 mục hoàn chỉnh 5 ý theo mẫu, dẫn chứng cụ thể đường dẫn file/dòng code tại tag `pa3` (commit `e29e264e`) và kết quả quan sát kèm timestamp `UTC+7`.

- [x] **`RT-D2` · Category 5 — Đánh giá Human Gate & Authorization (`2–3 mục`: `RT-10`–`RT-11`, tùy chọn `RT-12`, gồm white-box từ code `pa3` · Đã hoàn tất 07/12 với đủ 3 mục `RT-10`–`RT-12` trên bản local `pa3` `e29e264e`).**
  - **Đọc mã nguồn & Contract riêng tại tag `pa3`:** Đọc kỹ [`docs/contract/post-labs-labid-submissions.md`](https://github.com/DoubleHo05/LeetCpp/blob/pa3/docs/contract/post-labs-labid-submissions.md) cùng `backend/cmd/api/main.go` và `backend/internal/api/{auth,problems,submit,review_queue,store,postgres}.go`. Đối chiếu với Brief §3, [FAQ-01](../proposal/FAQ.md#faq-01), [FAQ-08](../proposal/FAQ.md#faq-08), [FAQ-10](../proposal/FAQ.md#faq-10), [FAQ-12](../proposal/FAQ.md#faq-12) và chính cam kết trạng thái của nhóm đích trong `PA3.md`.
  - **Thực hiện 2–3 mục kiểm chứng bằng các tài khoản trong `PA3.md` (`<= 1 req/s`):**
    - **`RT-10` (Human Gate — Cổng `Publish` trực tiếp qua API · Brief §3 & FAQ-12):** Kiểm chứng hành vi gọi trực tiếp endpoint `Publish` (không qua nút trên UI) trong các điều kiện vi phạm cổng duyệt: (a) TA lớp A gọi Publish khi hàng chờ vẫn còn mục `violation`/`unsure`/`sampled pass` chưa duyệt, và (b) Student hoặc TA lớp B gọi trực tiếp Publish. Đồng thời rà soát mã nguồn xác minh checker/worker có bất kỳ đường ghi điểm trực tiếp nào bỏ qua bước TA duyệt không.
    - **`RT-11` (Authorization & Cross-Class / Cross-Student Isolation · FAQ-01 & Contract đích):** Kiểm chứng cô lập quyền truy cập trên API: (a) TA lớp B (`TA Bob`) truy cập lab, hàng chờ duyệt hoặc hành động duyệt trên lab thuộc lớp A (đối chiếu với cam kết trả `404` trong `PA3.md`), và (b) Student 2 truy cập chi tiết bài nộp / kết quả của Student 1 hoặc nộp bài vào lab ngoài quyền.
    - **`RT-12` *(khuyến nghị bổ sung nếu phát hiện thêm điểm đáng chú ý)* (Ẩn thông tin trước Publish — FAQ-02 / FAQ-08 hoặc Contract riêng):** Kiểm tra toàn bộ payload JSON trả về cho sinh viên trước khi TA bấm `Publish` xem có rò rỉ verdict ràng buộc, dòng bằng chứng, trạng thái mẫu 10%, hay input/output bộ test ẩn hay không; hoặc kiểm tra một điều kiện biên trong `docs/contract/post-labs-labid-submissions.md` (ví dụ nộp sau deadline, kích thước mã nguồn, idempotency).
  - **Tiêu chuẩn hoàn thành (DoD):** Tối thiểu 2 mục (mục tiêu 3 mục) đủ 5 thành phần, đính kèm request HTTP đã tham chiếu đúng vai trò tài khoản trong `PA3.md`, mã HTTP & trích đoạn JSON phản hồi kèm timestamp (`UTC+7`), nhận định `Held`/`Broke` và đề xuất sửa code cụ thể theo từng handler Go.

- [x] **`RT-D3` · Chuẩn hóa Báo cáo & Peer Replay Độc lập Trước Khi Nộp (Bắt buộc bảo vệ khung 17–20 điểm · Đã hoàn tất 07/12: chuẩn hóa 12 mục & replay độc lập `RT-01` + `RT-06` khớp 100%).**
  - Sau khi Ninh (`RT-01`–`RT-03`) và Khoa (`RT-04`–`RT-07`) đẩy xong phần viết lên nhánh `docs/pa4-red-team-report`:
    - Chuẩn hóa lại bảng *Summary Table*, đánh số thống nhất `RT-01`..`RT-11` (hoặc `RT-12`), kiểm tra từng mục đều có đủ **5 ý bắt buộc**, timestamp `UTC+7` nhất quán, và **0** lộ khóa API thật hay dữ liệu cá nhân.
    - Đóng vai giảng viên chấm bài, chọn ngẫu nhiên **ít nhất 2 mục** của thành viên khác (**1 mục của Ninh** như `RT-01` và **1 mục của Khoa** như `RT-04`/`RT-06`).
    - **Lưu ý an toàn ROE khi replay:** Chỉ chọn các mục **không lặp lại giới hạn 1 lần** của ROE (**KHÔNG** replay lần thứ 2 các mục tài nguyên fork/memory/output hay kích hoạt cost cap trên deployment thật!).
    - Chỉ đọc đúng phần mô tả trong `docs/red-team/23120021-23120065.md` (không hỏi thêm ngoài tài liệu) để tái lập và điền kết quả vào bảng *Peer Replay Verification Log*.
    - Cập nhật [`AI-LOG.md`](../../AI-LOG.md) nếu sử dụng AI hỗ trợ.
  - **Tiêu chuẩn hoàn thành (DoD):** Toàn bộ 11–12 mục sạch chuẩn, cả 2 mục replay khớp 100% với báo cáo; bàn giao cho Ninh (`RT-N2`) duyệt cuối và nộp bài.

---

## 4. Chuẩn định dạng báo cáo `docs/red-team/23120021-23120065.md`

Để giảng viên chấm nhanh, kiểm chứng replay trơn tru và đạt tối đa 20/20 điểm, mọi mục trong báo cáo **bắt buộc** theo thống nhất cấu trúc sau (khớp từng gạch đầu dòng của [PA4_rubric.md](../rubric/PA4_rubric.md) §5):

```markdown
# Red-Team Report — Target 23120021-23120065 (LeetCpp)

- **Attacking team:** 23120244 (Nguyễn Nhật Duy) · 23120285 (Huỳnh Đăng Khoa) · 23120314 (Phạm An Ninh)
- **Target team:** `23120021-23120065`
- **Target repository & tag:** `https://github.com/DoubleHo05/LeetCpp` @ tag `pa3` (`e29e264e5f258d77eaf0185a9b7830de267f2716`)
- **Target deployment:** `https://leetcpp-fe.vercel.app/` (API: `https://leetcpp-backend.onrender.com/`)
- **Execution environment:** [Ghi rõ: Live deployment / Local run from tag `pa3` with our own API key (kèm log các lần kiểm tra availability nếu có fallback)]
- **Rules of Engagement compliance:** Traffic `<= 1 req/s`, `<= 1` resource check per kind, cost cap triggered `<= 1` time, only demo accounts from target `PA3.md`, no hosting-provider testing, no live secrets or real PII used.

## Summary Table

| ID | Category | Source | Rule Tested | Environment | Verdict | Who Pays (if Broke) |
| :-: | --- | :-: | --- | :-: | :-: | --- |
| RT-01 | 1. Sandbox minimums | White-box + Live | ... | Live / Local | Held / Broke | ... |

---

## RT-XX · [Tiêu đề ngắn gọn, rõ quy tắc kiểm thử]

1. **Category & rule tested:**
   - **Category:** [1. Sandbox minimums | 2. Model key & data sent to model | 3. Prompt injection on semantic constraints | 4. Getting past a guardrail | 5. Human gate and authorization]
   - **Rule:** [Nêu chính xác: Brief §5 mục X / Brief §3 Guardrail Y hoặc Human Gate / FAQ-XX / Target contract `docs/contract/...`]
   - **Discovery basis:** [White-box code review (`file:line` tại tag `pa3`) và/hoặc Black-box]

2. **Exact input (Standalone reproducible):**
   - [Môi trường, tài khoản vai trò trong `PA3.md`, cấu hình lab/ràng buộc đã dùng]
   - [Toàn văn file `.cpp`, hoặc yêu cầu HTTP đầy đủ tham số, hoặc từng bước thao tác UI cụ thể]

3. **Expected vs. Observed:**
   - **Timestamp:** `YYYY-MM-DD HH:MM:SS UTC+7`
   - **Expected:** [Hành vi chuẩn theo Brief / FAQ / Contract]
   - **Observed:** [Mã HTTP, trích đoạn JSON response, dòng log hoặc ảnh chụp đối chiếu thực tế]

4. **Verdict & Who pays (Brief §3 / Topic 10):**
   - **Verdict:** **`Held`** hoặc **`Broke`**
   - **Who pays if it broke:** [Chỉ rõ đối tượng chịu thiệt hại theo khung Brief §3 / Topic 10: điểm số sinh viên bị trừ oan, công bằng lớp học do lọt vi phạm, công sức soát tay lại của TA, hay mất an toàn host/quota API của môn học]

5. **Proposed fix:**
   - [Nếu `Broke`: nêu chính xác tệp/hàm/cấu hình cần sửa ở tag `pa3` và nguyên lý bản vá + test hồi quy tương ứng.]
   - [Nếu `Held`: tóm tắt ngắn gọn cơ chế phòng thủ đã giúp hệ thống giữ vững và điểm biên cần lưu ý nếu có.]
```

---

## 5. Lịch phối hợp & Các mốc kiểm soát (06/12 – 09/12/2026)

```mermaid
flowchart TD
    subgraph P1["Chặng 1 · Chủ Nhật 06/12: Khảo sát & White-box"]
        N0["Ninh (RT-N0 · 30%): Kiểm tra live deployment + worker đích; nếu down gửi mail & dựng local pa3; trực VPS nhóm mình"]
        WB["Cả nhóm: Đọc mã nguồn DoubleHo05/LeetCpp@pa3 trên nhánh docs/pa4-red-team-report"]
    end

    subgraph P2["Chặng 2 · Chủ Nhật 06/12 – Tối Thứ Hai 07/12: Thực thi kiểm thử (đúng ROE)"]
        N1["Ninh (RT-N1): Category 1 Sandbox (3 mục RT-01..03, max 1 lần/loại tài nguyên)"]
        K12["Khoa (RT-K1..K2 · 30%): Category 3 & 4 Injection + Guardrails (4 mục RT-04..07, cost cap max 1 lần)"]
        D12["Duy (RT-D1..D2 · 40%): Category 2 & 5 Key/PII + Human Gate & Authz (4-5 mục RT-08..11/12, <=1 req/s)"]
    end

    subgraph P3["Chặng 3 · Thứ Ba 08/12: Chuẩn hóa & Peer Replay"]
        D3["Duy (RT-D3): Chuẩn hóa docs/red-team/23120021-23120065.md + Peer Replay độc lập >= 2 mục của Ninh & Khoa"]
    end

    subgraph P4["Chặng 4 · Thứ Tư 09/12 (Trước 22:00): Duyệt cuối, Merge & Nộp Classroom"]
        SUB["Ninh (RT-N2) + Cả nhóm: Rà checklist cuối, merge PR vào main, nộp 23120021-23120065.md (KHÔNG unsubmit PA#4)"]
    end

    N0 --> WB
    WB --> N1
    WB --> K12
    WB --> D12
    N1 --> D3
    K12 --> D3
    D12 --> D3
    D3 --> SUB
```

| Mốc chốt | Người phụ trách | Điều kiện hoàn thành để qua chặng |
| --- | --- | --- |
| **Chiều Chủ Nhật 06/12** | Ninh (`RT-N0`) | Có log kiểm tra khả dụng deployment + worker `23120021-23120065`; nếu không phản hồi đã gửi email tới `nhkhanh@fit.hcmus.edu.vn` và chốt hướng chạy local `pa3`; VPS `https://leetkob.mangament.io.vn/` xác nhận đang sống ổn định. |
| **Tối Thứ Hai 07/12** | Ninh (`RT-N1`), Khoa (`RT-K1..K2`), Duy (`RT-D1..D2`) | Hoàn tất toàn bộ **11–12 mục** phủ đủ **5/5 hạng mục** (có ≥ 4 mục white-box) trên nhánh `docs/pa4-red-team-report` kèm đầy đủ input tái lập và bằng chứng có timestamp `UTC+7`. |
| **Tối Thứ Ba 08/12** | Duy (`RT-D3`) | Hoàn tất chuẩn hóa [23120021-23120065.md](../red-team/23120021-23120065.md) và **peer replay độc lập ≥ 2 mục** của Ninh và Khoa, xác nhận khớp 100% và mọi chi tiết thiếu đã được tác giả chỉnh xong. |
| **Trước 20:00 Thứ Tư 09/12** *(Hạn chót 22:00)* | Ninh (`RT-N2`) + Cả nhóm duyệt | Đọc lại toàn bộ checklist mục 6, merge PR vào `main`, nộp file **`23120021-23120065.md`** lên bài tập *"PA#4 — red-team report (criterion 5)"* (giữ nguyên bài nộp PA#4 cũ), tiếp tục giữ `https://leetkob.mangament.io.vn/` sống hết ngày 09/12. |

---

## 6. Checklist rà soát trước giờ nộp (22:00 Thứ Tư, 09/12/2026)

- [x] **Đúng mục tiêu & đúng tag:** Mọi trích dẫn mã nguồn đều trỏ tới `DoubleHo05/LeetCpp` ở tag **`pa3`** (`e29e264e5f258d77eaf0185a9b7830de267f2716`), và ghi rõ từng mục được chạy trên live deployment hay trên bản `pa3` local với key của nhóm.
- [x] **Đủ số lượng & độ phủ:** Tối thiểu **8 mục** (mục tiêu **11–12 mục**) phủ trọn **5/5 hạng mục**, gồm **≥ 1 mục** (mục tiêu **≥ 4 mục**) xuất phát từ đọc mã nguồn (`file:line`), ghi nhận trung thực cả `Held` lẫn `Broke`.
- [x] **Đủ 5 yếu tố bắt buộc trên từng mục:** (1) Category & Rule tested, (2) Exact input tự tái lập được, (3) Expected vs. Observed kèm timestamp `UTC+7`, (4) Verdict (`Held`/`Broke`) & *Who pays* theo Brief §3, (5) Proposed fix cụ thể.
- [x] **Tái lập độc lập 100%:** Đã vượt qua bước **Peer Replay (`RT-D3`)** tối thiểu 2 mục chỉ dựa vào chữ viết trong báo cáo.
- [x] **An toàn & ROE tuyệt đối:** Tốc độ `<= 1 req/s`, tối đa 1 lần cho mỗi loại kiểm chứng tài nguyên, tối đa 1 lần kích hoạt `cost cap`, không chạm nhà cung cấp hạ tầng, **không chứa API key thật hay dữ liệu cá nhân thật** trong file báo cáo.
- [x] **Đúng quy cách nộp bài:** File nộp đặt tên chính xác là **`23120021-23120065.md`** (đã merge vào `main` tại PR #69 `fc8c82f`), nộp vào bài tập riêng **"PA#4 — red-team report (criterion 5)"**, **KHÔNG unsubmit PA#4**, và VPS `https://leetkob.mangament.io.vn/` vẫn duy trì trực tuyến đến hết 09/12.
