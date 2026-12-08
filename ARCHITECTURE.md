# LeeTKOB — Tài liệu Kiến trúc Hệ thống Toàn diện (System Architecture Guide)

> **Tài liệu dành cho:** Lập trình viên mới (Onboarding) & Kỹ sư bảo trì hệ thống **LeeTKOB** (*C++17 Lab Grading System with AST + LLM Constraint Checking*).  
> **Nguyên tắc biên soạn:** Mọi mô tả, luồng dữ liệu, biến môi trường, bảng CSDL và điểm lưu ý đều bám sát mã nguồn thực tế trong repository, kèm đường dẫn file cụ thể để đối chiếu trực tiếp.

---

## Mục lục

1. [Tổng quan hệ thống & Tech Stack](#1-tổng-quan-hệ-thống--tech-stack)
2. [Cấu trúc thư mục & Quy ước tổ chức code](#2-cấu-trúc-thư-mục--quy-ước-tổ-chức-code)
3. [Luồng khởi động & Cấu hình (Bootstrapping & Configuration)](#3-luồng-khởi-động--cấu-hình-bootstrapping--configuration)
4. [Chi tiết các luồng xử lý nghiệp vụ cốt lõi (Core Execution Flows)](#4-chi-tiết-các-luồng-xử-lý-nghiệp-vụ-cốt-lõi-core-execution-flows)
5. [Thiết kế dữ liệu & Trạng thái (Data & State Management)](#5-thiết-kế-dữ-liệu--trạng-thái-data--state-management)
6. [Xử lý ngoại lệ, Bảo mật & Tác vụ nền](#6-xử-lý-ngoại-lệ-bảo-mật--tác-vụ-nền)
7. [Hướng dẫn chạy local & Điểm cần lưu ý (Gotchas & Technical Debt)](#7-hướng-dẫn-chạy-local--điểm-cần-lưu-ý-gotchas--technical-debt)

---

## 1. Tổng quan hệ thống & Tech Stack

### 1.1 Mục tiêu nghiệp vụ

**LeeTKOB** là hệ thống nộp bài, chấm test tự động (Online Judge) cho ngôn ngữ **C++17** kết hợp **kiểm tra ràng buộc thuật toán** (*constraint checking*, ví dụ: cấm dùng `std::sort`, bắt buộc tự cài Merge Sort hoặc đệ quy) cho các môn lập trình bậc đại học.

Hệ thống xoay quanh 3 vai trò (`ADMIN`, `TA`, `STUDENT`) và tuân thủ nghiêm ngặt các quy tắc nghiệp vụ trong `docs/proposal/FAQ.md` (`FAQ-01`–`FAQ-14`) cùng **PA#3 Syllabus Rule**:

- **Phân quyền theo lớp (`FAQ-01`)**: `ADMIN` tạo lớp và gán `TA`; `TA` tạo lab, bộ test, ràng buộc và duyệt bài trong lớp mình phụ trách; `STUDENT` tham gia lớp bằng mã mời (`inviteCode`) hoặc được `TA`/`ADMIN` thêm vào.
- **Chấm test tức thời & Bài được tính (`FAQ-02`, `FAQ-03`, `FAQ-04`, `FAQ-05`)**: Trước hạn nộp (`deadline`, so sánh theo giờ server nhận request), sinh viên được nộp nhiều lần; **bài nộp cuối cùng trước hạn** (`is_counting = TRUE`) là bài duy nhất được tính điểm. Sinh viên thấy ngay kết quả tổng (`AC`/`WA`/`TLE`/`MLE`/`RE`/`CE`) và verdict từng test qua **SSE**, nhưng **không bao giờ thấy input/output của test ẩn**. Bài không đạt `AC` mặc định `0` điểm và không chạy bộ soát ràng buộc (TA có thể chấm điểm tay kèm lý do).
- **Kiểm tra ràng buộc 2 tầng + Cổng duyệt con người (Human-in-the-Loop, `FAQ-08`, `FAQ-09`, `FAQ-10`, `FAQ-11`, `FAQ-12`)**:
  - **Tầng 1 (Hard Rules)**: Ràng buộc dạng cấm dùng/gọi (`Do not use/call \`...\``) được kiểm tra tất định bằng **C++ AST (`tree-sitter`)**, **không gọi LLM**.
  - **Tầng 2 (Semantic LLM)**: Các ràng buộc ngữ nghĩa thuật toán được gửi tới LLM sau khi đã xóa toàn bộ comment và ẩn danh PII sinh viên.
  - **Nguyên tắc bất biến (Syllabus Rule)**: Mô hình LLM **không bao giờ tự chấm điểm, không tự trừ điểm, không xuất trường điểm/mức trừ**. Mọi phát hiện (`violation`, `unsure` và mẫu ngẫu nhiên **10% làm tròn lên** của `pass`) đều đi vào **hàng chờ duyệt của TA (`PENDING_REVIEW`)**. Trước khi TA bấm **Publish** cả lab, sinh viên **hoàn toàn không thấy** kết quả soát ràng buộc hay điểm cuối.
- **Sửa ràng buộc sau khi mở lab (`FAQ-07`) & Khiếu nại điểm (`FAQ-13`, `FAQ-14`)**: Sau `openedAt`, TA không được thêm ràng buộc mới hoặc tăng mức trừ; sửa ràng buộc sẽ ghi lịch sử bất biến và tự động soát lại bài `AC` đang tính. Sau khi Publish, sinh viên có **7 ngày** để khiếu nại **1 lần duy nhất** cho từng khoản trừ.

### 1.2 Tech Stack & Dịch vụ tích hợp

| Thành phần | Công nghệ / Thư viện chính | File cấu hình đối chiếu | Vai trò |
| :--- | :--- | :--- | :--- |
| **Core API Gateway** | Node.js 22 LTS (`node:22.14-alpine`), NestJS 11 (`@nestjs/common`, `@nestjs/core`, `@nestjs/platform-express`, `@nestjs/jwt`), TypeScript 5.7, `pg` 8.23, Jest, Supertest | `gateway/package.json`, `gateway/Dockerfile` | REST API (`/v1/*` & baseline), Auth JWT HS256, RBAC/Ownership, SQL Migrations, Transactional Outbox, SSE realtime, Observability & Prometheus metrics |
| **Judge Worker** | Node.js 22 LTS (`node:22.14-bookworm-slim`), TypeScript 5.7, `pg` 8.23, `docker:27.5.1-cli`, Jest | `judge/package.json`, `judge/Dockerfile` | Background queue consumer (`FOR UPDATE SKIP LOCKED`), điều phối C++17 Sandbox container, kiểm soát hạn mức LLM, gọi HTTP tới `checker` |
| **C++17 Sandbox** | `gcc:12.4.0-bookworm` (`g++ -std=c++17 -O2`), C POSIX wrapper (`sandbox-exec.c`) | `judge/sandbox/Dockerfile`, `judge/sandbox/sandbox-exec.c` | Image cô lập chuyên biên dịch và chạy code sinh viên qua stdin/stdout framing (zero host mount, non-root `65534:65534`, `--network none`) |
| **Constraint Checker** | Python 3.12 (`python:3.12-slim-bookworm`), `tree-sitter==0.27.0`, `tree-sitter-cpp==0.23.4`, stdlib `ThreadingHTTPServer` & `urllib.request`, Ruff, mypy, pytest | `checker/pyproject.toml`, `checker/requirements.txt`, `checker/Dockerfile` | Service nội bộ duy nhất giữ LLM API keys; chạy AST Hard Rules, Sanitizer, Semantic LLM Checker, Guardrails và CLI offline eval |
| **Frontend (Web SPA)** | React 18.3, Vite 5.4, TypeScript 5.6, CSS Modules, `nginxinc/nginx-unprivileged:1.27-alpine`, Vitest, Testing Library, `happy-dom` (0 thư viện UI/router/ZIP/markdown ngoài) | `web/package.json`, `web/Dockerfile`, `web/nginx.conf` | Giao diện cho Student, TA, Admin; hỗ trợ 2 chế độ `http` và `mock`; tự động refresh token và nhận SSE |
| **Database & Queue** | PostgreSQL 16 (`postgres:16.4-alpine`) | `docker-compose.yml`, `gateway/migrations/0001..0005` | Lưu trữ 17 bảng chuẩn hóa, Durable Outbox Queue (`submission_jobs`), `LISTEN`/`NOTIFY` pub/sub |
| **Proxy & Isolation** | `tecnativa/docker-socket-proxy:0.3.0`, `caddy:2.8.4-alpine` | `docker-compose.yml`, `docker-compose.prod.yml`, `deploy/Caddyfile` | Giới hạn quyền Docker API cho `judge-worker` trên mạng nội bộ `sandbox_ctrl`; tự động cấp TLS Let's Encrypt trên production |
| **3rd-Party LLM APIs** | **Anthropic Messages API** (mặc định `claude-haiku-4-5-20251001`, proxy `https://api.mwapi.dev` hoặc `https://api.anthropic.com`); fallback **Google Gemini** (`gemini-3.1-flash-lite-preview`) | `checker/src/llm_client.py`, `docker-compose.yml` | Đánh giá ràng buộc ngữ nghĩa thuật toán (forced JSON/tool schema, `temperature=0.0`, có `MODEL_OFF=1` để chạy offline 100%) |

### 1.3 Sơ đồ kiến trúc tổng thể (High-Level Architecture)

```mermaid
flowchart TB
    Browser["Trình duyệt (Student / TA / Admin)"]

    subgraph Edge["Tầng Edge & Reverse Proxy"]
        Caddy["Caddy 2.8.4 (HTTPS 80/443)\nProduction Profile"]
        Nginx["Web Container — Nginx Unprivileged (:8080)\nStatic React SPA + /api/* Reverse Proxy"]
    end

    subgraph CoreNet["Docker Network: default (Nội bộ ứng dụng)"]
        Gateway["Gateway — NestJS 11 (:3000)\nAuth, Labs, Submissions, Review, SSE, Metrics"]
        PG[("PostgreSQL 16.4\n17 bảng chuẩn hóa\n+ submission_jobs Outbox\n+ LISTEN/NOTIFY")]
        Worker["Judge Worker — Node.js 22\n(KHÔNG có LLM API Keys)"]
        Checker["Constraint Checker — Python 3.12 (:8000)\n(DUY NHẤT giữ LLM API Keys)\nAST Hard Rules + Sanitizer + LLM + Guardrails"]
    end

    subgraph SandboxCtrl["Docker Network: sandbox_ctrl (internal: true)"]
        DockerProxy["docker-socket-proxy:0.3.0 (:2375)\nChỉ cho phép CONTAINERS/POST/START/STOP/IMAGES"]
    end

    subgraph Isolated["Ephemeral Containers (--network none, non-root, read-only)"]
        CompileC["leetkob-cpp-sandbox:pa3\nsandbox-exec compile (g++ -std=c++17 -O2)"]
        RunC["leetkob-cpp-sandbox:pa3\nsandbox-exec run (1 container / 1 test)"]
    end

    LLM["3rd-Party LLM API\nAnthropic (api.mwapi.dev) / Gemini"]

    Browser -->|"HTTPS (Prod) / HTTP :8080 (Dev)"| Caddy
    Caddy -->|"HTTP + Unbuffered SSE"| Nginx
    Nginx -->|"/api/* -> gateway:3000"| Gateway
    Gateway <-->|"SQL + Transactional Outbox"| PG
    PG -.->|"NOTIFY submission_updates"| Gateway
    Gateway -.->|"SSE text/event-stream"| Browser

    PG -.->|"NOTIFY submission_jobs_ready"| Worker
    Worker <-->|"FOR UPDATE SKIP LOCKED\n+ Upsert results/findings/logs"| PG
    Worker -->|"DOCKER_HOST=tcp://docker-proxy:2375"| DockerProxy
    DockerProxy -.->|"Spawn/Inspect/Force-rm"| CompileC
    DockerProxy -.->|"Spawn/Inspect/Force-rm"| RunC
    Worker -->|"HTTP POST /check (X-Request-Id)"| Checker
    Checker -->|"HTTPS (temperature=0, tool schema)"| LLM
```

---

## 2. Cấu trúc thư mục & Quy ước tổ chức code

### 2.1 Cây thư mục Monorepo & Trách nhiệm từng thư mục

Repository sử dụng **npm workspaces** (`package.json`: `["gateway", "web", "judge"]`) kết hợp Python package độc lập (`checker/`):

```text
LeeTKOB_AWAD/
├── package.json                  # Root orchestrator scripts: lint, format:check, typecheck, test, dev:*
├── docker-compose.yml            # Full stack dev/local orchestration (postgres -> migrate -> seed -> apps)
├── docker-compose.prod.yml       # Production overlay (khóa port gateway, thêm Caddy HTTPS, log rotation)
├── .env.example                  # Mẫu biến môi trường (tuyệt đối không chứa secret thật)
├── deploy/                       # Hạ tầng production: Caddyfile, deploy.sh, .env.prod.example, README.md
├── scripts/                      # Công cụ điều phối quality gate & E2E verification
│   ├── run-check.mjs             # Chạy tuần tự 4 bước (lint/format/typecheck/test) cho cả 4 service
│   ├── verify-n1-worker.mjs      # Kiểm thử worker durability / restart idempotency
│   ├── e2e-pa3-flow.mjs          # Kiểm thử E2E luồng PA#3 đầy đủ trên môi trường thật
│   └── e2e-live-attacks.mjs      # Kiểm thử red-team live attacks
├── gateway/                      # NestJS 11 Core API Gateway
│   ├── migrations/               # 5 cặp SQL migration (.up.sql / .down.sql) từ 0001 đến 0005
│   ├── src/
│   │   ├── main.ts & configure-app.ts  # Bootstrap, CORS, /v1 alias, X-Request-Id, body parsers
│   │   ├── common/               # Config loader, CoreModule, RFC 9457 filter, Guards, Pagination
│   │   ├── persistence/          # PostgresPersistence, migrations runner, migrate/seed CLIs, mappers
│   │   ├── auth/                 # Register, Login, Refresh rotation, Logout, /auth/me, /users, scrypt
│   │   ├── classes/              # Tạo lớp, join bằng inviteCode, enroll học viên, danh sách lab lớp
│   │   ├── labs/                 # CRUD lab, ZIP test-cases parser, FAQ-07 constraint revisions
│   │   ├── submissions/          # Nộp bài, SSE events, 10% pass-sampling, TA review, publish, appeals
│   │   └── observability/        # Admin snapshot 5 chiều I4 + Prometheus text exposition /admin/metrics
│   └── test/                     # Contract tests (Supertest + in-memory) & DB hardening tests
├── judge/                        # Standalone Queue Worker & Hardened C++17 Sandbox
│   ├── sandbox/                  # Dockerfile (gcc:12.4.0) + sandbox-exec.c (POSIX wrapper zero-mount)
│   ├── attacks/                  # 11 bài C++ tấn công kiểm chứng 9 yêu cầu cô lập tối thiểu (00..09b)
│   ├── scripts/run-sandbox-suite.mjs # Chạy thực tế 11 attack submissions trong Docker sandbox
│   ├── src/
│   │   ├── main.ts & config.ts   # Bootstrap, fail-fast cấm LLM keys, file heartbeat, graceful shutdown
│   │   ├── queue/                # JudgeWorker (concurrency, lease heartbeat) & PostgresJobStore/InMemory
│   │   ├── sandbox/              # DockerSandboxRunner, ProcessSandboxRunner (dev-only), output-compare
│   │   └── checker/              # HttpCheckerClient (timeout buffer, strict response schema validation)
│   └── test/                     # Unit/hardening tests cho worker, docker-runner, cost-cap, notify
├── checker/                      # Python 3.12 Constraint Checker Service & Offline Eval CLI
│   ├── src/
│   │   ├── server.py             # ThreadingHTTPServer (GET /health, POST /check)
│   │   ├── cli.py & __main__.py  # CLI chấm tập eval (leetkob-eval & leetkob-eval-team) ra JSONL
│   │   ├── models.py             # TypedDict/Literal khớp 100% docs/contract/checker-output.md
│   │   ├── hard_rules.py         # Engine C++ AST (tree-sitter) cho ràng buộc ban-list
│   │   ├── sanitizer.py          # Xóa comment giữ số dòng, ẩn danh PII, chống XML tag injection
│   │   ├── semantic_checker.py   # Orchestrator: hard rules -> pre-guards -> per-constraint LLM + retry
│   │   ├── llm_client.py         # AnthropicHttpTransport & GeminiHttpTransport (pacing, backoff, cost)
│   │   └── guardrails.py         # Validate JSON schema, cấm trường điểm, đối chiếu dòng evidence
│   └── tests/                    # pytest suite (anti-overfit, hard rules, guardrails, schema retry, server)
├── web/                          # React 18 + Vite 5 SPA
│   ├── nginx.conf & Dockerfile   # Nginx non-root (:8080), proxy /api/*, tắt buffer cho SSE
│   └── src/
│       ├── api/                  # LeeTkobApiClient interface, HttpApiClient, MockApiClient (2559 LOC)
│       ├── auth/                 # AuthProvider, sessionStorage theo mode, single-flight token refresh
│       ├── router/               # Zero-dependency History API router + memory mode cho test
│       ├── components/           # AppHeader, CodeViewer, ProblemBanner, TaConstraintsModal, VerdictBadge
│       ├── pages/                # LoginPage, admin/*, ta/*, student/*
│       ├── types/                # TypeScript domain types (auth, lab, submission, review, observability)
│       └── utils/                # idempotency.ts, test-cases-zip.ts, safe-markdown.tsx, utf8.ts
├── docs/                         # Contract-first specs (docs/contract/), FAQ, engineering-rules, rubrics, evidence
├── leetkob-eval/                 # Bộ dữ liệu đánh giá chuẩn (bất biến, kiểm tra SHA-256 trong CI)
└── leetkob-eval-team/            # Bộ test do nhóm tự biên soạn (kth-element, stack-brackets, >=10 solutions)
```

### 2.2 Mô hình kiến trúc & Tách biệt các tầng

1. **Cấp độ hệ thống**: **Multi-Service Architecture kết hợp Event-Driven Transactional Outbox** (4 tiến trình độc lập: `web`, `gateway`, `judge-worker`, `checker` giao tiếp qua PostgreSQL 16 + HTTP nội bộ). Việc tách `judge-worker` khỏi `gateway` và tách `checker` khỏi `judge-worker` giải quyết hai bài toán kiến trúc then chốt:
   - Cô lập tải CPU/RAM khi biên dịch/chạy C++ không ảnh hưởng độ trễ API Gateway.
   - Cô lập tuyệt đối LLM API keys trong `checker` (`judge-worker` và container sandbox không bao giờ chạm tới secret).
2. **Bên trong `gateway/` (Layered + Dual Persistence Adapter)**:
   ```text
   HTTP Request
     -> Middleware (configure-app.ts: receivedAt, X-Request-Id, /v1 rewrite, body parser)
     -> Guard (JwtAuthGuard / ClassOwnershipGuard)
     -> Controller (*.controller.ts: validate Content-Type, Idempotency-Key, body fields)
     -> Service (*.service.ts: RBAC/ownership live DB check, business rules, FAQ invariants)
     -> Domain Store (*.store.ts: router giữa Postgres và In-Memory)
     -> PostgresPersistence (persistence/postgres.store.ts: SQL parameterized + tx/locks + mappers.ts)
     -> Exception Filter (Rfc9457ExceptionFilter: chuẩn hóa mọi lỗi về application/problem+json)
   ```
3. **Bên trong `judge/` (Ports & Adapters)**:
   - `JudgeWorker` (`judge/src/queue/worker.ts`) phụ thuộc vào 3 interface trừu tượng: `JobStore` (`PostgresJobStore` | `InMemoryJobStore`), `SandboxRunner` (`DockerSandboxRunner` | `ProcessSandboxRunner`), và `CheckerClient` (`HttpCheckerClient`).
4. **Bên trong `checker/` (4-Stage Deterministic-First Pipeline)**:
   - `Stage 1: Hard Rules (AST)` → `Stage 2: Sanitizer` → `Stage 3: Semantic LLM Client` → `Stage 4: Guardrails`.
5. **Bên trong `web/` (Interface-Driven API Abstraction)**:
   - Mọi màn hình chỉ gọi `useApiClient()` qua interface `LeeTkobApiClient` (`web/src/api/client.interface.ts`), cho phép chuyển đổi mượt giữa `HttpApiClient` (gọi backend thật) và `MockApiClient` (demo/test offline không cần backend).

### 2.3 Design Patterns & Conventions xuyên suốt

- **Contract-First (`docs/contract/`)**: Mọi API HTTP và payload nội bộ đều có đặc tả chuẩn trong `docs/contract/` (`auth-and-labs.md`, `post-submissions.md`, `reviews-and-results.md`, `queue-and-judge.md`, `checker-output.md`, `observability-and-metrics.md`), kèm bộ contract tests tương ứng ở `gateway/test/*.contract.spec.ts`.
- **Dual Path Versioning**: Mọi endpoint của Gateway hoạt động tương đương ở cả đường dẫn gốc (`/classes`) và tiền tố `/v1` (`/v1/classes`) nhờ rewrite middleware trong `gateway/src/configure-app.ts:74-76` (giữ nguyên `request.originalUrl` cho trường `instance` của RFC 9457).
- **Hand-written Validation & RFC 9457**: Gateway không dùng `class-validator`/`ValidationPipe`; mọi đầu vào được validate bằng hàm tường minh và ném `problemException()` (`gateway/src/common/http-problems.ts`) để gom đủ danh sách lỗi nhiều trường (`errors: [{ field, message }]`) theo chuẩn `application/problem+json`.
- **Integer Financial/Score Accounting**: Điểm và mức trừ `[0, 10]` lưu trong PostgreSQL dưới dạng số nguyên **centipoints** `[0, 1000]` (`gateway/src/persistence/mappers.ts`); chi phí USD lưu dạng `BIGINT` **microdollars** (`estimated_cost_micros`) để tránh sai số dấu phẩy động.
- **Keyset Cursor Pagination**: Các danh sách có phân trang dùng Base64URL cursor chứa `(scope, timestamp, id[, secondaryKey])` và truy vấn tuple `(created_at, id) < ($t, $id)` (`gateway/src/common/pagination.ts`), tuyệt đối không dùng `OFFSET`.
- **Opaque Prefixed IDs**: Mọi khóa chính là chuỗi có tiền tố dễ nhận diện: `usr_`, `std_`, `class_`, `lab_`, `tc_`, `con_`, `sub_`, `job_`, `fnd_`, `mcl_`, `apl_`, `aud_`, `rt_`.
- **Structured JSON Logging & Trace Propagation**: Gateway phát `X-Request-Id` trên mọi response và ghi log JSON 1 dòng ra `stdout`; `judge-worker` truyền `X-Request-Id: job:<jobId>:sub:<submissionId>` sang `checker`, và `checker/src/server.py` ghi log JSON ra `stderr` (không bao giờ log prompt hay secret).

---

## 3. Luồng khởi động & Cấu hình (Bootstrapping & Configuration)

### 3.1 Thứ tự khởi động toàn hệ thống (Docker Compose)

Trong `docker-compose.yml` và `docker-compose.prod.yml`, hệ thống áp dụng nguyên tắc **tách biệt migration khỏi app startup** (không chạy migration ngầm bên trong tiến trình web server):

```mermaid
flowchart LR
    PG["1. postgres:16.4-alpine\nhealthcheck: pg_isready"]
    MIG["2. gateway-migrate (one-shot)\nnode dist/persistence/migrate.cli.js up"]
    SEED["3. gateway-seed (one-shot)\nChỉ chạy khi ALLOW_DEMO_SEED=true"]
    DP["docker-proxy:0.3.0\nMạng sandbox_ctrl"]
    CHK["checker (:8000)\npython -m src.server\nhealthcheck: GET /health"]
    GW["4. gateway (:3000)\nassertMigrationsApplied()\nhealthcheck: GET /health"]
    JW["4. judge-worker\nLISTEN + Poll\nhealthcheck: /tmp/judge-worker.healthy"]
    WEB["5. web — Nginx (:8080)\nhealthcheck: GET /healthz"]
    CAD["6. caddy (:80/:443)\nChỉ bật khi --profile https"]

    PG -->|"service_healthy"| MIG
    MIG -->|"service_completed_successfully"| SEED
    SEED -->|"service_completed_successfully"| GW
    MIG -->|"service_completed_successfully"| JW
    CHK -->|"service_healthy"| JW
    DP -->|"service_started"| JW
    GW -->|"service_healthy"| WEB
    WEB -->|"service_healthy"| CAD
```

> **Lưu ý quan trọng:** Image `leetkob-cpp-sandbox:pa3` nằm dưới profile `build-only` (`cpp-sandbox` trong `docker-compose.yml:162-168`), nên **bắt buộc phải build trước** bằng `docker compose --profile build-only build cpp-sandbox` trước khi `judge-worker` chấm bài.

### 3.2 Chi tiết Bootstrapping từng Service

1. **`gateway/` (`gateway/src/main.ts`, `core.module.ts`, `configure-app.ts`)**:
   - `loadLocalEnv()` nạp `.env` hoặc `gateway/.env` bằng API native `process.loadEnvFile()` của Node 22.
   - `NestFactory.create(AppModule, { bodyParser: false })` tắt body parser mặc định để đăng ký parser tùy biến.
   - `CoreModule` (`@Global()`) khởi tạo:
     - `loadGatewayConfig()` (`gateway/src/common/config.ts`): fail-fast nếu `PERSISTENCE_MODE=memory` trong `NODE_ENV=production`, hoặc thiếu/sai định dạng `DATABASE_URL`. (Trong Jest/`NODE_ENV=test`, tự động ép `persistenceMode = 'memory'`).
     - `jwtVerificationSecret()` (`gateway/src/common/auth.constants.ts`): fail-fast nếu thiếu `JWT_SECRET` hoặc độ dài `< 32` UTF-8 bytes.
     - `PostgresPersistence.onModuleInit()`: kiểm tra `SELECT 1` và gọi `assertMigrationsApplied(pool)` (`gateway/src/persistence/migrations.ts`) — từ chối khởi động nếu DB chưa migrate.
     - `SubmissionEventsService.onModuleInit()`: mở 1 kết nối `pg.Client` chuyên dụng thực hiện `LISTEN submission_updates`.
   - `app.enableShutdownHooks()` đảm bảo khi nhận `SIGTERM`/`SIGINT`, Gateway đóng toàn bộ SSE streams, ngắt `listenClient` và gọi `pool.end()`.
   - `configureApplication(app)` gắn CORS, middleware gán `request.receivedAt` + `X-Request-Id` + JSON access log + rewrite `/v1/*`, body parser JSON (`512kb`) và raw ZIP (`2100kb`).
   - Lắng nghe cổng `PORT` (mặc định `3000`).

2. **`judge/` (`judge/src/main.ts`, `judge/src/config.ts`)**:
   - `loadLocalEnv()` chỉ đọc **allowlist 21 khóa** (`ALLOWED_LOCAL_ENV_KEYS`) từ `.env` / `../.env` — tự động lọc bỏ mọi LLM key khi chạy local.
   - `loadWorkerConfig()` thực thi 2 chốt chặn bảo mật **fail-fast**:
     - Ném `Security violation` nếu `process.env` chứa bất kỳ khóa nào trong `ANTHROPIC_API_KEY`, `LLM_API_KEY`, `GEMINI_API_KEY`, `MODEL_API_KEY`, `GOOGLE_API_KEY`.
     - Ném `Security violation` nếu `NODE_ENV === 'production'` mà `SANDBOX_MODE !== 'docker'`.
   - Khởi tạo `PostgresJobStore`, `DockerSandboxRunner` (hoặc `ProcessSandboxRunner` khi dev), `HttpCheckerClient` và `JudgeWorker`.
   - `worker.start()`: mở `LISTEN submission_jobs_ready`, chạy `requeueStaleJobs()` ngay lúc boot, khởi chạy polling timer (`1000ms`) và stale sweeper (`30000ms`).
   - Heartbeat healthcheck: mỗi `15s` kiểm tra `worker.isRunning()` và `SELECT 1` tới Postgres; nếu khỏe mạnh mới ghi timestamp hiện tại vào `/tmp/judge-worker.healthy` (Dockerfile `HEALTHCHECK` yêu cầu file mới hơn `45s`).
   - Nhận `SIGTERM`/`SIGINT` → xóa file health → `worker.stop()` (chờ toàn bộ active slots hoàn tất qua `Promise.allSettled`) → `jobStore.close()` → `process.exit(0)`.

3. **`checker/` (`checker/src/server.py`, `checker/src/cli.py`, `checker/src/__main__.py`)**:
   - **Dockerfile default entrypoint**: `python -m src` (`__main__.py` → `cli.py`) phục vụ chạy batch eval offline/held-out.
   - **Compose runtime override**: `python -m src.server` chạy `CheckerHttpServer(ThreadingHTTPServer)` trên `CHECKER_HOST:CHECKER_PORT` (`0.0.0.0:8000`).
   - Khởi tạo lười (lazy + `threading.Lock`) một `LlmTransport` dùng chung toàn server để duy trì bộ đếm giãn cách request (`CHECKER_MIN_INTERVAL_MS`).
   - Bắt `SIGTERM`/`SIGINT` và gọi `server.shutdown()` trên một daemon thread riêng để tránh deadlock với vòng lặp `serve_forever()`.

4. **`web/` (`web/src/main.tsx`, `web/src/App.tsx`, `web/src/api/client-context.tsx`)**:
   - `main.tsx` nạp `tokens.css`, `base.css` và mount `<App />`.
   - `ApiClientProvider` đọc `import.meta.env.VITE_API_MODE` (biên dịch tĩnh lúc build Vite): `'http'` dùng `HttpApiClient(VITE_API_BASE_URL || '/api')`, mặc định `'mock'` dùng `MockApiClient()`.
   - `AuthProvider` khôi phục phiên từ `sessionStorage`, đăng ký `tokenRefreshHandler` vào `HttpApiClient`, và xác thực lại phiên bằng `/auth/refresh` (nếu sắp hết hạn <30s) hoặc `/auth/me`.

### 3.3 Bảng tổng hợp biến môi trường quan trọng

| Biến môi trường | Service sử dụng | Bắt buộc / Mặc định | Tác dụng & Ràng buộc validate |
| :--- | :--- | :--- | :--- |
| `NODE_ENV` | `gateway`, `judge` | Mặc định `development` (`production` trong Docker) | Khi `production`: cấm `PERSISTENCE_MODE=memory`, cấm `SANDBOX_MODE=process`, tắt wildcard CORS, chặn demo seed trừ khi có `ALLOW_DEMO_SEED=true` |
| `PORT` | `gateway` | Mặc định `3000` | Cổng HTTP của Gateway (`1..65535`) |
| `JWT_SECRET` | `gateway` | **Bắt buộc** (không có default) | Khóa ký JWT `HS256`, bắt buộc `>= 32` UTF-8 bytes |
| `CORS_ORIGINS` | `gateway` | Bắt buộc ở prod (`docker-compose.prod.yml`) | Danh sách origin được phép gọi API, phân tách dấu phẩy |
| `PERSISTENCE_MODE` | `gateway` | Mặc định `postgres` (ép `memory` trong Jest) | `'postgres'` hoặc `'memory'` (bị cấm ở `production`) |
| `ALLOW_DEMO_SEED` | `gateway-seed` | Mặc định `false` | Chỉ chạy `seed-demo.cli.js` (5 tài khoản & 2 lớp mẫu) khi bằng `'true'` |
| `DATABASE_URL` | `gateway`, `judge` | **Bắt buộc** ở mode `postgres` | Chuỗi kết nối PostgreSQL (`postgres://` hoặc `postgresql://`) |
| `DB_POOL_MAX` | `gateway`, `judge` | `15` (gateway) / `10` (judge) | Số kết nối tối đa trong `pg.Pool` |
| `DB_CONNECT_TIMEOUT_MS` / `DB_IDLE_TIMEOUT_MS` / `DB_STATEMENT_TIMEOUT_MS` | `gateway` | `5000` / `30000` / `10000` ms | Timeout kết nối, idle và statement timeout của PostgreSQL |
| `LOG_HTTP_REQUESTS` | `gateway` | Tùy chọn | Đặt `'true'` để bật structured HTTP access log ngay cả trong môi trường test |
| `SANDBOX_MODE` | `judge` | Mặc định `docker` | `'docker'` (bắt buộc ở prod) hoặc `'process'` (chỉ dev/test, không cô lập) |
| `SANDBOX_IMAGE` | `judge` | `leetkob-cpp-sandbox:pa3` | Tên Docker image dùng để biên dịch & chạy C++17 |
| `DOCKER_HOST` | `judge` | `tcp://docker-proxy:2375` (Compose) | Endpoint Docker API qua proxy hạn chế quyền |
| `WORKER_CONCURRENCY` | `judge` | `1` (code) / `2` (Compose), tối đa `8` | Số slot chạy song song trong `JudgeWorker` |
| `WORKER_POLL_INTERVAL_MS` | `judge` | `1000` ms | Chu kỳ fallback polling khi không có `NOTIFY` |
| `STALE_JOB_AFTER_SEC` / `STALE_SWEEP_INTERVAL_MS` | `judge` | `120` s / `30000` ms | Ngưỡng thu hồi lease job bị treo & chu kỳ quét |
| `JOB_RETRY_BACKOFF_SEC` | `judge` | `5` s | Thời gian chờ trước khi thử lại job lỗi tạm thời |
| `COMPILE_TIMEOUT_MS` | `judge` | `10000` ms | Thời gian wall-clock tối đa cho bước biên dịch C++ |
| `HEALTH_FILE_PATH` | `judge` | `/tmp/judge-worker.healthy` | File ghi epoch ms heartbeat cho Docker `HEALTHCHECK` |
| `CHECKER_URL` / `CHECKER_TIMEOUT_MS` | `judge` | `http://checker:8000` / `35000` ms (`45000` prod) | URL nội bộ & timeout HTTP khi worker gọi `POST /check` |
| `MAX_LLM_CALLS_PER_LAB` | `gateway`, `judge` | `200` (`25` trên `judge-worker` prod) | Trần số lần gọi LLM cho mỗi lab (`E3`) |
| `MAX_LLM_COST_USD_PER_LAB` / `MAX_LLM_COST_USD_TOTAL` | `gateway`, `judge` | `2.0` / `100.0` USD | Trần chi phí ước tính theo lab và toàn hệ thống (`E3`, `I1`) |
| `CHECKER_HOST` / `CHECKER_PORT` | `checker` | `0.0.0.0` / `8000` | Địa chỉ lắng nghe của HTTP server `checker/src/server.py` |
| `MODEL_OFF` | `checker` | `0` (tắt) | Đặt `1`/`true`/`yes` để chạy offline 100%: chỉ chạy AST Hard Rules, semantic trả `unsure(MODEL_OFF)` |
| `LLM_PROVIDER` | `checker` | Tự nhận diện (mặc định `anthropic`) | `'anthropic'` (`claude`) hoặc `'gemini'` |
| `ANTHROPIC_API_KEY` / `LLM_API_KEY` | `checker` (chỉ container này!) | Bắt buộc ở prod khi `MODEL_OFF=0` | API key cho Anthropic / proxy |
| `ANTHROPIC_BASE_URL` / `LLM_BASE_URL` | `checker` | `https://api.anthropic.com` (`https://api.mwapi.dev` trong Compose) | Base URL được chuẩn hóa thành `.../v1/messages` |
| `ANTHROPIC_MODEL` / `GEMINI_MODEL` / `LLM_MODEL` | `checker` | `claude-haiku-4-5-20251001` / `gemini-3.1-flash-lite-preview` | Model ID (`LLM_MODEL` có độ ưu tiên cao nhất trong env) |
| `GEMINI_API_KEY` / `GEMINI_API_BASE_URL` | `checker` | Tùy chọn / `https://generativelanguage.googleapis.com/v1beta` | Fallback provider Google Gemini |
| `CHECKER_MIN_INTERVAL_MS` | `checker` | `300` ms (Anthropic) / `3000` ms (Gemini) | Giãn cách tối thiểu giữa các request LLM (thread-safe pacing) |
| `VITE_API_MODE` / `VITE_API_BASE_URL` | `web` (build-time) | `mock` / `/api` (`http` trong Docker build) | Chuyển giữa `MockApiClient` và `HttpApiClient` (tuyệt đối không lưu secret trong `VITE_*`) |
| `VITE_GATEWAY_PROXY_TARGET` / `VITE_SHOW_DEMO_ACCOUNTS` | `web` | `http://localhost:3000` / `false` | Target proxy của Vite dev server; bật/tắt nút đăng nhập nhanh demo ở LoginPage |
| `PUBLIC_DOMAIN` | `caddy` (prod) | Bắt buộc với `--profile https` | Tên miền cấp chứng chỉ TLS tự động (hỗ trợ cả `sslip.io`) |

---

## 4. Chi tiết các luồng xử lý nghiệp vụ cốt lõi (Core Execution Flows)

### 4.1 Luồng Xác thực, Refresh Token Rotation & Kiểm soát Quyền (AuthN/AuthZ)

- **Entry points (`gateway/src/auth/auth.controller.ts`)**: `POST /auth/register`, `POST /auth/login`, `POST /auth/refresh`, `POST /auth/logout`, `GET /auth/me`.
- **Cơ chế xử lý**:
  1. Mật khẩu được băm bằng `node:crypto` `scryptSync(password, saltHex, 64)` (16-byte random salt, lưu dạng `${saltHex}:${derivedHex}`) và so sánh bằng `timingSafeEqual()` (`gateway/src/auth/password.util.ts`).
  2. Đăng nhập/đăng ký cấp cặp token `HS256` ký bằng `JWT_SECRET`:
     - **Access Token** (`typ: 'access'`, TTL `3600s`): `{ sub, role, classIds, typ: 'access' }`.
     - **Refresh Token** (`typ: 'refresh'`, TTL `7 ngày`): `{ sub, jti: 'rt_<uuid>', typ: 'refresh' }`. Chỉ **SHA-256 hash** của refresh token được lưu trong bảng `refresh_tokens`.
  3. **Rotation & Reuse Detection (`AuthService.refresh`, `PostgresPersistence.rotateRefreshToken`)**: Khóa hàng `refresh_tokens` bằng `SELECT ... FOR UPDATE`. Nếu token hợp lệ → đánh dấu `revoked_at`, `replaced_by` và chèn bản ghi token mới trong cùng transaction. Nếu phát hiện token **đã bị thu hồi trước đó** (`revoked_at IS NOT NULL`) → thu hồi **toàn bộ** refresh token đang hoạt động của user đó (`REUSED` → trả `401`) để chặn chiếm đoạt phiên.
  4. **Frontend Single-Flight Refresh (`web/src/api/http-client.ts`, `web/src/auth/auth-context.tsx`)**: Khi có nhiều request cùng gặp `401`, `refreshPromiseRef` đảm bảo chỉ gửi đúng **1** request `POST /auth/refresh`, sau đó các request còn lại tự động retry 1 lần với `accessToken` mới.
  5. **Bảo vệ chống IDOR & Stale Claims**: `JwtAuthGuard` (`gateway/src/common/guards/jwt-auth.guard.ts`) xác thực chữ ký HS256 và chặn token `typ === 'refresh'`. Các thao tác nhạy cảm (`ClassOwnershipGuard`, `ClassesService`, `LabsService`, `SubmissionsService`) luôn truy vấn **quyền lớp trực tiếp từ DB** (`activeClassesAsync` / `taClassesAsync`), không tin mù vào `classIds` trong JWT.

```mermaid
sequenceDiagram
    autonumber
    participant Web as Web (AuthProvider + HttpApiClient)
    participant GW as Gateway (AuthController / AuthService)
    participant PG as PostgreSQL (users, refresh_tokens)

    Web->>GW: POST /api/auth/login {username/email, password}
    GW->>PG: SELECT user (LOWER(username/email))
    GW->>GW: verifyPassword() [scrypt + timingSafeEqual]
    GW->>PG: INSERT refresh_tokens (SHA-256 token_hash, expires_at +7d)
    GW-->>Web: 200 {accessToken (1h), refreshToken (7d), user}
    Web->>Web: Lưu vào sessionStorage["leetkob.session.v1.http"]

    Note over Web,GW: Access token hết hạn khi gọi API bất kỳ
    Web->>GW: GET /api/labs/:labId (Bearer expired_access)
    GW-->>Web: 401 RFC 9457 (unauthorized)
    Web->>Web: Single-flight lock (refreshPromiseRef)
    Web->>GW: POST /api/auth/refresh {refreshToken}
    GW->>GW: Verify JWT HS256 & typ === "refresh"
    GW->>PG: BEGIN -> SELECT refresh_tokens FOR UPDATE (by token_hash)
    alt Token đã bị revoked trước đó (Reuse Attack)
        GW->>PG: UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 -> COMMIT
        GW-->>Web: 401 Unauthorized (ép đăng nhập lại toàn bộ phiên)
    else Token hợp lệ & còn hạn
        GW->>PG: UPDATE old SET revoked_at, replaced_by + INSERT new token_hash -> COMMIT
        GW-->>Web: 200 {newAccessToken, newRefreshToken, user}
        Web->>GW: Retry GET /api/labs/:labId (Bearer newAccessToken)
        GW-->>Web: 200 OK
    end
```

---

### 4.2 Luồng Quản lý Lab, Upload Test Cases ZIP & Sửa Ràng buộc (`FAQ-07`)

- **Entry points (`gateway/src/classes/classes.controller.ts`, `gateway/src/labs/labs.controller.ts`)**:
  - `POST /labs/test-cases/parse-zip` (`TA`/`ADMIN`, `Content-Type: application/zip`)
  - `POST /classes/:classId/labs` & `POST /labs` (`TA` thuộc `class_staff`, hỗ trợ `Idempotency-Key`)
  - `PATCH /labs/:labId/constraints` (`TA` thuộc lớp hoặc `ADMIN`)
  - `GET /labs/:labId/constraints/revisions` (mọi vai trò có quyền đọc lab)
- **Các bước xử lý chính**:
  1. **Parse ZIP Test Cases (`gateway/src/labs/test-cases-zip.util.ts`)**: Tự phân tích cấu trúc ZIP bằng `node:zlib` (`inflateRawSync`, `crc32`) không cần thư viện ngoài. Chặn Zip-Slip (`..`, đường dẫn tuyệt đối, symlink POSIX), nén lồng/ZIP64/mã hóa, vượt ngưỡng 2 MiB file nén / 128 KiB mỗi entry / 384 KiB tổng giải nén / tỉ lệ nén >100× (Zip Bomb), tối đa 50 cặp test. Tự động ghép `.in` với `.out`/`.ans`, phân loại tên chứa `sample`/`example` thành Sample test (`isHidden = false`).
  2. **Tạo Lab (`LabsService.createLab`, `PostgresPersistence.saveLab`)**: Kiểm tra `openedAt < deadline`, `cpuTimeLimitSec` (`1..5`), `memoryLimitMb` (`64..512`), cố định `maxPayloadSize = 65536`. Trong Postgres, dùng `pg_advisory_xact_lock(hashtext(actorId))` cho `Idempotency-Key`, sinh `sample_seed` ngẫu nhiên (`generateLabSampleSeed()`), phân loại `check_type` (`HARD_RULE` vs `LLM`) và trích `ban_patterns` từ text ràng buộc (`constraint-metadata.util.ts`).
  3. **Sửa Ràng buộc theo `FAQ-07` (`computeConstraintRevisionPlan`, `PostgresPersistence.updateLabConstraintsAtomic`)**:
     - Khóa `labs` và `lab_constraints` bằng `FOR UPDATE`.
     - **Đã Publish**: từ chối ngay (`409 lab-already-published`).
     - **Trước `openedAt` (`isPostOpen = false`)**: cho phép thêm/sửa/xóa tự do.
     - **Sau `openedAt` (`isPostOpen = true`)**: chặn thêm mới (`409 constraint-add-forbidden-after-open`) và chặn tăng mức trừ (`409 constraint-deduction-increase-forbidden`); chỉ cho phép sửa câu chữ, giảm mức trừ hoặc xóa ràng buộc. (Ràng buộc này còn được bảo vệ ở tầng DB bằng `CHECK chk_constraint_revisions_faq07_deduction`).
     - Ghi lịch sử vào `lab_constraint_revisions` (giữ nguyên khi xóa nhờ `ON DELETE SET NULL (constraint_id)`) và `audit_logs`.
     - Nếu có ràng buộc bị thay đổi text/code/type: đồng bộ lại `submission_jobs.payload.constraints` cho các job đang chờ, xóa các `constraint_findings` cũ của ràng buộc bị sửa, và **đưa lại toàn bộ bài `AC` đang tính (`is_counting = TRUE`) vào hàng đợi `stage = 'CHECK', status = 'PENDING'`** kèm `pg_notify('submission_jobs_ready', subId)`.

```mermaid
sequenceDiagram
    autonumber
    participant TA as Web (TaConstraintsModal)
    participant GW as Gateway (LabsController / LabsService)
    participant PG as PostgreSQL (labs, lab_constraints, revisions, submission_jobs)

    TA->>GW: PATCH /api/labs/:labId/constraints {constraints[], reason}
    GW->>GW: JwtAuthGuard + kiểm tra TA thuộc class_staff (hoặc ADMIN)
    GW->>PG: BEGIN -> SELECT labs FOR UPDATE + SELECT lab_constraints FOR UPDATE
    GW->>GW: computeConstraintRevisionPlan() kiểm tra FAQ-07
    alt Đã Publish hoặc thêm mới / tăng mức trừ sau openedAt
        GW->>PG: ROLLBACK
        GW-->>TA: 409 RFC 9457 (lab-already-published / constraint-*-forbidden)
    else Hợp lệ
        GW->>PG: Shift ordinals (+100000), UPDATE/DELETE/INSERT lab_constraints
        GW->>PG: INSERT lab_constraint_revisions + INSERT audit_logs
        GW->>PG: UPDATE labs SET constraints_updated_at = NOW()
        opt Có ràng buộc bị sửa đổi nội dung
            GW->>PG: DELETE stale constraint_findings cho constraint đã sửa
            GW->>PG: UPDATE submissions (checker_status='PENDING') & submission_jobs (stage='CHECK', status='PENDING')
            GW->>PG: SELECT pg_notify('submission_jobs_ready', sub_id)
        end
        GW->>PG: COMMIT
        GW-->>TA: 200 {lab, revisionsAdded, recheckQueuedCount}
    end
```

---

### 4.3 Luồng Nộp bài C++17 → Durable Outbox → Judge Sandbox → Constraint Checker → SSE

Đây là **luồng cốt lõi quan trọng nhất** của hệ thống, kết nối xuyên suốt cả 4 service (`web` → `gateway` → `postgres` → `judge-worker` → `cpp-sandbox` → `checker` → `postgres` → `gateway` → `web`).

- **Entry points**:
  - `POST /labs/:labId/submissions` (`gateway/src/submissions/submissions.controller.ts`)
  - `GET /labs/:labId/submissions/:submissionId/events` (SSE stream)
  - `JudgeWorker.processOnce()` (`judge/src/queue/worker.ts`)
  - `POST /check` (`checker/src/server.py`)
- **Phân tích chi tiết 4 giai đoạn**:
  1. **Giai đoạn 1 — Nhận bài & Transactional Outbox (Gateway)**:
     - Middleware chụp `request.receivedAt = Date.now()` **trước khi** parse JSON (`FAQ-03`).
     - `ClassOwnershipGuard` xác thực JWT, yêu cầu `role === 'STUDENT'`, kiểm tra sinh viên có `ACTIVE` enrollment trong lớp của lab (`403` nếu không).
     - Controller kiểm tra `Content-Type: application/json` (`415`), header `Idempotency-Key` đúng định dạng UUID v4 (`400`), `code` không rỗng và `<= 65,536` UTF-8 bytes (`400`, `FAQ-05`).
     - `PostgresPersistence.createSubmissionAtomic()` mở **1 transaction duy nhất**:
       - Xin khóa `pg_advisory_xact_lock(hashtext(studentId))` để tuần tự hóa đồng thời của cùng sinh viên.
       - Tra cứu `idempotency_records (student_id, idempotency_key)`: nếu còn hạn & trùng `sha256({ labId, code })` → trả lại kết quả `201` cũ (replay an toàn kể cả sau deadline); nếu khác payload/lab → `409 idempotency-conflict`.
       - Kiểm tra lab tồn tại (`404`), `receivedAt >= openedAt` (`409 lab-not-open`) và `receivedAt < deadline` (`409 deadline-passed`).
       - Đánh dấu bài cũ của `(lab_id, student_id)` thành `is_counting = FALSE` (`FAQ-02`).
       - Chèn đồng bộ: `submissions` (`QUEUED`, `is_counting = TRUE`), `submission_jobs` (`stage = 'JUDGE'`, `status = 'PENDING'`, kèm snapshot `limits`, `testCases`, `constraints`, `studentIdentifiers`), `idempotency_records` (TTL 24h), và gọi `pg_notify('submission_jobs_ready', job.id)` trước `COMMIT`.
  2. **Giai đoạn 2 — Chấm C++17 trong Sandbox cô lập (Judge Worker — Stage `JUDGE`)**:
     - `JudgeWorker` thức dậy ngay nhờ `LISTEN submission_jobs_ready` (hoặc fallback poll mỗi 1s).
     - Transaction ngắn #1 (`claimNextJob`): `SELECT ... FOR UPDATE SKIP LOCKED LIMIT 1`, gán `status = 'PROCESSING'`, `locked_by = workerId`, cập nhật `submissions.pipeline_status = 'JUDGING'`, phát `pg_notify('submission_updates', submissionId)` và `COMMIT` (không giữ kết nối DB trong lúc chạy Docker!).
     - Khởi động `startLeaseHeartbeat(jobId)` (gia hạn `locked_at` mỗi ~40s).
     - `DockerSandboxRunner.evaluate(job)` (`judge/src/sandbox/docker-runner.ts`):
       - **Bước Compile**: Spawn container `leetkob-cmp-*` từ image `leetkob-cpp-sandbox:pa3` (`--network none --read-only --user 65534:65534 --cap-drop ALL --memory 512m --memory-swap 512m --pids-limit 64`). Nạp mã nguồn C++ qua `stdin` tới `sandbox-exec compile` (`g++ -std=c++17 -O2`, `RLIMIT_CPU=10s`, wall-timeout `10s`) và thu lại file thực thi ELF qua `stdout`. Lỗi Docker daemon (`exit 125`) ném lỗi hạ tầng để retry; lỗi biên dịch trả `CE` đã xóa đường dẫn nội bộ.
       - **Bước Run từng test**: Với mỗi test case, spawn 1 container sạch `leetkob-run-*` (`--memory <M>m --memory-swap <M>m --pids-limit 16`), truyền frame `<binary_len>\n<ELF><test_input>` qua `stdin` cho `sandbox-exec run <cpu_sec> <output_limit>`. `sandbox-exec` chuyển `stderr` code sinh viên vào `/dev/null`, đo `wait4` `rusage` (`cpu_ms`, `wall_ms`, `max_rss_kb`), thu hồi toàn bộ tiến trình con mồ côi. So sánh stdout bằng `normalizeOutput()` (bỏ khoảng trắng cuối dòng và dòng trống cuối file).
     - Transaction ngắn #2 (`recordJudgeResult`, kiểm tra `locked_by = workerId`): ghi `submissions`, upsert `submission_test_results` (chỉ verdict + time + memory, **không lưu I/O**).
       - Nếu **tất cả test `AC`**: giữ nguyên dòng `submission_jobs`, chuyển tại chỗ sang `stage = 'CHECK'`, `status = 'PENDING'`, `attempts = 0`, và phát `pg_notify('submission_jobs_ready', submissionId)`.
       - Nếu **không `AC`**: đánh dấu `submission_jobs.status = 'DONE'`, `checker_status = 'NOT_APPLICABLE'`, chạy `rebalanceLabPassSample()`.
       - Phát `pg_notify('submission_updates', submissionId)` → Gateway đẩy ngay sự kiện `update` + `done` qua SSE về trình duyệt sinh viên.
  3. **Giai đoạn 3 — Soát ràng buộc 2 tầng (Judge Worker Stage `CHECK` → Python Checker)**:
     - Worker claim job `stage = 'CHECK'`, kiểm tra 3 ngưỡng chi phí trên `model_call_logs` (`MAX_LLM_CALLS_PER_LAB`, `MAX_LLM_COST_USD_PER_LAB`, `MAX_LLM_COST_USD_TOTAL`) để tính cờ `costCapExceeded`.
     - `HttpCheckerClient.check()` gọi `POST http://checker:8000/check` với header `X-Request-Id: job:<jobId>:sub:<submissionId>` và truyền `timeoutSeconds` nhỏ hơn `CHECKER_TIMEOUT_MS` 3 giây để checker kịp trả `callLogs` trước khi HTTP abort.
     - Bên trong `checker/src/semantic_checker.py:check_submission()`:
       - **Stage 1 (`hard_rules.py`)**: Các ràng buộc bắt đầu bằng `Do not use/call` kèm token trong backticks `` `...` `` được phân tích bằng **C++ AST (`tree-sitter`)** (bỏ qua comment/string, theo dõi `#include`, alias namespace, `using`, mở rộng macro tối đa 5 tầng, kiểm tra ngoại lệ `<algorithm>` chỉ dùng `std::swap`). Nếu tất cả ràng buộc đều là hard rule → **trả kết quả ngay, không gọi LLM**.
       - **Stage 2 (`sanitizer.py`)**: Dùng `tree-sitter` thay toàn bộ nội dung comment bằng dấu cách (bảo toàn 100% số dòng 1-based), ẩn danh `studentIdentifiers` thành `[REDACTED]` (bảo vệ 47 từ khóa C++), vô hiệu hóa thẻ XML giả mạo (`</submission_code>` → `[TAG_REDACTED]`).
       - **Stage 3 (`llm_client.py`)**: Nếu `MODEL_OFF=1` → trả `unsure(MODEL_OFF)`; nếu `costCapExceeded=True` → trả `unsure(COST_CAP_EXCEEDED)`. Ngược lại, đánh giá **từng ràng buộc ngữ nghĩa độc lập** (`single_batch = [constraint]`) để tránh nhiễu chéo, dùng `temperature=0.0`, Anthropic forced tool `submit_constraint_verdicts` (hoặc Gemini `responseMimeType: application/json`), giãn cách thread-safe (`CHECKER_MIN_INTERVAL_MS`), retry tối đa 4 lần cho lỗi tạm thời (`429`/`5xx`) và tối đa 1 lần schema repair retry khi gặp `SCHEMA_INVALID`.
       - **Stage 4 (`guardrails.py`)**: Kiểm tra JSON thuần, từ chối mọi khóa chấm điểm (`_FORBIDDEN_MARK_KEYS`), yêu cầu `violation` có `>= 1` dòng bằng chứng, đối chiếu từng `{line, text}` với dòng mã nguồn gốc (chặn trích dẫn dòng comment/rỗng), sai lệch sẽ ép thành `unsure(EVIDENCE_MISMATCH)` hoặc `unsure(SCHEMA_INVALID)`.
     - Worker validate độc lập response của checker (`validateCheckerResponse`); mọi lỗi mạng/timeout/schema được hạ cấp an toàn thành `unsure` (`TIMEOUT`/`PROVIDER_ERROR`/`SCHEMA_INVALID`), tuyệt đối không vứt bỏ bài nộp.
     - Transaction ngắn #3 (`recordCheckerResult`): upsert `constraint_findings` (`violation`/`unsure` → `PENDING_REVIEW`, `pass` → `NOT_QUEUED`, bảo toàn nếu TA đã duyệt), upsert `model_call_logs`, chạy `rebalanceLabPassSample()`, cập nhật `submissions.checker_status = 'COMPLETED'` và `submission_jobs.status = 'DONE'`. **Cố tình không phát `NOTIFY submission_updates`** để tuân thủ `FAQ-08`.

```mermaid
sequenceDiagram
    autonumber
    participant Web as Web (StudentLabSolvePage)
    participant GW as Gateway (NestJS)
    participant PG as PostgreSQL 16
    participant JW as Judge Worker
    participant SB as C++17 Sandbox (Docker)
    participant CHK as Checker (Python)
    participant LLM as Anthropic / Gemini API

    Web->>GW: POST /api/labs/:labId/submissions (Idempotency-Key, code)
    GW->>PG: TX: Advisory Lock + Idempotency + is_counting=FALSE + INSERT submissions & submission_jobs(JUDGE) + pg_notify
    GW-->>Web: 201 Created {id, status: "QUEUED"}

    Web->>GW: GET /api/labs/:labId/submissions/:id/events (SSE)
    GW-->>Web: event: snapshot {status: "QUEUED"}

    PG-->>JW: NOTIFY submission_jobs_ready
    JW->>PG: TX1: claimNextJob(JUDGE) FOR UPDATE SKIP LOCKED -> JUDGING + pg_notify(submission_updates)
    PG-->>GW: NOTIFY submission_updates
    GW-->>Web: event: update {status: "JUDGING"}

    JW->>SB: Compile container (stdin: code -> stdout: ELF binary)
    loop Từng test case
        JW->>SB: Fresh run container (stdin: ELF + input -> stdout + rusage stats)
    end
    JW->>PG: TX2: recordJudgeResult -> COMPLETED + test_results + (nếu AC: stage='CHECK', pg_notify jobs_ready) + pg_notify(submission_updates)
    PG-->>GW: NOTIFY submission_updates
    GW-->>Web: event: update + event: done {overallVerdict: "AC", testVerdicts[]} (KHÔNG có findings)

    opt overallVerdict === "AC"
        PG-->>JW: NOTIFY submission_jobs_ready
        JW->>PG: TX3: claimNextJob(CHECK) + getLlmUsageSummary(labId)
        JW->>CHK: POST /check {sourceCode, constraints, studentIdentifiers, costCapExceeded}
        CHK->>CHK: Stage 1: tree-sitter AST Hard Rules
        opt Còn ràng buộc Semantic & MODEL_OFF=0 & !costCapExceeded
            CHK->>CHK: Stage 2: Sanitizer (xóa comment, [REDACTED], [TAG_REDACTED])
            CHK->>LLM: Stage 3: Per-constraint call (temperature=0, strict schema)
            LLM-->>CHK: JSON verdicts + requestId + token usage
            CHK->>CHK: Stage 4: Guardrails (cấm điểm, xác minh evidence từng dòng)
        end
        CHK-->>JW: 200 CheckerResult {results[], callLogs[]}
        JW->>PG: TX4: recordCheckerResult -> upsert constraint_findings (PENDING_REVIEW) + model_call_logs + 10% pass sample -> DONE
    end
```

---

### 4.4 Luồng TA Duyệt bài, 10% Pass Sampling, Manual Score, Publish & Khiếu nại

- **Entry points (`gateway/src/submissions/submissions.controller.ts`)**:
  - `GET /labs/:labId/review-queue?scope=counted|all`
  - `GET /labs/:labId/submissions/:submissionId/review`
  - `PATCH /labs/:labId/submissions/:submissionId/findings/:findingId`
  - `POST /labs/:labId/review-queue/bulk-approve-hard-rule`
  - `PATCH /labs/:labId/submissions/:submissionId/manual-score`
  - `POST /labs/:labId/publish`
  - `POST /labs/:labId/submissions/:submissionId/findings/:findingId/appeals`, `GET /labs/:labId/appeals`, `PATCH /labs/:labId/appeals/:appealId`
- **Các bước & Quy tắc bất biến**:
  1. **Hàng chờ duyệt & Lấy mẫu 10% (`FAQ-10`)**:
     - Hàng chờ (`scope=counted`) chứa 100% `violation`, 100% `unsure` và **$\lceil 0.10 \times N_{\text{pass}} \rceil$** findings `pass` của các bài `AC` đang tính.
     - Tại Gateway (`gateway/src/submissions/pass-sampling.ts:computeSeededPassSampleUpdates`), thứ hạng mẫu dùng `HMAC-SHA256(labs.sample_seed, findingId)` (bảo toàn các bài TA đã duyệt và bật/tắt động các bài chưa duyệt để không thiên lệch bài nộp sớm).
  2. **Duyệt từng Finding & Bulk Approve (`FAQ-09`, `FAQ-11`, Proposal §2.5)**:
     - Chọn `decision = 'VIOLATION'` **bắt buộc** đính kèm `>= 1` dòng `evidence` (kiểm tra ở controller, service và DB `CHECK`).
     - Chỉnh mức trừ khác `configuredDeduction` hoặc sửa sau Publish **bắt buộc** nhập `reason`.
     - `bulk-approve-hard-rule` chỉ duyệt hàng loạt các mục `source = 'HARD_RULE'`, `verdict = 'violation'`, `review_status = 'PENDING_REVIEW'`; **tuyệt đối không chạm tới `LLM` hoặc `unsure`** (chống duyệt mù).
     - Mỗi thao tác đều ghi `audit_logs` (`TA_REVIEW_FINDING`).
  3. **Điểm tay (`FAQ-04`, `FAQ-12`)**: `PATCH .../manual-score` cho phép TA gán điểm `[0, 10]` (hoặc `null` để quay về công thức) kèm `reason` bắt buộc (`SET_MANUAL_SCORE`).
  4. **Cổng Publish bất biến (`POST /labs/:labId/publish`, `FAQ-12`)**:
     - Idempotent nếu lab đã publish.
     - Kiểm tra 4 điều kiện cứng (thiếu bất kỳ điều kiện nào trả `409 Conflict`):
       1. Đã qua hạn nộp (`now >= deadline`).
       2. Mọi bài `is_counting = TRUE` đã có `pipeline_status = 'COMPLETED'`.
       3. Mọi bài `is_counting = TRUE` và `AC` đã có `checker_status = 'COMPLETED'`.
       4. Chạy lại `rebalanceLabPassSample()`, xác nhận **0 finding** còn ở trạng thái `PENDING_REVIEW`.
     - Cập nhật `labs.published_at = NOW()` và ghi `audit_logs` (`PUBLISH_LAB_GRADES`) kèm danh sách `reviewers[]`, `models[]`, `promptVersions[]`.
  5. **Tính điểm hiển thị sau Publish (`FAQ-08`, `FAQ-11`)**:
     - `finalScore = manualScore ?? (overallVerdict === 'AC' ? max(0, 10 - sum(approved unique constraintCode deductions)) : 0)`.
     - Chỉ trả `deductions[]` của các finding đã được TA xác nhận `APPROVED_VIOLATION` + `taDecision = 'VIOLATION'`. Sinh viên không bao giờ thấy `unsure`, đề xuất bị bác (`DISMISSED_PASS`), `source`, `unsureReason`, hay `isSampledPass`.
  6. **Khiếu nại điểm (`FAQ-13`, `FAQ-14`)**:
     - Trong vòng **7 ngày** kể từ `publishedAt`, sinh viên gửi khiếu nại cho từng khoản trừ của bài `AC` đang tính (chưa có `manualScore`), mỗi khoản trừ chỉ **1 lần duy nhất** (`UNIQUE (finding_id)`).
     - TA giải quyết `ACCEPTED` hoặc `REJECTED` kèm lý do bắt buộc. Nếu `ACCEPTED`, transaction tự động chuyển finding sang `DISMISSED_PASS` (`ta_decision = 'PASS'`, `ta_deduction_centipoints = 0`), điểm cuối của sinh viên lập tức tăng lại và hiển thị kèm lịch sử `appeals[]`.

```mermaid
sequenceDiagram
    autonumber
    participant TA as Web (TaReviewQueuePage)
    participant ST as Web (StudentLabSolvePage)
    participant GW as Gateway (SubmissionsService)
    participant PG as PostgreSQL 16

    TA->>GW: GET /api/labs/:labId/review-queue?scope=counted
    GW->>PG: Load counted AC submissions + findings (violation, unsure, 10% sampled pass)
    GW-->>TA: 200 {items[], nextCursor}

    TA->>GW: PATCH /api/labs/:labId/submissions/:subId/findings/:fndId {decision, evidence, reason}
    GW->>PG: TX: FOR UPDATE finding -> UPDATE review_status, ta_decision, ta_evidence + INSERT audit_logs
    GW-->>TA: 200 Updated Finding

    TA->>GW: POST /api/labs/:labId/publish
    GW->>PG: TX: Check now>=deadline, all judged/checked, rebalance 10% sample, 0 PENDING_REVIEW
    GW->>PG: UPDATE labs SET published_at = NOW() + INSERT audit_logs (PUBLISH_LAB_GRADES) -> COMMIT
    GW-->>TA: 200 {isPublished: true, publishedAt}

    ST->>GW: GET /api/labs/:labId/submissions/:subId
    GW-->>ST: 200 {overallVerdict, testVerdicts[], finalScore, deductions[], appeals[], scoreAdjustments[]}

    Note over ST,TA: Trong vòng 7 ngày sau Publish (FAQ-13, FAQ-14)
    ST->>GW: POST .../findings/:fndId/appeals {reason}
    GW->>PG: TX: Verify <=7d, owned, APPROVED_VIOLATION, UNIQUE(finding_id) -> INSERT grade_appeals
    GW-->>ST: 201 GradeAppeal (PENDING)

    TA->>GW: PATCH /api/labs/:labId/appeals/:appealId {decision: "ACCEPTED", reason}
    GW->>PG: TX: FOR UPDATE appeal & finding -> appeal=ACCEPTED + finding=DISMISSED_PASS (deduction=0) + audit_logs
    GW-->>TA: 200 Resolved Appeal (điểm sinh viên tự cập nhật)
```

---

### 4.5 Luồng Admin Observability & Prometheus Metrics (`I4`, `E3`, `I1`)

- **Entry points (`gateway/src/observability/observability.controller.ts`)**:
  - `GET /admin/observability` (`ADMIN` only) → JSON snapshot 5 chiều (`queue`, `grading`, `llm`, `usage`, `taReview`).
  - `GET /admin/metrics` (`ADMIN` only) → Prometheus text format (`text/plain; version=0.0.4; charset=utf-8`).
- **Cách đọc dữ liệu (`gateway/src/observability/observability.service.ts`)**:
  - Chạy song song 5 truy vấn SQL tổng hợp qua `Promise.all` (không N+1), tính `percentile_cont(0.5 / 0.95)` cho độ trễ chấm bài E2E, thời gian sandbox, độ trễ LLM; gán `capStatus` (`OK` / `WARNING >= 80%` / `EXCEEDED >= 100%`) cho từng lab; và bật cờ cảnh báo duyệt mù `blindReviewWarning = true` khi `totalReviewedLlmFindings >= 10 && rejectionRatePct < 2.0` (Proposal §2.5).

---

## 5. Thiết kế dữ liệu & Trạng thái (Data & State Management)

### 5.1 Sơ đồ thực thể quan hệ (ER Diagram — PostgreSQL 16)

Schema cuối cùng sau 5 migration (`gateway/migrations/0001`–`0005`) gồm **17 bảng nghiệp vụ** (cộng thêm bảng `schema_migrations` quản lý phiên bản):

```mermaid
erDiagram
    users ||--o{ refresh_tokens : "has"
    users ||--o{ classes : "created_by"
    users ||--o{ class_staff : "ta_id"
    users ||--o{ class_enrollments : "student_id"
    users ||--o{ labs : "created_by"
    users ||--o{ submissions : "student_id"
    users ||--o{ idempotency_records : "actor (student_id)"
    users ||--o{ grade_appeals : "student_id / resolved_by"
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

    lab_constraints ||--o{ lab_constraint_revisions : "SET NULL on delete"
    lab_constraints ||--o{ constraint_findings : "evaluated in"

    submissions ||--o{ submission_test_results : "has per-test verdicts"
    submissions ||--|| submission_jobs : "1:1 outbox job"
    submissions ||--o{ constraint_findings : "has findings"
    submissions ||--o{ model_call_logs : "logs LLM calls"
    submissions ||--o{ grade_appeals : "appealed on"

    constraint_findings ||--o| grade_appeals : "0..1 appeal (UNIQUE)"

    users {
        text id PK
        text username UK "LOWER(username) unique"
        text email UK "LOWER(email) unique"
        text display_name
        text password_hash "scrypt salt:hash"
        text role "STUDENT|TA|ADMIN"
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
        text invite_code UK "UPPER unique nullable"
        text created_by FK
    }

    class_staff {
        text class_id PK,FK
        text ta_id PK,FK
        timestamptz assigned_at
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
        text unsure_reason "7 enum codes"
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
```

### 5.2 Ràng buộc bất biến ở tầng Database (DB-Level Invariants)

Hệ thống đẩy tối đa các quy tắc bất biến xuống tầng PostgreSQL (`gateway/migrations/0001..0005`):

- **1 bài tính điểm duy nhất (`FAQ-02`/`FAQ-04`)**: Partial unique index `uniq_submissions_counting ON submissions (lab_id, student_id) WHERE is_counting = TRUE`.
- **1 khiếu nại duy nhất cho mỗi khoản trừ (`FAQ-14`)**: `grade_appeals.finding_id UNIQUE`.
- **Bằng chứng & lý do `unsure` (`FAQ-09`)**:
  - `CHECK ((verdict = 'unsure') = (unsure_reason IS NOT NULL))`
  - `CHECK (verdict <> 'violation' OR jsonb_array_length(evidence) >= 1)`
  - `CHECK (ta_decision IS DISTINCT FROM 'VIOLATION' OR jsonb_array_length(ta_evidence) >= 1)`
  - `CHECK (ta_decision IS DISTINCT FROM 'PASS' OR ta_deduction_centipoints = 0)`
- **Cấm tăng mức trừ sau mở lab (`FAQ-07`)**: `chk_constraint_revisions_faq07_deduction` yêu cầu khi `is_post_open = TRUE` thì `action IN ('UPDATE', 'DELETE') AND new_deduction_centipoints <= previous_deduction_centipoints`.
- **Chống chứng từ giả cho LLM call**: `CHECK (status <> 'OK' OR btrim(request_id) <> '')` kết hợp partial unique index `uniq_model_call_logs_req_id`.
- **Lease bất biến của Worker**: `chk_jobs_processing_lease` đảm bảo `status = 'PROCESSING'` luôn phải có cả `locked_by` và `locked_at`.
- **Độ dài code & điểm tay**: `octet_length(code) <= 65536`; `(manual_score_centipoints IS NULL) = (manual_score_reason IS NULL OR btrim(manual_score_reason) = '')`.

### 5.3 Quản lý Trạng thái & Caching (Backend & Frontend)

- **Không dùng Redis**: Toàn bộ hàng đợi, idempotency cache (TTL 24h), refresh token state và pub/sub đều nằm trên **PostgreSQL 16** để giảm thành phần vận hành và loại bỏ lỗ hổng dual-write giữa DB và broker/cache.
- **Backend State (`gateway/`)**:
  - HTTP hoàn toàn **stateless** (xác thực qua JWT `HS256`, phiên dài hạn qua bảng `refresh_tokens`).
  - Duy nhất `SubmissionEventsService` (`gateway/src/submissions/submission-events.service.ts`) giữ trạng thái in-process cho các kết nối SSE đang mở (`EventEmitter`, `watchedSubmissions`, `activeStreamClosers`) kết nối với 1 `pg.Client` `LISTEN submission_updates` (tự reconnect sau `2s` và tự đẩy refresh cho các stream đang mở sau reconnect).
  - Trong chế độ `PERSISTENCE_MODE=memory` (mặc định của Jest), các `*Store` giữ `Map` trong RAM để chạy toàn bộ contract test offline mà không cần PostgreSQL.
- **Frontend State (`web/`)**:
  - **Không dùng Redux/Zustand**: Dùng 3 React Context nhẹ: `ApiClientProvider` (`client-context.tsx`), `AuthProvider` (`auth-context.tsx`), `RouterProvider` (`router.tsx`).
  - **Session Storage**: `AuthSession` lưu trong `window.sessionStorage` tách khóa theo chế độ (`leetkob.session.v1.http` vs `leetkob.session.v1`), tự động loại bỏ khi đóng tab.
  - **SSE + Graceful Fallback**: `StudentLabSolvePage.tsx` ưu tiên stream SSE (`fetch` + `ReadableStream` vì `EventSource` không gửi được header `Authorization`), tự động fallback sang polling (`1200ms` HTTP / `500ms` mock) nếu stream gặp lỗi mạng.

---

## 6. Xử lý ngoại lệ, Bảo mật & Tác vụ nền

### 6.1 Xử lý ngoại lệ tập trung (RFC 9457)

- **Gateway (`gateway/src/common/filters/rfc9457-exception.filter.ts`)**: Đăng ký toàn cục qua `APP_FILTER` trong `AppModule`.
  - Mọi lỗi (`HttpException`, lỗi body parser của Express `entity.parse.failed` → `400`, `entity.too.large` → `413`, hay exception chưa bắt → `500`) đều trả về `Content-Type: application/problem+json` theo đúng cấu trúc:
    ```json
    {
      "type": "https://leetkob.edu.vn/errors/<slug>",
      "title": "Bad Request",
      "status": 400,
      "detail": "Tóm tắt lỗi đầu tiên",
      "instance": "/v1/labs/...",
      "errors": [{ "field": "code", "message": "..." }]
    }
    ```
  - **Chống rò rỉ thông tin khi `500`**: Tuyệt đối không trả SQL error, tên bảng/cột hay stack trace; trả câu thông báo cố định an toàn, gắn header `X-Request-Id` và ghi stack trace vào log nội bộ theo đúng `requestId`.
- **Checker nội bộ (`checker/src/server.py`)**: Trả `{"error": "..."}` (`400`/`404`/`500`) và không bao giờ tiết lộ prompt hay stack trace; mọi lỗi từ phía checker khi gọi từ `judge-worker` đều được hạ cấp an toàn sang `unsure`.

### 6.2 Kiến trúc Bảo mật Đa tầng (Defense in Depth)

1. **Xác thực, Phân quyền & Bài học Sự cố (`AGENTS.md §4.2`)**:
   - Chỉ chấp nhận JWT `HS256` ký bằng `JWT_SECRET` (`>= 32` bytes), từ chối hoàn toàn fixture token hay user ID thô (Verified Incident 2026-11-11).
   - `Idempotency-Key` luôn gắn phạm vi `(student_id, idempotency_key)` và hash bao gồm cả `labId` + `code` để không thể replay chéo sinh viên hoặc chéo lab (Verified Incident 2026-11-11).
   - Mọi thao tác đọc/ghi kiểm tra trực tiếp `role`, `class_staff`, `class_enrollments (ACTIVE)` và `submission.student_id` trên server.
2. **Bảo vệ dữ liệu nhạy cảm & Syllabus Rule (`FAQ-02`, `FAQ-08`)**:
   - Test case ẩn (`is_hidden = TRUE`) bị lọc ngay tại câu lệnh SQL (`WHERE is_hidden = FALSE`) khi `STUDENT` gọi `GET /labs` hoặc `GET /labs/:labId`.
   - `submission_test_results` không có cột input/output; `sandbox-exec` chuyển hướng `stderr` runtime của sinh viên vào `/dev/null`; `scrubCompileOutput()` xóa đường dẫn thư mục hệ thống khỏi lỗi biên dịch `CE`.
   - Trước Publish, API sinh viên và SSE chỉ trả verdict chấm test, lược bỏ toàn bộ dữ liệu checker/điểm.
3. **9 Lớp Cô lập C++17 Sandbox (`judge/src/sandbox/docker-runner.ts`, `sandbox-exec.c`, `judge/attacks/`)**:

| # | Yêu cầu cô lập | Cơ chế thực thi thực tế | Bài test kiểm chứng (`judge/attacks/`) |
| :-: | :--- | :--- | :--- |
| 1 | Không truy cập mạng | `--network none` trên mọi container biên dịch và chạy | `01_network_egress.cpp` |
| 2 | Giới hạn CPU time | `--cpus 1` + `setrlimit(RLIMIT_CPU)` trong `sandbox-exec.c` (`1..5s`) | `02_cpu_time_limit.cpp` |
| 3 | Wall-clock diệt toàn container | Node `setTimeout` (`wallTimeSec = max(cpu*3, 3)`) gọi `docker rm -f <name>`; `sandbox-exec` chờ `wait4(-1)` thu hồi tiến trình con mồ côi | `03_wall_clock_container_kill.cpp` |
| 4 | Giới hạn RAM & tắt swap | `--memory <M>m --memory-swap <M>m` (`64..512m`) + `docker inspect .State.OOMKilled` → `MLE` | `04_memory_no_swap_readback.cpp` |
| 5 | Chống fork bomb | `--pids-limit 16` (chạy) / `64` (biên dịch) | `05_fork_bomb_pids.cpp` |
| 6 | Giới hạn output | Cắt stream stdout `1 MiB` (`docker rm -f` → `RE`), stderr `64 KiB` (run) / `256 KiB` (compile), `RLIMIT_FSIZE` (`SIGXFSZ` → `RE`) | `06_output_flood.cpp` |
| 7 | Non-root & hạ đặc quyền | `--user 65534:65534 --cap-drop ALL --security-opt no-new-privileges` | `07_non_root_uid.cpp` |
| 8 | Không mount host / Docker socket | `--read-only --tmpfs /tmp:rw,exec,nosuid,nodev,size=32m`; truyền code/binary/input hoàn toàn qua `stdin`/`stdout`; `judge-worker` chỉ nói chuyện qua `docker-socket-proxy` (`VOLUMES=0, EXEC=0, SECRETS=0, SYSTEM=0`) | `08_no_host_mount_or_docker_sock.cpp` |
| 9 | Zero secrets trong sandbox | `.dockerignore` chỉ cho phép `Dockerfile` + `sandbox-exec.c`; không `-e`/`--env-file`; `buildSafeDockerCliEnv()` chỉ giữ `PATH`/`DOCKER_HOST`/`HOME`; `sandbox-exec` gọi `clearenv()` | `09a_no_secrets_env_and_files.cpp`, `09b_no_secrets_include.cpp` |

4. **Phòng thủ Prompt Injection & Anti-Hallucination (`checker/`)**:
   - **Tách dữ liệu khỏi chỉ thị**: Xóa 100% comment C++ bằng `tree-sitter`, vô hiệu hóa thẻ XML đóng khung (`[TAG_REDACTED]`), đặt mã nguồn trong `<submission_code>...</submission_code>` kèm chỉ thị bỏ qua mọi yêu cầu bên trong code.
   - **Ẩn danh PII**: Xóa mã sinh viên, username, email, họ tên thành `[REDACTED]` trước khi gửi cho nhà cung cấp LLM.
   - **Cô lập khóa API**: Chỉ container `checker` (không mở port ra host) giữ `ANTHROPIC_API_KEY`/`GEMINI_API_KEY`.
   - **Chống bịa bằng chứng & chống tự trừ điểm**: `guardrails.py` xác minh từng số dòng và nội dung khớp với mã nguồn gốc không phải comment, từ chối mọi khóa `deduction`/`score`/`marks`/`points`.
5. **Web & Transport Security**:
   - Chống XSS bằng `SafeMarkdown` (`web/src/utils/safe-markdown.tsx`, không bao giờ dùng `dangerouslySetInnerHTML`).
   - Production TLS qua `deploy/Caddyfile` (`HSTS`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, ẩn header `Server`).

### 6.3 Tác vụ nền, Độ tin cậy & Cơ chế Retry/Idempotency

- **Durable Queue (`submission_jobs`)**: 1 dòng duy nhất cho mỗi submission, chuyển trạng thái vòng đời `JUDGE (PENDING -> PROCESSING) -> CHECK (PENDING -> PROCESSING) -> DONE` (hoặc `FAILED`).
- **Concurrency & Anti-Starvation (`judge/src/queue/worker.ts`)**: `WORKER_CONCURRENCY` (`1..8` slot). Khi `concurrency > 1`, slot chẵn ưu tiên `JUDGE` trước (đảm bảo sinh viên nhận verdict test nhanh), slot lẻ ưu tiên `CHECK` trước (tránh ùn tắc hàng chờ TA).
- **Lease Heartbeat & `locked_by` Fencing**: Trong khi job chạy lâu (nhiều test case hoặc LLM chậm), heartbeat tự động gia hạn `locked_at` mỗi `staleJobAfterSec / 3` (~40s). Khi ghi kết quả cuối, câu SQL kiểm tra `WHERE status = 'PROCESSING' AND locked_by = $workerId`; nếu worker bị chậm quá hạn và job đã bị worker khác thu hồi, transaction tự `ROLLBACK` (ngăn zombie worker ghi đè kết quả mới).
- **Stale Job Recovery & Retry**: `requeueStaleJobs(120s)` chạy khi khởi động và định kỳ mỗi `30s`. Job lỗi tạm thời được retry với backoff (`JOB_RETRY_BACKOFF_SEC`, mặc định `max_attempts = 3`, reset `attempts = 0` khi chuyển từ `JUDGE` sang `CHECK`).
- **Safe Terminal Degradation**:
  - Hết retry ở `JUDGE` → `submissions.pipeline_status = 'JUDGE_ERROR'` + phát `NOTIFY`.
  - Hết retry ở `CHECK` → tự sinh finding `verdict = 'unsure'`, `unsure_reason = 'PROVIDER_ERROR'`, `review_status = 'PENDING_REVIEW'` cho mọi ràng buộc của lab và đặt `checker_status = 'COMPLETED'` để không bài `AC` nào bị kẹt ngoài hàng chờ TA.
- **Restart & Redelivery Idempotency**: Mọi thao tác ghi của worker đều dùng `ON CONFLICT DO UPDATE` trên các khóa duy nhất `(submission_id, ordinal)`, `(submission_id, constraint_id)` (bảo toàn dòng đã có `ta_decision`), `(submission_id, call_ordinal)` kèm `DELETE ... WHERE ordinal > total_tests`.

---

## 7. Hướng dẫn chạy local & Điểm cần lưu ý (Gotchas & Technical Debt)

### 7.1 Yêu cầu môi trường & Các bước chạy Local

**Yêu cầu tiên quyết:**
- **Node.js `>= 22.2`** (bắt buộc cho `zlib.crc32` trong `test-cases-zip.util.ts` và `process.loadEnvFile` trong `main.ts`).
- **Python `3.12+`** (dùng cho `checker/`).
- **Docker Engine & Docker Compose v2** (bắt buộc cho PostgreSQL, C++17 Sandbox và full-stack).

**1. Cài đặt dependencies & cấu hình biến môi trường:**
```bash
npm ci
python3 -m pip install -r checker/requirements-dev.txt
cp .env.example .env
# Điền tối thiểu: DATABASE_PASSWORD, JWT_SECRET (>=32 ký tự: openssl rand -hex 48),
# CORS_ORIGINS=http://localhost:8080,http://localhost:5173
# Đặt MODEL_OFF=1 nếu chạy offline, hoặc điền ANTHROPIC_API_KEY để chấm LLM thật.
```

**2. Chạy toàn bộ hệ thống bằng Docker Compose (Khuyến nghị):**
```bash
# Bước bắt buộc: build image C++17 sandbox trước
docker compose --profile build-only build cpp-sandbox

# Khởi động toàn bộ stack (có thể thêm ALLOW_DEMO_SEED=true trong .env để tạo 5 tài khoản demo)
docker compose up -d --build

# Kiểm tra sức khỏe:
curl -sf http://localhost:8080/healthz
curl -sf http://localhost:8080/api/health
# Truy cập Web UI tại: http://localhost:8080
```

**3. Chạy dev cục bộ (Hot-reload Gateway + Web):**
```bash
# Chạy DB + Migrate + Seed (nếu chỉ chạy Postgres bằng Docker)
docker compose up -d postgres
DATABASE_URL="postgresql://leetkob:<pw>@127.0.0.1:5432/leetkob" npm run db:migrate --workspace=gateway
DATABASE_URL="postgresql://leetkob:<pw>@127.0.0.1:5432/leetkob" ALLOW_DEMO_SEED=true npm run db:seed:demo --workspace=gateway

# Terminal 1: Gateway (cổng 3000)
npm run dev:gateway

# Terminal 2: Frontend nối Gateway thật (cổng 5173, proxy /api -> :3000)
npm run dev:web:http
# Hoặc Frontend chạy MockApiClient độc lập không cần backend:
npm run dev:web
```

**4. Canonical Quality Gate (100% Offline, giống hệt CI):**
```bash
npm run lint           # ESLint (gateway, web, judge) + Ruff check (checker)
npm run format:check   # Prettier (gateway, web, judge) + Ruff format --check (checker)
npm run typecheck      # tsc --noEmit (gateway, web, judge) + mypy strict (checker)
npm run test           # Jest (gateway, judge) + Vitest (web) + pytest (checker)
```

**5. Kiểm thử Sandbox Security Suite (9 lớp cô lập) & Checker Eval:**
```bash
# Chạy 11 bài C++ tấn công thật trong Docker sandbox
npm run build --workspace=judge
npm run sandbox:build --workspace=judge
npm run test:sandbox --workspace=judge

# Chạy Checker offline (MODEL_OFF=1) trên bộ eval chuẩn và chấm điểm bằng eval.mjs
(cd checker && MODEL_OFF=1 python3 -m src --data ../leetkob-eval --output /tmp/pred-off.jsonl)
node leetkob-eval/eval.mjs --data leetkob-eval --predictions /tmp/pred-off.jsonl
```

---

### 7.2 Điểm cần lưu ý, Cạm bẫy & Technical Debt (Gotchas cho Developer mới)

Danh sách dưới đây tổng hợp các điểm dễ gây lỗi hoặc nợ kỹ thuật thực sự tồn tại trong codebase hiện tại:

#### A. Hạ tầng & Production Deployment
1. **Caddy chặn file `.zip` test cases lớn hơn 1 MiB trên HTTPS Production**: `web/nginx.conf:10` mở `client_max_body_size 3m;` để phục vụ upload `.zip` tối đa `2 MiB` (tính năng C2), nhưng `deploy/Caddyfile:5-7` đặt `request_body { max_size 1MB }`. Mọi file `.zip` từ `1 MiB` đến `2 MiB` sẽ bị Caddy trả `413` trước khi tới Nginx/Gateway.
2. **Lệch default `MAX_LLM_CALLS_PER_LAB` giữa `gateway` và `judge-worker` ở Production**: `docker-compose.prod.yml:57` đặt mặc định `${MAX_LLM_CALLS_PER_LAB:-25}` trên `judge-worker`, nhưng không override trên `gateway` (kế thừa `200` từ `docker-compose.yml:75`). Nếu không khai báo biến này trong `.env`, dashboard Admin sẽ hiển thị trần 200 trong khi worker đã ngắt ở 25.
3. **Lỗi off-by-one kiểm tra `JWT_SECRET` trong `deploy/deploy.sh:41`**: Lệnh `grep ... | wc -c` đếm cả ký tự xuống dòng `\n`, khiến secret dài 31 ký tự vẫn vượt qua `deploy.sh` (`32 >= 32`) nhưng làm Gateway crash khi khởi động. Ngoài ra `deploy.sh:35` và `docker-compose.prod.yml:39` bắt buộc `ANTHROPIC_API_KEY` ngay cả khi chọn `LLM_PROVIDER=gemini` hoặc `MODEL_OFF=1`.
4. **Security headers chỉ nằm ở Caddy, thiếu ở Nginx & chưa có CSP**: HSTS, `X-Frame-Options`, `X-Content-Type-Options` chỉ cấu hình trong `deploy/Caddyfile`, không có trong `web/nginx.conf` (ảnh hưởng chế độ `DEPLOY_MODE=tunnel`).
5. **CI `quality-gate` không chạy `vite build`**: `scripts/run-check.mjs` chỉ chạy `tsc --noEmit` và `vitest`, không chạy `npm run build --workspace=web` nên lỗi đóng gói Rollup/Vite chỉ phát hiện khi build Docker.

#### B. Database, Concurrency & Cross-Service Sync
6. **Bug tiềm ẩn khi re-enroll sinh viên từng bị `DROPPED` trong Postgres**: `PostgresPersistence.enrollStudentInClass()` (`gateway/src/persistence/postgres.store.ts:620-627`) chạy `ON CONFLICT ... DO UPDATE SET status = 'ACTIVE'` nhưng **quên xóa `dropped_at = NULL`**, sẽ vi phạm `CHECK chk_enrollments_dropped_at` từ migration `0002`.
7. **Migration `0004` bị bỏ sót trong kiểm tra lúc khởi động**: `assertMigrationsApplied()` (`gateway/src/persistence/migrations.ts:146-151`) kiểm tra `0001`, `0002`, `0003`, `0005` nhưng quên liệt kê hằng `CONSTRAINT_REVISIONS_MIGRATION_VERSION` (`0004`) dù `runMigrationsUp()` vẫn chạy đầy đủ theo thứ tự tên file.
8. **Sai khác thuật toán 10% Pass Sampling giữa `gateway/` và `judge/`**: `gateway/src/submissions/pass-sampling.ts` dùng thuật toán cân bằng động theo `HMAC-SHA256(labs.sample_seed, findingId)` (có thể bật/tắt bài chưa duyệt), trong khi `judge/src/queue/job-store.ts:247-282` (`rebalanceLabPassSample`) vẫn dùng `ORDER BY RANDOM() LIMIT deficit` kiểu chỉ thêm mới (không bỏ bớt mẫu cũ). Kết quả chỉ được cân bằng chuẩn lại khi Gateway chạy `publishLabAtomic()`.
9. **TOCTOU ở kiểm soát Cost Cap khi `WORKER_CONCURRENCY > 1`**: `JudgeWorker.handleCheckJob()` đọc `getLlmUsageSummary()` trước khi gọi HTTP sang `checker` mà không giữ khóa; nhiều slot/replica chạy song song có thể đồng thời vượt nhẹ trần chi phí trước khi `model_call_logs` được ghi.
10. **Stale `JUDGE` job hết retry ở Gateway không phát SSE `NOTIFY`**: `PostgresPersistence.requeueStaleJobs()` ở `gateway/src/persistence/postgres.store.ts` đổi `pipeline_status = 'JUDGE_ERROR'` nhưng không gọi `pg_notify('submission_updates', ...)` (ngược lại `judge/src/queue/job-store.ts` **có** phát `NOTIFY` trong CTE `notify_failed`).
11. **Phân kỳ giữa `InMemory` store và `PostgresPersistence`**:
    - `SubmissionStore.invalidateFindingsForConstraints()` ở chế độ memory đặt `checkerStatus = 'PENDING'` nhưng không reset job trong `this.jobs` về `stage = 'CHECK'`.
    - `InMemoryJobStore` trong `judge/` bỏ qua `backoffSeconds`, bỏ qua `staleAfterSeconds` và không chạy `rebalanceLabPassSample`.
    - Khi sửa code persistence, **luôn phải kiểm tra đồng bộ cả hai adapter** (hoặc viết test chạy trên Postgres thật) để tránh test memory xanh nhưng prod lỗi.
12. **N+1 / In-memory scan cần tối ưu khi mở rộng quy mô**:
    - `ClassesStore.getClassByIdAsync()` (`gateway/src/classes/classes.store.ts:47-50`) gọi `listClassSummariesForUser('__admin__', 'ADMIN')` lấy **toàn bộ lớp** rồi `.find()` trong JS.
    - `SubmissionsService.getReviewQueueForTa()` nạp toàn bộ bài `AC` + findings của lab rồi mới cắt cursor trong JS (không phân trang SQL như `classes`/`labs`/`submissions`).

#### C. Judge & Constraint Checker
13. **Đặt nhầm LLM API key trong shell sẽ làm `judge-worker` từ chối khởi động**: `judge/src/config.ts` chặn cứng mọi biến `ANTHROPIC_API_KEY`/`GEMINI_API_KEY`/`MODEL_API_KEY` trong `process.env`. Nếu bạn `export ANTHROPIC_API_KEY=...` trong terminal rồi chạy `judge`, tiến trình sẽ cố tình crash với `Security violation`.
14. **Parse AST lặp lại & giới hạn phân tích tĩnh trong `checker/src/hard_rules.py`**:
    - `check_submission()` gọi `check_hard_rule()` theo từng ràng buộc, parse lại toàn bộ file C++ bằng `tree-sitter` $N+1$ lần (cộng thêm 1 lần trong `sanitizer.py`).
    - `index.user_defined_methods` là tập phẳng toàn file (không theo kiểu đối tượng), nên định nghĩa một struct giả có method trùng tên STL (như `push_back`) có thể che dấu lệnh gọi trên STL thật; `using namespace std;` trong block con bị rò ra phạm vi toàn cục.
15. **Timeout theo tuần tự & mất log token khi sát hạn trong `checker/src/semantic_checker.py`**:
    - Các ràng buộc semantic chạy tuần tự chung 1 `total_deadline`; ràng buộc đầu tiên quá chậm có thể làm cạn ngân sách thời gian cho các ràng buộc sau.
    - Nếu `active_transport.generate()` trả về ngay sau khi quá `total_deadline`, `TimeoutError` bị ném ở dòng 180 trước khi lưu `request_id` và `input_tokens`/`output_tokens` vào `callLogs` dù nhà cung cấp đã tính phí.
16. **PII Redaction quét trên cả mã nguồn C++ (`checker/src/sanitizer.py:105-150`)**: Nếu tên hoặc username của sinh viên trùng với một tên biến phổ biến ngoài danh sách 47 `_PROTECTED_CPP_TOKENS` (ví dụ `node`, `head`, `ans`, `res`), mã nguồn gửi tới LLM sẽ bị thay biến đó bằng `[REDACTED]`.
17. **Không được tự ý sửa dữ liệu Eval hoặc Hard-code theo đề mẫu (`AGENTS.md §4.1`)**: CI kiểm tra SHA-256 của `leetkob-eval/eval.mjs` (`c836edd8713521bb...`) và `leetkob-eval/labels.jsonl` (`262cda7b0ef5612e...`); bộ test `checker/tests/test_pa3_anti_overfit.py` quét toàn bộ `checker/src/**/*.py` để cấm tuyệt đối nhắc tên bài dev-set (`sort-merge`, `binary-search`, `s01.cpp`...).

#### D. Frontend (`web/`)
18. **Chưa gắn nút phân trang Cursor trên UI**: `HttpApiClient` đã hỗ trợ đầy đủ `cursor` và `nextCursor`, nhưng các trang (`AdminClassesPage`, `TaClassLabsPage`, `StudentLabsPage`, `TaReviewQueuePage`) hiện chỉ hiển thị trang đầu tiên.
19. **Component nguyên khối (Monolithic pages)**: `TaReviewQueuePage.tsx` (~2.040 LOC), `StudentLabSolvePage.tsx` (~1.530 LOC), `TaCreateLabPage.tsx` (~1.320 LOC) và `mock-client.ts` (~2.560 LOC) tập trung rất nhiều logic trạng thái/form; khi chỉnh sửa cần chạy đầy đủ `npm run test --workspace=web` (bao gồm các test bất biến `pa3-ui-invariants.spec.tsx`, `proposal-faq-ui.spec.tsx`).
20. **Lệch kiểm tra cú pháp ràng buộc giữa Tạo Lab và Sửa Ràng buộc**: `TaCreateLabPage.tsx` yêu cầu ràng buộc `BAN_LIST` bắt đầu bằng `Do not use/call` kèm backticks và mức trừ `>= 0.5` (bước `0.5`), còn `TaConstraintsModal.tsx` cho phép mức trừ `>= 0` (bước `0.25`) và không bắt cú pháp `BAN_LIST`.
