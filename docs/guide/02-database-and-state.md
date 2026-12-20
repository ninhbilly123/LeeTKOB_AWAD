# 02. Thiết kế Dữ liệu, Migrations & Quản lý Trạng thái

> **Các file đối chiếu:** [`gateway/migrations/`](../../gateway/migrations/0001_init_pa3_schema.up.sql), [`gateway/src/persistence/migrations.ts`](../../gateway/src/persistence/migrations.ts), [`gateway/src/persistence/postgres.store.ts`](../../gateway/src/persistence/postgres.store.ts), [`gateway/src/persistence/mappers.ts`](../../gateway/src/persistence/mappers.ts), [`gateway/src/persistence/seed-demo.cli.ts`](../../gateway/src/persistence/seed-demo.cli.ts), [`gateway/src/persistence/seed-grading.cli.ts`](../../gateway/src/persistence/seed-grading.cli.ts).

---

## 1. Kiến trúc Cơ sở dữ liệu (PostgreSQL 16)

LeeTKOB sử dụng **1 database PostgreSQL 16.4** duy nhất cho toàn bộ dữ liệu nghiệp vụ, hàng đợi bất đồng bộ (`submission_jobs`), idempotency cache (`idempotency_records`), phiên đăng nhập (`refresh_tokens`), và dữ liệu quan sát (`submission_trace_spans`, `observability_logs`, `slo_alert_events`).

### 1.1 Sơ đồ Thực thể Quan hệ (ER Diagram — 20 bảng nghiệp vụ)

```mermaid
erDiagram
    users ||--o{ refresh_tokens : "has"
    users ||--o{ classes : "created_by"
    users ||--o{ class_staff : "ta_id"
    users ||--o{ class_enrollments : "student_id"
    users ||--o{ labs : "created_by"
    users ||--o{ submissions : "student_id"
    users ||--o{ idempotency_records : "actor"
    users ||--o{ grade_appeals : "student / resolver"
    users ||--o{ audit_logs : "actor_id"

    classes ||--o{ class_staff : "has TAs"
    classes ||--o{ class_enrollments : "enrolls"
    classes ||--o{ labs : "owns"

    labs ||--o{ lab_test_cases : "has"
    labs ||--o{ lab_constraints : "defines"
    labs ||--o{ lab_constraint_revisions : "audits"
    labs ||--o{ submissions : "receives"
    labs ||--o{ submission_jobs : "queues"
    labs ||--o{ model_call_logs : "tracks cost"
    labs ||--o{ audit_logs : "logs"
    labs ||--o{ observability_logs : "references"

    lab_constraints ||--o{ lab_constraint_revisions : "SET NULL on delete"
    lab_constraints ||--o{ constraint_findings : "evaluated in"

    submissions ||--o{ submission_test_results : "per-test verdicts"
    submissions ||--|| submission_jobs : "1:1 outbox job"
    submissions ||--o{ constraint_findings : "findings"
    submissions ||--o{ model_call_logs : "LLM call audit"
    submissions ||--o{ grade_appeals : "appealed"
    submissions ||--o{ submission_trace_spans : "7-span trace"
    submissions ||--o{ observability_logs : "structured logs"

    constraint_findings ||--o| grade_appeals : "0..1 appeal (UNIQUE)"

    users {
        text id PK
        text username UK "LOWER(username) unique"
        text email UK "LOWER(email) unique"
        text display_name
        text password_hash "scrypt salt:hash"
        text role "STUDENT|TA|ADMIN|OBSERVER"
        boolean is_active
        timestamptz created_at
    }

    refresh_tokens {
        text id PK
        text user_id FK
        text token_hash UK "SHA-256 hex"
        timestamptz expires_at
        timestamptz revoked_at
        text replaced_by
    }

    classes {
        text id PK
        text code UK "LOWER(code) unique"
        text name
        text term
        text invite_code UK "UPPER unique"
        text created_by FK
    }

    class_staff {
        text class_id PK,FK
        text ta_id PK,FK
    }

    class_enrollments {
        text id PK
        text class_id FK
        text student_id FK
        text status "ACTIVE|DROPPED"
        timestamptz dropped_at
    }

    labs {
        text id PK
        text class_id FK
        text title
        timestamptz opened_at
        timestamptz deadline "CHECK > opened_at"
        int cpu_time_limit_sec "1..5"
        int memory_limit_mb "64..512"
        int max_payload_bytes "65536"
        text sample_seed "HMAC-SHA256 seed"
        timestamptz published_at
    }

    lab_test_cases {
        text id PK
        text lab_id FK
        int ordinal
        boolean is_hidden
        text input
        text expected_output
    }

    lab_constraints {
        text id PK
        text lab_id FK
        text constraint_code
        text check_type "HARD_RULE|LLM"
        text constraint_text
        jsonb ban_patterns
        int deduction_centipoints "0..1000"
        int ordinal
    }

    lab_constraint_revisions {
        text id PK
        text lab_id FK
        text constraint_id FK "nullable ON DELETE SET NULL"
        text action "CREATE|UPDATE|DELETE"
        boolean is_post_open
        int previous_deduction_centipoints
        int new_deduction_centipoints
        text changed_by FK
    }

    submissions {
        text id PK
        text lab_id FK
        text student_id FK
        text code "<= 65536 bytes"
        text pipeline_status "QUEUED|JUDGING|COMPLETED|JUDGE_ERROR"
        text overall_verdict "AC|WA|TLE|MLE|RE|CE"
        boolean is_counting "partial UNIQUE per lab+student"
        uuid idempotency_key
        text checker_status "NOT_APPLICABLE|PENDING|COMPLETED"
        int manual_score_centipoints "0..1000"
        text trace_id "PA5 nullable"
        timestamptz submitted_at
    }

    submission_test_results {
        text submission_id PK,FK
        int ordinal PK
        text verdict
        int time_ms
        int memory_kb
    }

    submission_jobs {
        text id PK
        text submission_id UK,FK
        text lab_id FK
        text stage "JUDGE|CHECK"
        text status "PENDING|PROCESSING|DONE|FAILED"
        int attempts
        int max_attempts
        text locked_by
        timestamptz locked_at
        text trace_id "PA5 nullable"
        jsonb payload
    }

    idempotency_records {
        text student_id PK,FK
        uuid idempotency_key PK
        text lab_id FK
        text payload_hash
        int status_code
        jsonb response_body
        timestamptz expires_at
    }

    constraint_findings {
        text id PK
        text submission_id FK
        text lab_id FK
        text constraint_id FK
        text source "HARD_RULE|LLM"
        text verdict "pass|violation|unsure"
        text unsure_reason "7 FAQ-09 codes"
        jsonb evidence
        boolean is_sampled_pass
        text review_status "NOT_QUEUED|PENDING_REVIEW|APPROVED_VIOLATION|DISMISSED_PASS"
        text ta_decision "PASS|VIOLATION"
        int ta_deduction_centipoints
        jsonb ta_evidence
    }

    model_call_logs {
        text id PK
        text submission_id FK
        text lab_id FK
        int call_ordinal
        text request_id "non-empty when OK"
        text model
        int input_tokens
        int output_tokens
        int latency_ms
        bigint estimated_cost_micros
        text status "OK|SCHEMA_INVALID|EVIDENCE_MISMATCH|TIMEOUT|PROVIDER_ERROR"
    }

    grade_appeals {
        text id PK
        text lab_id FK
        text submission_id FK
        text finding_id UK,FK
        text student_id FK
        text status "PENDING|ACCEPTED|REJECTED"
        text ta_decision_reason
        text resolved_by FK
    }

    audit_logs {
        text id PK
        text lab_id FK
        text submission_id FK
        text actor_id FK
        text action
        jsonb before_state
        jsonb after_state
        text reason
    }

    submission_trace_spans {
        text id PK
        text submission_id FK
        text trace_id
        text service "gateway|judge-worker|checker"
        text span_name "7 span names"
        text status "OK|ERROR|SKIPPED"
        timestamptz started_at
        timestamptz ended_at
        int duration_ms
        jsonb metadata_json
    }

    observability_logs {
        text id PK
        timestamptz ts
        text level "debug|info|warn|error"
        text service "gateway|judge-worker|checker"
        text trace_id
        text request_id
        text submission_id FK
        text lab_id FK
        text event
        int duration_ms
        jsonb metadata_json
    }

    slo_alert_events {
        text id PK
        text slo_key
        text state "FIRING|RESOLVED"
        double precision measured_value
        double precision threshold_value
        text summary
        boolean webhook_delivered
        jsonb metadata_json
        timestamptz triggered_at
    }
```

---

## 2. Hệ thống Migration & Seeding

### 2.1 Chuỗi 7 Migrations (`gateway/migrations/0001..0007`)
Mỗi migration đều có đủ cặp `.up.sql` và `.down.sql`, đặt `SET lock_timeout = '2s'`, và chạy trong transaction riêng lẻ có ghi nhận vào `schema_migrations`:

| Phiên bản | Nội dung chính |
| :--- | :--- |
| **`0001_init_pa3_schema`** | Khởi tạo 16 bảng cốt lõi (`users` → `audit_logs`), centipoints, partial index `uniq_submissions_counting`, các CHECK invariants ban đầu |
| **`0002_harden_schema_and_indexes`** | Chuẩn hóa unique index không phân biệt hoa/thường (`uniq_users_username_lower`, `uniq_users_email_lower`, `uniq_classes_invite_code_upper`), thêm `dropped_at`, chuẩn hóa `check_type IN ('HARD_RULE','LLM')`, `chk_jobs_processing_lease`, `chk_findings_pass_zero_deduction`, index tối ưu cursor & cost cap |
| **`0003_add_refresh_tokens`** | Tạo bảng `refresh_tokens` và partial index `idx_refresh_tokens_user_active` |
| **`0004_harden_constraint_revisions`** | Thêm `action` (`CREATE\|UPDATE\|DELETE`) & `is_post_open`, cho phép `constraint_id` null với `ON DELETE SET NULL` để giữ lịch sử khi xóa ràng buộc, thêm `chk_constraint_revisions_faq07_deduction` |
| **`0005_add_lab_sample_seed`** | Thêm `labs.sample_seed` (NOT NULL) để lấy mẫu 10% `pass` bằng `HMAC-SHA256` |
| **`0006_add_observability_traces_and_alerts`** | Mở rộng `trace_id` (expand-only nullable) trên `submissions` & `submission_jobs`; tạo `submission_trace_spans`, `observability_logs`, `slo_alert_events` |
| **`0007_add_observer_role`** | Mở rộng `CHECK` của `users.role` thành `('STUDENT', 'TA', 'ADMIN', 'OBSERVER')` |

- **Tách biệt Migration khỏi App Startup:** `gateway/Dockerfile` chỉ chạy `node dist/main.js` (nếu thiếu migration, `assertMigrationsApplied()` sẽ ném lỗi dừng khởi động); trong Docker Compose, service `gateway-migrate` chạy `node dist/persistence/migrate.cli.js up` trước khi `gateway` và `judge-worker` khởi động.

### 2.2 Hai CLI Seeding riêng biệt
1. **`seed-demo.cli.ts` (`npm run db:seed:demo --workspace=gateway`)**:
   - Tạo 5 tài khoản PA#3 mẫu (`admin`/`admin123`, `ta1`/`ta123`, `ta2`/`ta123`, `student1`/`student123`, `student2`/`student123`) cùng `class_cs101` (`LK-24CLC1`), `class_cs102` (`LK-24CLC2`).
   - Trong `NODE_ENV=production`, từ chối chạy trừ khi đặt `ALLOW_DEMO_SEED=true`.
2. **`seed-grading.cli.ts` (`npm run db:seed:grading --workspace=gateway`)**:
   - Dành riêng cho môi trường chấm điểm PA#5: tạo 6 tài khoản mới (`marking_admin`, `marking_ta1`, `marking_ta2`, `marking_student1`, `marking_student2`, **`marking_observer`**) và 2 lớp (`PA5-CS101`, `PA5-CS102`) với mật khẩu ngẫu nhiên `Lk-<12 bytes base64url>` (hoặc từ env `MARKING_*_PASSWORD` >= 12 ký tự), xuất template `ACCESS.md` ra `stdout`.

---

## 3. Các Invariants được Ép ở Tầng Database

Hệ thống tuân thủ triết lý *"Check ở application là gợi ý, constraint trong DB mới là sự thật"*:

1. **1 bài tính điểm duy nhất cho mỗi `(lab, student)` (`FAQ-02`)**: `CREATE UNIQUE INDEX uniq_submissions_counting ON submissions (lab_id, student_id) WHERE is_counting = TRUE`.
2. **Mỗi khoản trừ chỉ khiếu nại 1 lần (`FAQ-14`)**: `grade_appeals.finding_id` là `UNIQUE`, cùng `CHECK` ràng buộc khi ở trạng thái `ACCEPTED`/`REJECTED` bắt buộc có `ta_decision_reason` không rỗng và `resolved_at`.
3. **Bằng chứng & `unsureReason` (`FAQ-09`)**:
   - `(verdict = 'unsure') = (unsure_reason IS NOT NULL)`
   - `verdict = 'violation'` bắt buộc `jsonb_array_length(evidence) >= 1`
   - `ta_decision = 'VIOLATION'` bắt buộc `jsonb_array_length(ta_evidence) >= 1`
   - `ta_decision = 'PASS'` bắt buộc `ta_deduction_centipoints = 0`
4. **Chống gian lận log LLM**: `model_call_logs` có `CHECK (status <> 'OK' OR btrim(request_id) <> '')` và partial unique index `uniq_model_call_logs_req_id`.
5. **Chống tăng mức trừ sau khi mở lab (`FAQ-07`)**: `chk_constraint_revisions_faq07_deduction` chặn mọi `INSERT` vào `lab_constraint_revisions` có `is_post_open = TRUE` mà `action = 'CREATE'` hoặc `new_deduction_centipoints > previous_deduction_centipoints`.
6. **Toàn vẹn Queue Lease**: `chk_jobs_processing_lease` bắt buộc khi `status = 'PROCESSING'` thì cả `locked_by` và `locked_at` đều khác `NULL`.

---

## 4. Đồng bộ Transaction, Locking & Dual Persistence

### 4.1 Chiến lược Transaction & Locking trong `PostgresPersistence`
- **`pg_advisory_xact_lock(hashtext(actorId))`**: Dùng trong `createClass`, `saveLab`, và `createSubmissionAtomic` để tuần tự hóa các request đồng thời từ cùng một actor — ngăn race condition tạo 2 dòng `is_counting = TRUE` hoặc lọt qua kiểm tra `Idempotency-Key`.
- **`FOR UPDATE SKIP LOCKED`**: Dùng trong `claimNextJob` (`judge/src/queue/job-store.ts`) giúp nhiều worker slot (`WORKER_CONCURRENCY = 1..8`) hoặc nhiều replica `judge-worker` lấy job song song mà không tranh chấp lock.
- **`SELECT ... FOR UPDATE`**: Dùng trong `rotateRefreshToken`, `updateLabConstraintsAtomic`, `rebalanceLabPassSample`, `reviewConstraintFinding`, `setSubmissionManualScoreAtomic`, `publishLabAtomic`, `createGradeAppeal`, `resolveGradeAppeal` để đảm bảo tính tuần tự cho các chuyển đổi trạng thái quan trọng.
- **Không bao giờ giữ DB Transaction qua lệnh chạy Docker hoặc gọi HTTP LLM**: Quá trình chấm bài luôn đi qua 3 transaction ngắn tách rời (*claim* → *exec/check ngoài tx* → *record kết quả*).

### 4.2 Kiến trúc Dual Persistence (`postgres` vs `memory`) & State Management
- **Backend**:
  - `AuthStore`, `ClassesStore`, `LabsStore`, `SubmissionStore` nhận `@Optional() PostgresPersistence`. Khi `postgres?.isEnabled()` là `true`, mọi method `*Async` gọi PostgreSQL; ngược lại sử dụng cấu trúc `Map` trong RAM (dùng cho bộ test contract/unit offline).
  - Giao diện chuyển đổi dữ liệu nằm tập trung tại [`gateway/src/persistence/mappers.ts`](../../gateway/src/persistence/mappers.ts) (`pointsToCentipoints`, `centipointsToPoints`, `usdToMicros`, `parseJsonColumn`, `toIsoString`).
  - Các chỉ số HTTP sliding-window (`HttpMetricsTracker`) và trạng thái `activeFiringSlos` hiện được giữ in-memory theo từng tiến trình Gateway (xem thêm mục Gotchas ở Tài liệu 07).
- **Frontend**:
  - Quản lý toàn bộ state bằng 3 React Context nhẹ (`ApiClientProvider`, `AuthProvider`, `RouterProvider`) và lưu phiên `AuthSession` trong `window.sessionStorage` tách key theo mode (`leetkob.session.v1.http` vs `leetkob.session.v1`).
