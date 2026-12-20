# 01. Gateway Service (`gateway/`) — NestJS 11 Core API, Auth & Nghiệp vụ

> **Thư mục mã nguồn:** `gateway/`  
> **Vai trò:** Cổng API duy nhất tiếp nhận request từ trình duyệt (qua Nginx `/api/*`) hoặc công cụ CLI/Load test; thực thi xác thực, phân quyền RBAC/IDOR, quản lý lớp/lab/nộp bài, đẩy job vào Outbox queue, phát SSE realtime, điều phối quy trình duyệt bài/publish/khiếu nại của TA và cung cấp API Observability/SLO.

---

## 1. Dependencies & Cấu trúc Thư mục `gateway/`

### 1.1 Dependencies chính ([`gateway/package.json`](../../gateway/package.json))
- **Runtime:** `@nestjs/common`, `@nestjs/core`, `@nestjs/platform-express` (`^11.0.0`), `@nestjs/jwt` (`^11.0.0`), `pg` (`^8.23.1`), `reflect-metadata` (`^0.2.0`), `rxjs` (`^7.8.0`), `uuid` (`^11.0.0` — thực tế code dùng `node:crypto` `randomUUID()`).
- **Lưu ý đặc biệt:** `class-validator` và `class-transformer` **không được cài đặt**; toàn bộ DTO validation được viết bằng tay để kiểm soát chính xác định dạng lỗi **RFC 9457** và gom toàn bộ lỗi nhiều trường (`errors[]`).
- **Node.js 22+ bắt buộc:** Sử dụng API native `process.loadEnvFile()` ([`gateway/src/main.ts`](../../gateway/src/main.ts)) và `zlib.crc32()` ([`gateway/src/labs/test-cases-zip.util.ts`](../../gateway/src/labs/test-cases-zip.util.ts)).

### 1.2 Cấu trúc module bên trong `gateway/src/`
```text
gateway/src/
├── main.ts                      # Entrypoint: load .env, tắt bodyParser mặc định, enableShutdownHooks
├── configure-app.ts             # CORS, X-Request-Id, HttpMetricsTracker, JSON access log, /v1 rewrite, parsers
├── app.module.ts                # Root module + đăng ký global APP_FILTER (Rfc9457ExceptionFilter)
├── app.controller.ts / service  # GET /health, GET /version
├── common/
│   ├── core.module.ts           # @Global() cung cấp PostgresPersistence, Stores, JwtModule, JWT_VERIFICATION_SECRET
│   ├── config.ts                # loadGatewayConfig(): fail-fast validation cho DB & persistenceMode
│   ├── auth.constants.ts        # jwtVerificationSecret(): bắt buộc JWT_SECRET >= 32 UTF-8 bytes
│   ├── http-problems.ts         # problemException(), verifyBearerClaims(), assertJsonContentType(), UUIDv4 key
│   ├── pagination.ts            # Keyset Base64URL cursor encoding/decoding & scope validation
│   ├── filters/rfc9457-exception.filter.ts
│   └── guards/                  # JwtAuthGuard, ClassOwnershipGuard
├── auth/                        # Register, Login, Refresh rotation, Logout, /auth/me, GET /users, scrypt
├── classes/                     # CRUD lớp, join inviteCode, enroll sinh viên, labs theo lớp
├── labs/                        # CRUD lab, ZIP test-cases parser, FAQ-07 constraint revisions
├── submissions/                 # Nộp bài, SSE events, 10% pass-sampling, TA review, publish, grade appeals
├── observability/               # Snapshot 7 nhóm KPI, Prometheus metrics, Log Redactor, Traces, SLO Alert Engine
└── persistence/                 # PostgresPersistence (3915 LOC), mappers.ts, migrations.ts, CLIs (migrate/seed)
```

---

## 2. Luồng khởi động (Bootstrapping) & Middleware Pipeline

1. **Nạp biến môi trường & Tạo App ([`gateway/src/main.ts`](../../gateway/src/main.ts))**:
   - `loadLocalEnv()` kiểm tra `.env` rồi `gateway/.env` bằng `process.loadEnvFile()` (lấy file đầu tiên tìm thấy).
   - `NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false })` tắt body parser mặc định của Express để tự cấu hình giới hạn kích thước riêng.
2. **Khởi tạo DI Graph (`CoreModule` `@Global()`, [`gateway/src/common/core.module.ts`](../../gateway/src/common/core.module.ts))**:
   - `loadGatewayConfig()` ([`gateway/src/common/config.ts`](../../gateway/src/common/config.ts)):
     - Trong Jest (`JEST_WORKER_ID` hoặc `NODE_ENV=test`), tự động ép `persistenceMode = 'memory'`.
     - Trong `NODE_ENV=production`, **ném lỗi ngay** nếu `PERSISTENCE_MODE=memory` hoặc thiếu `DATABASE_URL` hợp lệ (`postgres://` / `postgresql://`).
   - `jwtVerificationSecret()` ([`gateway/src/common/auth.constants.ts`](../../gateway/src/common/auth.constants.ts)): **fail-fast** nếu thiếu `JWT_SECRET` hoặc `Buffer.byteLength(JWT_SECRET, 'utf8') < 32`.
   - `PostgresPersistence.onModuleInit()`: chạy `SELECT 1` và `assertMigrationsApplied(pool)` kiểm tra đủ 7 phiên bản migration `0001`–`0007` (từ chối khởi động nếu thiếu migration).
   - `SubmissionEventsService.onModuleInit()`: mở 1 kết nối `pg.Client` riêng chạy `LISTEN submission_updates`.
   - `SloAlertService.onModuleInit()`: bật bộ đếm định kỳ `SLO_EVAL_INTERVAL_MS` (mặc định 30s, tự tắt trong môi trường test).
3. **Middleware & Routing ([`gateway/src/configure-app.ts`](../../gateway/src/configure-app.ts))**:
   - **CORS**: Đọc `CORS_ORIGINS` (phân tách dấu phẩy). Nếu rỗng và `NODE_ENV !== 'production'` cho phép `origin: true`; ở `production` bắt buộc phải khai báo `CORS_ORIGINS`. Cho phép/exposed header: `Authorization`, `Content-Type`, `Idempotency-Key`, `X-Request-Id`, `Location`.
   - **Per-request Middleware**:
     - Gán `request.receivedAt = Date.now()` **trước khi parse body** để so sánh `openedAt`/`deadline` công bằng (`FAQ-03`).
     - Xác định `X-Request-Id` (`^[\w.:-]{1,128}$` từ client hoặc `randomUUID()`), gắn vào `request.requestId` và response header `X-Request-Id`.
     - Khi `response` kết thúc (`finish`): gọi `recordHttpRequestMetric(status, durationMs)` vào `HttpMetricsTracker`; nếu không phải môi trường test (hoặc `LOG_HTTP_REQUESTS=true`), xuất log JSON 1 dòng đã qua `normalizeObservabilityLogEntry()` ra `stdout`.
     - **Path-versioning `/v1/*`**: Nếu `request.url` bắt đầu bằng `/v1`, cắt bỏ `/v1` trước khi vào NestJS router nhưng **giữ nguyên `request.originalUrl`** để trường `instance` trong RFC 9457 khớp đúng URL client đã gọi.
   - **Body Parsers**:
     - `json`: giới hạn **`512kb`** (đủ dư cho 64 KiB code C++ sau khi JSON escape).
     - `raw` (`application/zip`, `application/x-zip-compressed`, `application/octet-stream`): giới hạn **`2100kb`** cho upload `.zip` test cases (`C2`).
4. **Graceful Shutdown**: `app.enableShutdownHooks()` gọi `onModuleDestroy()` để đóng toàn bộ stream SSE đang mở, ngắt `listenClient`, dừng timer SLO và gọi `pool.end()`.

---

## 3. Xác thực (AuthN), Phân quyền (AuthZ) & Chống IDOR

### 3.1 Cơ chế JWT, Mật khẩu & Refresh Token Rotation
- **Password Hashing ([`gateway/src/auth/password.util.ts`](../../gateway/src/auth/password.util.ts))**: `scryptSync(password, saltHex, 64)` với salt ngẫu nhiên 16 byte lưu dạng `${saltHex}:${derivedHex}`, kiểm tra bằng `timingSafeEqual()`.
- **Access & Refresh JWT ([`gateway/src/auth/auth.service.ts`](../../gateway/src/auth/auth.service.ts), [`gateway/src/common/http-problems.ts`](../../gateway/src/common/http-problems.ts))**:
  - Ký và xác thực **chỉ thuật toán `HS256`** bằng `JWT_SECRET` (từ chối fixture token, unsigned token hoặc user ID thô — *Verified Incident 2026-11-11*).
  - **Access Token** (`typ: 'access'`, TTL `3600s`): `{ sub, role, classIds, typ: 'access' }`.
  - **Refresh Token** (`typ: 'refresh'`, TTL `7 ngày` = `604800s`): `{ sub, jti: 'rt_<uuid>', typ: 'refresh' }`.
  - `verifyBearerClaims()` từ chối thẳng (`401`) nếu token có `typ === 'refresh'`, thiếu `sub`/`exp`, hoặc `role` không hợp lệ.
- **Refresh Token Storage & Reuse Detection**:
  - Chỉ lưu **SHA-256 hex hash** của refresh token trong bảng `refresh_tokens`.
  - `rotateRefreshToken` khóa dòng bằng `SELECT ... FOR UPDATE`: nếu token hợp lệ → đánh dấu `revoked_at`, `replaced_by` và chèn token mới trong cùng transaction; nếu token **đã bị thu hồi trước đó** (`revoked_at IS NOT NULL`) → thu hồi **toàn bộ** refresh token còn hiệu lực của user đó (`REUSED` → `401`) để chặn tấn công dùng lại token bị đánh cắp.

### 3.2 Guards & Bảo vệ tài nguyên (`ADMIN`, `TA`, `STUDENT`, `OBSERVER`)
- **`JwtAuthGuard`** ([`gateway/src/common/guards/jwt-auth.guard.ts`](../../gateway/src/common/guards/jwt-auth.guard.ts)): Xác thực access JWT và gắn `req.user`.
- **`ClassOwnershipGuard`** ([`gateway/src/common/guards/class-ownership.guard.ts`](../../gateway/src/common/guards/class-ownership.guard.ts)): Dùng cho `POST /labs/:labId/submissions`. Ép `role === 'STUDENT'` và truy vấn **danh sách lớp đang active trực tiếp từ DB** (`authStore.activeClassesAsync(user.id)`), không tin vào `classIds` trong JWT (tránh stale claims khi sinh viên bị drop).
  - *Lưu ý tinh tế:* Nếu `:labId` không tồn tại (`lab === undefined`), guard cho qua để validation body/idempotency chạy trước khi `createSubmissionAtomic` trả `404`.
- **Cô lập `OBSERVER` (`0007_add_observer_role`)**: `OBSERVER` chỉ được phép gọi `GET /auth/me` và 5 endpoint đọc trong `ObservabilityController` (`/admin/observability`, `/admin/metrics`, `/admin/logs`, `/admin/traces/:submissionId`, `/admin/alerts`). Mọi endpoint `/classes*`, `/labs*`, `/users*`, `/submissions*`, và `POST /admin/alerts/evaluate` đều trả `403 Forbidden`.

```mermaid
sequenceDiagram
    autonumber
    participant Web as Web (AuthProvider + HttpApiClient)
    participant GW as Gateway (AuthController / AuthService)
    participant PG as PostgreSQL (users, refresh_tokens)

    Web->>GW: POST /api/auth/login {username/email, password}
    GW->>PG: SELECT user WHERE LOWER(username/email) = ... AND is_active = TRUE
    GW->>GW: verifyPassword() [scrypt + timingSafeEqual]
    GW->>PG: INSERT refresh_tokens (SHA-256 token_hash, +7d)
    GW-->>Web: 200 {accessToken (1h), refreshToken (7d), user}

    Note over Web,GW: Access token hết hạn
    Web->>GW: GET /api/labs/:labId (Bearer expired_access)
    GW-->>Web: 401 RFC 9457 (unauthorized)
    Web->>Web: Single-flight lock (refreshPromiseRef)
    Web->>GW: POST /api/auth/refresh {refreshToken}
    GW->>PG: BEGIN -> SELECT refresh_tokens FOR UPDATE
    alt Token đã bị thu hồi (Reuse Attack)
        GW->>PG: UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = $1
        GW-->>Web: 401 Unauthorized (hủy toàn bộ phiên)
    else Token hợp lệ
        GW->>PG: Revoke token cũ (replaced_by) + INSERT token mới -> COMMIT
        GW-->>Web: 200 {accessToken, refreshToken, user}
        Web->>GW: Tự động retry GET /api/labs/:labId
        GW-->>Web: 200 OK
    end
```

---

## 4. Danh mục Toàn bộ API Endpoints (Baseline & `/v1/*`)

> Mọi route dưới đây đều chạy y hệt ở cả đường dẫn gốc (ví dụ `/labs`) và `/v1/...` (`/v1/labs`).

### 4.1 Health, Version & Auth (`AppController`, `AuthController`, `UsersController`)

| Method & Path | Quyền truy cập | Chức năng & Chi tiết |
| :--- | :--- | :--- |
| `GET /health` | Public | Trả `{ status: 'ok', persistence: 'postgres'\|'memory', commit }` (`503` nếu DB lỗi) |
| `GET /version` | Public | Trả `{ commit, buildTime, service: 'leetkob-gateway' }` (`APP_COMMIT_SHA`, `APP_BUILD_TIME`) |
| `POST /auth/register` | Public | Tự đăng ký tài khoản `STUDENT` (`displayName` 1..120, `email` <=254, `password` 8..128, `username` tùy chọn); trả `201` + cặp token (`409 account-already-exists` nếu trùng) |
| `POST /auth/login` | Public | Đăng nhập bằng `username` hoặc `email` + `password`; trả `{ accessToken, refreshToken, expiresIn: 3600, user }` |
| `POST /auth/refresh` | Public | Xoay vòng refresh token (`rotation` + `reuse detection`) |
| `POST /auth/logout` | Public | Thu hồi refresh token theo SHA-256 hash; luôn trả `{ revoked: true }` |
| `GET /auth/me` | Mọi role đã đăng nhập | Trả `UserProfile` đầy đủ (`email`, `displayName`, `role`, `classIds` live từ DB) |
| `GET /users` | `ADMIN` only | Keyset-paginated danh sách user (`?role=STUDENT\|TA\|ADMIN\|OBSERVER`, `limit` mặc định 50, max 100), ẩn `passwordHash` |

### 4.2 Classes & Labs (`ClassesController`, `LabsController`)

| Method & Path | Quyền truy cập | Chức năng & Chi tiết |
| :--- | :--- | :--- |
| `GET /classes` | `ADMIN`, `TA`, `STUDENT` | Keyset-paginated (`limit` mặc định 20); `ADMIN` thấy tất cả, `TA` thấy lớp thuộc `class_staff`, `STUDENT` thấy lớp `ACTIVE` |
| `POST /classes` | `ADMIN` only | Tạo lớp (`code` unique không phân biệt hoa thường, `name`, `term`, `taIds[]`), tự sinh `inviteCode` dạng `LK-XXXXXX`, hỗ trợ `Idempotency-Key` |
| `POST /classes/join` | `STUDENT` only | Vào lớp bằng `inviteCode` (case-insensitive), idempotent nếu đã `ACTIVE` |
| `POST /classes/:classId/enrollments` | `ADMIN` hoặc `TA` lớp đó | Ghi danh danh sách sinh viên theo `identifiers[]` (username hoặc email) |
| `GET /classes/:classId/labs` | `ADMIN`, `TA` lớp, `STUDENT` lớp | Keyset-paginated (`limit` mặc định 20); `STUDENT` nhận `LabStudentView` (ẩn hidden tests) + `latestStudentVerdict`; `TA`/`ADMIN` nhận full `Lab` + counts |
| `POST /classes/:classId/labs` & `POST /labs` | **`TA` lớp đó** *(403 cho ADMIN)* | Tạo lab mới (`openedAt < deadline`, `cpuTimeLimitSec` 1..5, `memoryLimitMb` 64..512, `maxPayloadSize` 65536, `testCases[]`, `constraints[]`), hỗ trợ `Idempotency-Key` |
| `POST /labs/test-cases/parse-zip` | `TA`, `ADMIN` | Upload binary `.zip` (max 2 MiB), trả mảng test cases đã phân tích (`C2`) |
| `GET /labs` & `GET /labs/:labId` | `ADMIN`, `TA` lớp, `STUDENT` lớp | `STUDENT` bị lọc bỏ `is_hidden = TRUE` ngay ở câu SQL (`FAQ-02`), chỉ thấy sample tests, constraints (`FAQ-06`), limits (`FAQ-05`) |
| `GET /labs/:labId/constraints/revisions` | `ADMIN`, `TA` lớp, `STUDENT` lớp | Lịch sử chỉnh sửa ràng buộc (mới nhất trước) phục vụ đối chiếu khi khiếu nại (`FAQ-07`) |
| `PATCH /labs/:labId/constraints` | `ADMIN` hoặc `TA` lớp đó | Sửa ràng buộc theo luật `FAQ-07`, lưu revision + audit log, đánh dấu re-check bài `AC` đang tính |

### 4.3 Submissions, Review Queue, Publish & Appeals (`SubmissionsController`, `SubmissionLookupController`)

| Method & Path | Quyền truy cập | Chức năng & Chi tiết |
| :--- | :--- | :--- |
| `POST /labs/:labId/submissions` | `STUDENT` lớp đó (`ClassOwnershipGuard`) | Bắt buộc `Idempotency-Key` UUID v4; `code` 1..65536 UTF-8 bytes; check `openedAt` & `deadline`; atomic outbox + `is_counting` |
| `GET /labs/:labId/submissions` | `ADMIN`, `TA` lớp, `STUDENT` lớp | Keyset-paginated (`limit` mặc định 50); `STUDENT` chỉ thấy bài của mình |
| `GET /labs/:labId/submissions/:submissionId` | `ADMIN`, `TA` lớp, `STUDENT` chủ bài | Trả `StudentSubmissionResultView` (ẩn hoàn toàn kết quả checker/điểm trước Publish) |
| `GET /submissions/:submissionId` | `ADMIN`, `TA` lớp, `STUDENT` chủ bài | Tự điều phối theo role: `STUDENT` nhận `StudentSubmissionResultView`, `TA`/`ADMIN` nhận full `TaSubmissionReviewResponse` |
| `GET /labs/:labId/submissions/:submissionId/source` & `GET /submissions/:submissionId/source` | `ADMIN`, `TA` lớp, `STUDENT` chủ bài | Lazy-load mã nguồn C++17 của bài nộp |
| `GET /labs/:labId/submissions/:submissionId/events` & `GET /submissions/:submissionId/events` | `ADMIN`, `TA` lớp, `STUDENT` chủ bài | Stream SSE `text/event-stream` (`snapshot` → `update` → `done`, keep-alive 15s), kiểm tra auth trước khi flush header |
| `GET /labs/:labId/review-queue` | `ADMIN` hoặc `TA` lớp đó | Hàng chờ duyệt (`?scope=counted\|all`): mọi `violation`, `unsure` và `10%` `pass` sample |
| `GET /labs/:labId/submissions/:submissionId/review` | `ADMIN` hoặc `TA` lớp đó | Xem chi tiết 1 bài cho TA (full source, test verdicts, tất cả findings kể cả unsampled `pass`) |
| `PATCH /labs/:labId/submissions/:submissionId/findings/:findingId` | `ADMIN` hoặc `TA` lớp đó | Duyệt/override finding (`PASS` \| `VIOLATION`). Chọn `VIOLATION` bắt buộc `>= 1` dòng `evidence` (`FAQ-09`). Sửa mức trừ hoặc sửa sau Publish bắt buộc có `reason` (`FAQ-11`, `FAQ-12`) |
| `POST /labs/:labId/review-queue/bulk-approve-hard-rule` | `ADMIN` hoặc `TA` lớp đó | Duyệt hàng loạt **chỉ** `source = 'HARD_RULE'`, `verdict = 'violation'`, `PENDING_REVIEW` (tuyệt đối không chạm `LLM` / `unsure` — Proposal §2.5) |
| `PATCH /labs/:labId/submissions/:submissionId/manual-score` | `ADMIN` hoặc `TA` lớp đó | Đặt điểm tay `[0, 10]` hoặc `null` để về công thức, luôn bắt buộc `reason` (`FAQ-04`, `FAQ-12`) |
| `POST /labs/:labId/publish` | `ADMIN` hoặc `TA` lớp đó | Publish cả lab idempotent sau `deadline`, khi 100% bài `is_counting` đã chấm/soát xong và `0` `PENDING_REVIEW` |
| `POST /labs/:labId/submissions/:submissionId/findings/:findingId/appeals` | `STUDENT` chủ bài | Khiếu nại 1 lần duy nhất (`UNIQUE(finding_id)`) cho khoản trừ bài `AC` đang tính trong vòng 7 ngày sau Publish (`FAQ-13`, `FAQ-14`) |
| `GET /labs/:labId/appeals` | `ADMIN` hoặc `TA` lớp đó | Danh sách khiếu nại (`?status=ALL\|PENDING\|ACCEPTED\|REJECTED`), kèm `resolvedByName` |
| `PATCH /labs/:labId/appeals/:appealId` | `ADMIN` hoặc `TA` lớp đó | Chấp nhận (`ACCEPTED` → tự động gỡ khoản trừ về `PASS` / `0` điểm trừ) hoặc bác (`REJECTED`), luôn bắt buộc `reason` |

### 4.4 Observability, Traces & SLO Alerts (`ObservabilityController`)
Chi tiết đầy đủ xem tại [`06-observability-deploy-load-ci.md`](06-observability-deploy-load-ci.md): `GET /admin/observability`, `GET /admin/metrics`, `GET /admin/logs`, `GET /admin/traces/:submissionId`, `GET /admin/alerts` (`ADMIN` + `OBSERVER`), và `POST /admin/alerts/evaluate` (`ADMIN` only).

---

## 5. Chi tiết Các Kỹ thuật Cốt lõi trong `gateway/`

### 5.1 Keyset Cursor Pagination ([`gateway/src/common/pagination.ts`](../../gateway/src/common/pagination.ts))
- Không dùng `OFFSET` để tránh trượt trang khi có bản ghi mới chèn vào đầu.
- Cursor là Base64URL của `{ s: scope, t: ISO8601, id: string, k?: string }`.
- `parseKeysetPagination()` kiểm tra chặt `parsed.s === expectedScope` (ví dụ `users:TA`, `classes`, `class-labs:class_cs101`, `lab-submissions:lab_1:all`, `review-queue:lab_1:counted`) — nếu dùng lại cursor của endpoint/filter khác sẽ ném `400 Bad Request`.
- SQL truy vấn `limit + 1` dòng theo `(ts, id) < ($t::timestamptz, $id)`; chỉ trả `nextCursor` khi có dòng thứ `limit + 1`.

### 5.2 DB-backed `Idempotency-Key` (TTL 24 giờ)
- Bảng `idempotency_records` có `PRIMARY KEY (student_id, idempotency_key)` (ngăn replay chéo user).
- `payloadHash = sha256(JSON.stringify({ labId, code }))` trên `POST /labs/:labId/submissions` (hoặc kèm `scope` trên `POST /classes`, `POST /labs`) để ngăn replay chéo lab (*Verified Incident 2026-11-11*).
- Chạy trong **cùng transaction** tạo resource (kết hợp `pg_advisory_xact_lock(hashtext(actorId))`):
  - Trùng key + trùng hash trong 24h → trả nguyên `status_code`, `response_headers`, `response_body` cũ mà không tạo bản ghi mới.
  - Trùng key + khác hash/lab → `409 idempotency-conflict`.
  - Lỗi `4xx`/`5xx` → **không bao giờ lưu** vào `idempotency_records`.

### 5.3 Hardened Test-Cases ZIP Parser ([`gateway/src/labs/test-cases-zip.util.ts`](../../gateway/src/labs/test-cases-zip.util.ts))
- Tự giải mã cấu trúc ZIP (End of Central Directory + Central Directory + Local File Header) bằng `node:zlib` (`inflateRawSync`, `crc32`) — không cần thư viện ngoài (`adm-zip`/`jszip`).
- **Chốt chặn bảo mật:**
  - Tối đa **2 MiB** file nén (`MAX_ZIP_ARCHIVE_BYTES`), **200** entries, **50** cặp test, **128 KiB** mỗi entry, **384 KiB** tổng dữ liệu giải nén, tỉ lệ nén tối đa **100×** (chống Zip Bomb).
  - Chặn **Zip-Slip** (`.`, `..`, đường dẫn tuyệt đối, ổ đĩa Windows, ký tự điều khiển, symlink POSIX `0o120000`), chặn entry mã hóa, ZIP64, sai CRC-32, byte `NUL`, UTF-8 lỗi hoặc file `.out`/`.ans` rỗng.
  - Tự bỏ thư mục bọc ngoài dùng chung và metadata OS (`__MACOSX`, `.DS_Store`, `Thumbs.db`), ghép `.in` với `.out`/`.ans`, phân loại tên chứa `sample`/`example` thành Sample test (`isHidden = false`).

### 5.4 Chỉnh sửa Ràng buộc `FAQ-07` ([`gateway/src/labs/constraint-revisions.util.ts`](../../gateway/src/labs/constraint-revisions.util.ts))

```mermaid
sequenceDiagram
    autonumber
    participant TA as TA / Admin
    participant GW as Gateway (LabsService)
    participant PG as PostgreSQL

    TA->>GW: PATCH /api/labs/:labId/constraints {constraints[], reason}
    GW->>PG: BEGIN -> SELECT labs FOR UPDATE + SELECT lab_constraints FOR UPDATE
    GW->>GW: computeConstraintRevisionPlan()
    alt Lab đã Publish
        GW->>PG: ROLLBACK
        GW-->>TA: 409 lab-already-published
    else Sau openedAt mà thêm constraint mới hoặc tăng mức trừ
        GW->>PG: ROLLBACK
        GW-->>TA: 409 constraint-add-forbidden-after-open / constraint-deduction-increase-forbidden
    else Hợp lệ
        GW->>PG: Shift ordinals (+100000), UPDATE/DELETE/INSERT lab_constraints
        GW->>PG: INSERT lab_constraint_revisions + audit_logs
        opt Có constraint bị sửa nội dung
            GW->>PG: DELETE stale constraint_findings cho constraint đã sửa
            GW->>PG: Re-queue bài AC đang tính (checker_status='PENDING', job stage='CHECK')
            GW->>PG: SELECT pg_notify('submission_jobs_ready', sub_id)
        end
        GW->>PG: COMMIT
        GW-->>TA: 200 {lab, revisionsAdded, recheckQueuedCount}
    end
```

### 5.5 10% Pass Sampling (`HMAC-SHA256`, [`gateway/src/submissions/pass-sampling.ts`](../../gateway/src/submissions/pass-sampling.ts))
- Mỗi lab có chuỗi ngẫu nhiên `labs.sample_seed` (`0005_add_lab_sample_seed`).
- `computeSeededPassSampleUpdates()` tính số lượng cần mẫu `requiredTotal = Math.ceil(0.10 * passFindings.length)`.
- Giữ nguyên các finding `pass` mà TA đã duyệt (`taDecision !== null`), xếp hạng các finding chưa duyệt bằng `HMAC-SHA256(sampleSeed, findingId)` để chọn đủ phần còn thiếu. Cách này giúp kết quả lấy mẫu công bằng theo xác suất đều, không thiên vị các bài nộp sớm hay muộn, và idempotent khi chạy lại trước Publish.

### 5.6 Realtime SSE với PostgreSQL `LISTEN`/`NOTIFY` ([`gateway/src/submissions/submission-events.service.ts`](../../gateway/src/submissions/submission-events.service.ts))
- Duy trì **1** kết nối `pg.Client` `LISTEN submission_updates` (tự động reconnect sau `2000ms` và tự làm mới toàn bộ stream đang theo dõi sau khi nối lại).
- **Trình tự chống race-condition trong `streamSubmissionEvents()`**:
  1. Gắn listener vào `EventEmitter` **trước** khi đọc `fetchSnapshot()` lần đầu (nếu worker update đúng lúc đang query, cờ `pendingBeforeFlush` sẽ kích hoạt đẩy ngay sau khi flush header).
  2. Chạy `fetchSnapshot()` (bao gồm kiểm tra quyền & tồn tại) **trước** khi ghi status `200` + header `text/event-stream` → lỗi `401`/`403`/`404` vẫn trả RFC 9457 JSON chuẩn.
  3. Gửi frame `event: snapshot`, các frame `event: update` (chỉ khi JSON thay đổi), `: keep-alive\n\n` mỗi `15s`, và `event: done` + đóng stream khi `status` là `COMPLETED` hoặc `JUDGE_ERROR`.

### 5.7 Xử lý ngoại lệ RFC 9457 ([`gateway/src/common/filters/rfc9457-exception.filter.ts`](../../gateway/src/common/filters/rfc9457-exception.filter.ts))
- Bắt mọi exception trên toàn ứng dụng (`HttpException`, lỗi Express `entity.parse.failed` → `400`, `entity.too.large` → `413`, lỗi không xác định → `500`).
- Luôn trả `Content-Type: application/problem+json` với `type`, `title`, `status`, `detail`, `instance` (`request.originalUrl || request.url`), và `errors[]` (nếu có).
- Khi gặp `500`: ghi đầy đủ error message & stack trace vào logger nội bộ gắn `[requestId=...]`, trả header `X-Request-Id` và cố định `detail` an toàn không lộ thông tin DB/file.
