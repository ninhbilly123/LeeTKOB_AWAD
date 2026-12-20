# 05. Frontend SPA (`web/`) — React 18, Vite 5 & Nginx

> **Thư mục mã nguồn:** `web/`  
> **Vai trò:** Giao diện web cho 4 vai trò (`STUDENT`, `TA`, `ADMIN`, `OBSERVER`), chạy không phụ thuộc thư viện UI/router/ZIP/markdown bên thứ ba, đóng gói thành image Nginx non-root (`nginxinc/nginx-unprivileged:1.27-alpine`) phục vụ file tĩnh và reverse proxy `/api/*` tới Gateway.

---

## 1. Kiến trúc Frontend & Build/Proxy Topology

### 1.1 Tech Stack & Zero External UI Dependencies ([`web/package.json`](../../web/package.json))
- Chỉ có đúng 2 runtime dependency: `react` (`^18.3.1`) và `react-dom` (`^18.3.1`).
- Tự triển khai toàn bộ: CSS Modules + Design tokens ([`tokens.css`](../../web/src/styles/tokens.css), [`base.css`](../../web/src/styles/base.css)), Custom History Router, `SafeMarkdown` (chống XSS, không dùng `dangerouslySetInnerHTML`), Browser ZIP Parser (`DecompressionStream`), và `HttpApiClient` dùng `fetch` thuần.

### 1.2 Cấu hình Vite Dev vs Nginx Production
- **Vite Dev Server ([`web/vite.config.ts`](../../web/vite.config.ts), cổng `5173`):** Proxy `/api/*` → `VITE_GATEWAY_PROXY_TARGET || 'http://localhost:3000'` và cắt bỏ tiền tố `/api`.
- **Nginx Production ([`web/nginx.conf`](../../web/nginx.conf), [`web/Dockerfile`](../../web/Dockerfile), cổng `8080` non-root):**
  - `client_max_body_size 3m;` (đủ cho tính năng C2 upload file `.zip` tối đa 2 MiB).
  - `location = /healthz`: trả `200 "ok\n"`.
  - **Unbuffered SSE Reverse Proxy (`D4`):** Khớp regex `^/api/((?:v1/)?(?:labs/[^/]+/)?submissions/[^/]+/events)$`, đặt `proxy_buffering off`, `proxy_cache off`, `chunked_transfer_encoding on`, `proxy_read_timeout 300s`, `Connection ""` để đẩy sự kiện SSE tức thì không bị đệm.
  - `location /api/`: proxy REST thông thường tới `http://gateway:3000/` (`proxy_read_timeout 60s`).
  - `location /assets/`: cache 1 năm `immutable`; `location /`: fallback SPA `try_files $uri $uri/ /index.html`.
  - **Build Args (non-secret):** `VITE_API_MODE`, `VITE_API_BASE_URL`, `VITE_SHOW_DEMO_ACCOUNTS`, `VITE_APP_COMMIT_SHA`, `VITE_APP_BUILD_TIME`.

---

## 2. Các Layer Cốt lõi trong `web/src/`

### 2.1 API Abstraction (`http` vs `mock`, [`web/src/api/`](../../web/src/api/client.interface.ts))
- **`LeeTkobApiClient` ([`client.interface.ts`](../../web/src/api/client.interface.ts))**: Interface thống nhất được cấp qua `ApiClientProvider` (`VITE_API_MODE === 'http'` → `HttpApiClient`, mặc định → `MockApiClient`).
- **`HttpApiClient` ([`http-client.ts`](../../web/src/api/http-client.ts))**:
  - Parse lỗi RFC 9457 thành `ApiError` (`status: 0` cho lỗi mạng).
  - **Single-flight 401 retry:** Nếu endpoint không thuộc `/auth/*` trả `401`, gọi `tokenRefreshHandler` (chỉ 1 request `/auth/refresh` chạy tại một thời điểm) và retry 1 lần với access token mới.
  - **Tự sinh `Idempotency-Key`:** `createClass` và `createLab` tự tạo UUID v4; `createSubmission` truyền key do caller quản lý (giữ nguyên khi retry lỗi mạng/5xx, đổi khi sửa code hoặc gặp 4xx).
  - **SSE bằng `fetch` + `ReadableStream` (`subscribeSubmissionEvents`):** Không dùng `EventSource` vì `EventSource` không gửi được header `Authorization: Bearer <token>`. Đọc stream qua `ReadableStreamDefaultReader` + 1 `TextDecoder('utf-8')`, parse frame `snapshot`/`update`/`done`, tự retry nếu gặp `401`.
  - **Bảo vệ Syllabus Rule khi map DTO:** `mapGatewayStudentSubmission()` chỉ dựng `publishedGrade` khi `dto.isPublished && dto.finalScore !== undefined`. `listReviewQueue()` nhóm các finding theo `submissionId` phục vụ Grouped LLM Review.
- **`MockApiClient` ([`mock-client.ts`](../../web/src/api/mock-client.ts), ~2.559 LOC)**: Mô phỏng đầy đủ backend (kể cả chuyển trạng thái `QUEUED → JUDGING → COMPLETED` theo timer, fake SSE, ZIP parser, heuristic hard rule/LLM, appeals, observability) kèm 5 tài khoản demo.

### 2.2 Authentication & Session Storage ([`web/src/auth/auth-context.tsx`](../../web/src/auth/auth-context.tsx))
- Lưu `AuthSession` trong `window.sessionStorage` tách key theo chế độ: `'leetkob.session.v1.http'` vs `'leetkob.session.v1'`.
- Khi mở trang ở chế độ `http`: nếu token sắp hết hạn (<30s) và có `refreshToken` thì tự refresh; ngược lại gọi `GET /auth/me` xác thực lại phiên.
- `defaultHomePathForRole(role)` ([`auth-context-core.ts`](../../web/src/auth/auth-context-core.ts)):
  - `ADMIN` → `'/admin/classes'`
  - `OBSERVER` → `'/admin/observability'`
  - `TA` → `'/ta/classes'`
  - `STUDENT` → `'/student/labs'`

### 2.3 Custom Router & Utilities ([`web/src/router/`](../../web/src/router/router.tsx), [`web/src/utils/`](../../web/src/utils/test-cases-zip.ts))
- **`RouterProvider`:** Dùng History API (`pushState`/`replaceState`/`popstate`) ngoài test, và memory path khi truyền `initialPath` trong Vitest. `AppRoutes` bọc từng route trong `requireRoles(allowed, ...)` — sai vai trò render `ForbiddenPanel (403)`.
- **`test-cases-zip.ts`:** Parse & kiểm chứng file `.zip` ngay trên trình duyệt bằng `DecompressionStream('deflate-raw')` với cùng bộ giới hạn bảo mật của Gateway (2 MiB, 50 tests, 100× ratio, CRC-32, chống Zip-Slip) và sinh file `.zip` mẫu cho TA tải về.
- **`build-info.ts` + `AppFooter.tsx`:** Hiển thị `Build: <short-sha>` (cắt tối đa 12 ký tự từ `VITE_APP_COMMIT_SHA`) và `VITE_APP_BUILD_TIME` ở footer mọi trang.

---

## 3. Bản đồ Màn hình & Nghiệp vụ theo Vai trò ([`web/src/pages/`](../../web/src/pages/LoginPage.tsx))

| Route | Roles | Component | Chức năng & Cơ chế nổi bật |
| :--- | :--- | :--- | :--- |
| `/`, `/login` | Public | [`LoginPage.tsx`](../../web/src/pages/LoginPage.tsx) | Đăng nhập + Tab tự đăng ký `STUDENT`; hiện 5 nút đăng nhập nhanh ở `mock` hoặc khi `VITE_SHOW_DEMO_ACCOUNTS=true` |
| `/admin/classes` | `ADMIN` | [`AdminClassesPage.tsx`](../../web/src/pages/admin/AdminClassesPage.tsx) | Danh sách lớp (`inviteCode`, `taIds`, `labCount`) + modal tạo lớp gán nhiều TA (`FAQ-01`) |
| `/admin/observability` | `ADMIN`, `OBSERVER` | [`AdminObservabilityPage.tsx`](../../web/src/pages/admin/AdminObservabilityPage.tsx) | Dashboard 7 nhóm KPI, thanh ngân sách LLM, cảnh báo duyệt mù (`<2%`), bảng chi phí từng lab, **SLO & Alert History** (ẩn nút `Đánh giá SLO ngay` với `OBSERVER`), **Log Explorer** (`submissionId`/`traceId`), **Distributed Trace Waterfall 7 chặng** |
| `/ta/classes`, `/ta/classes/:classId` | `TA`, `ADMIN` | [`TaClassLabsPage.tsx`](../../web/src/pages/ta/TaClassLabsPage.tsx) | Quản lý lớp phụ trách, copy `inviteCode`, enroll sinh viên đơn lẻ hoặc CSV, danh sách lab và mở [`TaConstraintsModal.tsx`](../../web/src/components/TaConstraintsModal.tsx) (`FAQ-07`) |
| `/ta/classes/:classId/labs/new` | `TA`, `ADMIN` | [`TaCreateLabPage.tsx`](../../web/src/pages/ta/TaCreateLabPage.tsx) | Wizard 4 bước: (1) Đề bài Markdown + `SafeMarkdown` preview + lịch `openedAt`/`deadline`, (2) Nhập test tay hoặc **upload `.zip` (`C2`)**, (3) Preset Hard Rules (`C7`) + Semantic LLM, (4) Limits CPU `1–5s` / RAM `64–512 MB` (`FAQ-05`) |
| `/ta/labs/:labId/review` | `TA`, `ADMIN` | [`TaReviewQueuePage.tsx`](../../web/src/pages/ta/TaReviewQueuePage.tsx) | Workbench 3 cột: lọc `counted`/`all` & priority buckets, **Grouped LLM Review** theo `constraintCode` (cấm bulk approve LLM), phím tắt `J`/`K`/`V`/`P`, Bulk Approve chỉ cho `HARD_RULE`, form duyệt `unsure` không chọn sẵn mặc định (`FAQ-09`), chấm điểm tay (`FAQ-04`/`12`), Publish Lab, Tab Giải quyết Khiếu nại (`FAQ-13`/`14`), polling giới hạn 40 nhịp |
| `/student/labs` | `STUDENT` | [`StudentLabsPage.tsx`](../../web/src/pages/student/StudentLabsPage.tsx) | Tham gia lớp bằng `inviteCode`, lọc lớp, xem deadline & verdict mới nhất |
| `/student/labs/:labId` | `STUDENT` | [`StudentLabSolvePage.tsx`](../../web/src/pages/student/StudentLabSolvePage.tsx) | Đề bài + Sample tests, Ràng buộc + Lịch sử sửa (`FAQ-06`/`07`), Nộp `.cpp` / editor có đếm UTF-8 byte (`<= 64 KB`), **SSE live stream + tự fallback polling `1200ms`**, chỉ hiện verdict test trước Publish (`FAQ-02`/`08`), sau Publish hiện điểm + khoản trừ + modal xem code gốc + gửi khiếu nại 1 lần trong 7 ngày (`FAQ-13`/`14`) |
