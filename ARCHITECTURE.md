# LeeTKOB — Tài liệu Kiến trúc & Vận hành Toàn diện (Master Architecture Guide)

> **Phiên bản codebase đối chiếu:** Nhánh `main` (commit `2019242`, bao gồm đầy đủ PA#2, PA#3, PA#4 và các tính năng Observability / Distributed Tracing / SLO Alerts / Load Test của PA#5).  
> **Mục tiêu tài liệu:** Giúp lập trình viên mới hoặc thành viên dự án nắm trọn vẹn **100% kiến trúc, luồng chạy, công nghệ, kỹ thuật lập trình, bảo mật, vận hành và các cạm bẫy thực tế** của toàn bộ monorepo `LeeTKOB_AWAD`.

---

## Mục lục Bộ Tài liệu

| Tài liệu | Nội dung trọng tâm |
| :--- | :--- |
| **[`ARCHITECTURE.md`](ARCHITECTURE.md)** *(tài liệu này)* | Tổng quan nghiệp vụ, Tech Stack, High-Level Architecture, cấu trúc Monorepo, quy ước cốt lõi và bản đồ dẫn đường |
| **[`01-gateway-api.md`](docs/guide/01-gateway-api.md)** | NestJS 11 Gateway: Bootstrapping, AuthN/AuthZ (`HS256`, Refresh Rotation, `OBSERVER`), toàn bộ REST & SSE endpoints, Pagination, Idempotency, ZIP parser, `FAQ-07`, `10%` Pass Sampling, Appeals, RFC 9457 |
| **[`02-database-and-state.md`](docs/guide/02-database-and-state.md)** | PostgreSQL 16 Schema (20 bảng qua 7 migrations `0001`–`0007`), `erDiagram`, DB invariants, Advisory Locks & `SKIP LOCKED`, Transactional Outbox, Dual Persistence (`postgres` vs `memory`), State ở Backend & Frontend |
| **[`03-judge-and-sandbox.md`](docs/guide/03-judge-and-sandbox.md)** | Judge Worker & C++17 Sandbox: Vòng đời worker, Lease Heartbeat & Fencing, `docker-socket-proxy`, `sandbox-exec.c`, 9 lớp cô lập tối thiểu (`attacks/00..09b`), Verdict mapping & `HttpCheckerClient` |
| **[`04-constraint-checker.md`](docs/guide/04-constraint-checker.md)** | Python Constraint Checker: Pipeline 4 tầng (`hard_rules.py` AST → `sanitizer.py` → `semantic_checker.py` + `llm_client.py` → `guardrails.py`), kỹ thuật ép JSON (`tool_use`), chống Prompt Injection & bộ Eval |
| **[`05-frontend-web.md`](docs/guide/05-frontend-web.md)** | React 18 + Vite 5 SPA & Nginx: `ApiClientProvider` (`http`/`mock`), `AuthProvider` single-flight refresh, Custom Router, Map toàn bộ màn hình theo 4 role, SSE + Polling fallback, Syllabus Rule trên UI |
| **[`06-observability-deploy-load-ci.md`](docs/guide/06-observability-deploy-load-ci.md)** | Observability 7 nhóm KPI & Prometheus, Structured Log Redaction ở 3 service, 7-span Distributed Tracing, SLO Alerts & Webhook, Production Deploy & Rollback, Load Test 80 bài (`load/`), CI/CD & Bảng biến môi trường đầy đủ |
| **[`07-local-dev-and-gotchas.md`](docs/guide/07-local-dev-and-gotchas.md)** | Hướng dẫn cài đặt, chạy dev, test offline, eval, E2E walkthrough, Load test và danh sách chi tiết **tất cả Gotchas / Bugs tiềm ẩn / Technical Debt** phát hiện trực tiếp trong code |
| **[`08-end-to-end-flows.md`](docs/guide/08-end-to-end-flows.md)** | Sơ đồ `sequenceDiagram` chi tiết cho 3 luồng xuyên suốt nhiều service: (1) Nộp bài → Sandbox → Checker → Trace → SSE, (2) TA Review → Publish → Appeals, (3) Observability & SLO Alerts |
| **[`09-architecture-decisions-adr.md`](docs/guide/09-architecture-decisions-adr.md)** | 6 Quyết định Kiến trúc & Đánh đổi (ADR): Postgres Outbox vs Redis, `sandbox-exec.c` zero-mount vs Judge0, SQL thuần vs ORM, tách `checker`, per-constraint LLM + `tool_use`, dual `Http`/`Mock` client |
| **[`10-security-and-threat-model.md`](docs/guide/10-security-and-threat-model.md)** | Ranh giới tin cậy, Ma trận mối đe dọa STRIDE toàn hệ thống và phân tích chi tiết 2 Sự cố Bảo mật đã xác minh (`2026-11-11`: fixture token bypass & cross-lab idempotency replay) |
| **[`11-testing-and-faq-traceability.md`](docs/guide/11-testing-and-faq-traceability.md)** | Tháp kiểm thử 320+ offline tests + Docker attack suite + E2E, bản đồ toàn bộ file test và Ma trận Truy vết 1-1 (`FAQ-01`..`FAQ-14` & Syllabus Rule ↔ Code ↔ Test) |
| **[`12-operations-and-troubleshooting-runbook.md`](docs/guide/12-operations-and-troubleshooting-runbook.md)** | Sổ tay vận hành VPS thực chiến: Triage 60s, xử lý bài kẹt `QUEUED`/`JUDGING`, phân tích 7 mã `unsure`, secret rotation, chuẩn bị Load Test 80 bài, backup/restore & rollback |
| **[`13-developer-extension-playbook.md`](docs/guide/13-developer-extension-playbook.md)** | Playbook từng bước cho dev mới: công thức thêm API endpoint chuẩn RFC 9457 + dual persistence, thêm migration SQL zero-downtime, và mở rộng AST Hard Rule / Prompt LLM không vi phạm anti-overfit |

---

## 1. Tổng quan Hệ thống & Nghiệp vụ

**LeeTKOB** (*CSC13114 — Advanced Web Application Development*) là nền tảng chấm bài lập trình **C++17** tự động (Online Judge) kết hợp **kiểm tra ràng buộc thuật toán và cấu trúc code** bằng **C++ AST (`tree-sitter`) + LLM**, áp dụng quy trình **Human-in-the-Loop** (TA duyệt trước khi công bố điểm).

### 1.1 Các vai trò trong hệ thống (`users.role`)

| Vai trò | Phạm vi quyền hạn thực tế |
| :--- | :--- |
| **`ADMIN`** | Tạo lớp học, gán TA vào lớp, xem danh sách users (`GET /users`), sử dụng hầu hết API quản trị/duyệt bài (ngoại trừ `POST /labs` chỉ dành cho `TA`), xem toàn bộ Observability/Traces/Logs/Alerts và kích hoạt đánh giá SLO (`POST /admin/alerts/evaluate`). |
| **`TA`** *(Trợ giảng)* | Tạo lab trong lớp được phân công (`class_staff`), upload bộ test `.zip`, thêm/sửa ràng buộc (`FAQ-07`), thêm sinh viên vào lớp, xem hàng chờ duyệt (`review-queue`), duyệt finding, chấm điểm tay (`manual-score`), công bố điểm (`publish`), giải quyết khiếu nại (`appeals`). |
| **`STUDENT`** *(Sinh viên)* | Tự đăng ký tài khoản (`POST /auth/register`), vào lớp bằng `inviteCode`, xem đề/ràng buộc/test mẫu, nộp bài C++17 nhiều lần trước hạn, theo dõi kết quả chấm test realtime qua SSE, xem điểm & khoản trừ sau Publish, gửi khiếu nại 1 lần trong 7 ngày. |
| **`OBSERVER`** *(PA#5)* | Tài khoản **chỉ đọc (Read-Only)** dành cho giám sát vận hành (`GET /admin/observability`, `/admin/metrics`, `/admin/logs`, `/admin/traces/:id`, `/admin/alerts`). Bị chặn (`403 Forbidden`) ở mọi thao tác ghi (kể cả `POST /admin/alerts/evaluate`) và mọi route lớp/lab/bài nộp. |

### 1.2 Quy tắc nghiệp vụ cốt lõi (`docs/proposal/FAQ.md` & PA#3 Syllabus Rule)

1. **Tách quyền theo lớp (`FAQ-01`)**: Mọi tài nguyên lớp/lab đều kiểm tra quyền sở hữu trên server (chống IDOR).
2. **Bài nộp cuối cùng trước hạn (`FAQ-02`, `FAQ-03`)**: So hạn nộp theo `receivedAt` do Gateway chụp trước khi parse JSON. Chỉ bài nộp cuối cùng của mỗi sinh viên trong lab (`is_counting = TRUE`) được tính điểm và đưa vào hàng chờ duyệt TA.
3. **Ẩn test I/O & Chỉ soát bài `AC` (`FAQ-02`, `FAQ-04`, `FAQ-05`)**: Sinh viên không bao giờ thấy input/output của hidden tests. Bài `WA`/`TLE`/`MLE`/`RE`/`CE` mặc định `0` điểm và **không gọi Checker** (TA có thể nhập điểm tay `0..10` kèm lý do).
4. **Phân tách Hard Rule & Semantic LLM + Chống Prompt Injection (`FAQ-06`, Syllabus Rule)**:
   - Ràng buộc dạng `"Do not use ..."` / `"Do not call ..."` với token trong backticks `` `...` `` được quyết định tất định 100% bằng AST (`hard_rules.py`), **không gọi LLM**.
   - Các ràng buộc ngữ nghĩa thuật toán mới gửi qua LLM sau khi đã xóa comment C++ (giữ nguyên số dòng) và ẩn danh PII sinh viên.
   - **LLM không bao giờ chấm điểm hay xuất mức trừ.** Mọi `violation`, mọi `unsure` (`FAQ-09`) và **10% làm tròn lên** số `pass` (`FAQ-10`, chọn đều bằng `HMAC-SHA256(sample_seed, findingId)`) đều vào hàng chờ TA (`PENDING_REVIEW`).
5. **Quyền ẩn trước Publish (`FAQ-08`, `FAQ-12`)**: Trước khi TA bấm `POST /labs/:labId/publish` (chỉ được phép sau `deadline`, đã chấm/soát xong toàn bộ bài `is_counting`, và `0` mục `PENDING_REVIEW`), sinh viên **chỉ thấy `overallVerdict` và `testVerdicts[]`**, tuyệt đối không thấy findings, bằng chứng hay điểm.
6. **Sửa ràng buộc (`FAQ-07`) & Khiếu nại (`FAQ-13`, `FAQ-14`)**: Sau `openedAt`, cấm thêm ràng buộc mới hoặc tăng mức trừ; sửa ràng buộc sẽ ghi audit lịch sử và tự động soát lại các bài `AC` đang tính. Sau Publish, sinh viên có 7 ngày gửi tối đa 1 khiếu nại cho mỗi khoản trừ; TA bác kèm lý do thì không được mở lại trên hệ thống.

---

## 2. Tech Stack & Thành phần Hệ thống

| Thành phần | Công nghệ & Phiên bản chính xác | File cấu hình |
| :--- | :--- | :--- |
| **Core API Gateway** | Node.js 22 (`node:22.14-alpine`), NestJS 11 (`^11.0.0`), TypeScript 5.7, Express, `@nestjs/jwt` (`HS256`), `pg` (`^8.23.1`), Jest, Supertest | [`gateway/package.json`](gateway/package.json), [`gateway/Dockerfile`](gateway/Dockerfile) |
| **Judge Worker** | Node.js 22 (`node:22.14-bookworm-slim`), TypeScript 5.7, `pg` (`^8.23.1`), `docker:27.5.1-cli`, Jest | [`judge/package.json`](judge/package.json), [`judge/Dockerfile`](judge/Dockerfile) |
| **C++17 Sandbox** | `gcc:12.4.0-bookworm` (`g++ -std=c++17 -O2`), POSIX C wrapper (`sandbox-exec.c`) | [`judge/sandbox/Dockerfile`](judge/sandbox/Dockerfile), [`judge/sandbox/sandbox-exec.c`](judge/sandbox/sandbox-exec.c) |
| **Constraint Checker** | Python 3.12 (`python:3.12-slim-bookworm`), `tree-sitter==0.27.0`, `tree-sitter-cpp==0.23.4`, stdlib `ThreadingHTTPServer` & `urllib.request`, Ruff, mypy, pytest | [`checker/pyproject.toml`](checker/pyproject.toml), [`checker/requirements.txt`](checker/requirements.txt), [`checker/Dockerfile`](checker/Dockerfile) |
| **Frontend (Web SPA)** | React 18.3, Vite 5.4, TypeScript 5.6, CSS Modules, `nginxinc/nginx-unprivileged:1.27-alpine`, Vitest, `happy-dom`, Testing Library | [`web/package.json`](web/package.json), [`web/Dockerfile`](web/Dockerfile), [`web/nginx.conf`](web/nginx.conf) |
| **Database & Queue** | PostgreSQL 16 (`postgres:16.4-alpine`) — 20 bảng chuẩn hóa (`0001`–`0007`), Durable Outbox `submission_jobs`, `LISTEN`/`NOTIFY` | [`docker-compose.yml`](docker-compose.yml), [`gateway/migrations/`](gateway/migrations/0001_init_pa3_schema.up.sql) |
| **Infra & Proxy** | `tecnativa/docker-socket-proxy:0.3.0`, `caddy:2.8.4-alpine` (HTTPS Let's Encrypt), `load/Dockerfile` (`node:22.14-alpine`) | [`docker-compose.prod.yml`](docker-compose.prod.yml), [`deploy/Caddyfile`](deploy/Caddyfile), [`load/Dockerfile`](load/Dockerfile) |
| **3rd-Party LLM API** | **Anthropic Messages API** (mặc định `claude-haiku-4-5-20251001`, proxy `https://api.mwapi.dev`); fallback **Google Gemini** (`gemini-3.1-flash-lite-preview`); hỗ trợ offline `MODEL_OFF=1` | [`checker/src/llm_client.py`](checker/src/llm_client.py) |

---

## 3. Sơ đồ Kiến trúc Tổng thể (High-Level Architecture)

```mermaid
flowchart TB
    User["Trình duyệt (Student / TA / Admin / Observer)"]
    LoadContainer["Load Runner Container (load/Dockerfile)\n80 concurrent students · zero mounts"]

    subgraph Edge["Tầng Edge & Reverse Proxy"]
        Caddy["Caddy 2.8.4 (:80 / :443)\nAuto HTTPS + Security Headers\nUnbuffered SSE (flush_interval -1)"]
        Nginx["Web Container — Nginx Unprivileged (:8080)\nReact SPA Static + /api/* Reverse Proxy"]
    end

    subgraph AppNet["Docker Network: default"]
        Gateway["Gateway — NestJS 11 (:3000)\nREST /v1 API · SSE · RFC 9457 · SLO Engine · Metrics"]
        PG[("PostgreSQL 16.4\n20 bảng chuẩn hóa (0001..0007)\n+ Outbox Queue + Traces/Logs/Alerts\n+ LISTEN / NOTIFY")]
        Worker["Judge Worker — Node.js 22\n(Cấm tuyệt đối LLM API Keys)\nClaim SKIP LOCKED · Trace Spans · Cost Caps"]
        Checker["Constraint Checker — Python 3.12 (:8000)\n(DUY NHẤT giữ LLM API Keys)\nAST Hard Rules -> Sanitizer -> LLM -> Guardrails"]
    end

    subgraph SandboxCtrl["Docker Network: sandbox_ctrl (internal: true)"]
        DockerProxy["docker-socket-proxy:0.3.0 (:2375)\nChỉ cấp CONTAINERS/POST/START/STOP/IMAGES\nCấm VOLUMES/EXEC/SECRETS/SYSTEM"]
    end

    subgraph Isolated["Ephemeral Sandbox Containers (--network none, non-root 65534, read-only)"]
        CmpBox["leetkob-cpp-sandbox:pa3\nsandbox-exec compile (g++ -std=c++17 -O2)"]
        RunBox["leetkob-cpp-sandbox:pa3\nsandbox-exec run (1 container / 1 test)"]
    end

    LLM["Anthropic API (api.mwapi.dev) / Gemini API"]
    Webhook["External Alert Webhook (Optional)"]

    User -->|"HTTPS (Prod) / HTTP :8080 (Dev)"| Caddy
    LoadContainer -->|"HTTPS Burst 80x"| Caddy
    Caddy -->|"HTTP + Unbuffered SSE"| Nginx
    Nginx -->|"/api/* -> gateway:3000"| Gateway
    Gateway <-->|"SQL + Outbox + Traces/Logs"| PG
    PG -.->|"NOTIFY submission_updates"| Gateway
    Gateway -.->|"SSE text/event-stream"| User
    Gateway -.->|"SLO FIRING/RESOLVED POST"| Webhook

    PG -.->|"NOTIFY submission_jobs_ready"| Worker
    Worker <-->|"SKIP LOCKED + Upsert Verdicts/Spans/Logs"| PG
    Worker -->|"DOCKER_HOST=tcp://docker-proxy:2375"| DockerProxy
    DockerProxy -.->|"Spawn / Inspect / Force-rm"| CmpBox
    DockerProxy -.->|"Spawn / Inspect / Force-rm"| RunBox
    Worker -->|"HTTP POST /check (X-Request-Id)"| Checker
    Checker -->|"HTTPS (tool_use, temp=0.0)"| LLM
```

---

## 4. Cấu trúc Monorepo & Quy ước Cốt lõi

### 4.1 Tổ chức thư mục chính

```text
LeeTKOB_AWAD/
├── package.json              # npm workspaces: ["gateway", "web", "judge"] + scripts root
├── docker-compose.yml        # Stack đầy đủ: postgres, migrate, seed, gateway, web, checker, docker-proxy, judge-worker
├── docker-compose.prod.yml   # Production overlay: khóa port gateway, bind loopback web, thêm Caddy HTTPS, chỉnh cap worker
├── .env.example              # Mẫu biến môi trường (giá trị rỗng)
├── AGENTS.md                 # Quy tắc AI Assistant (3-tier permissions, Never rules, Workflow)
├── AI-LOG.md                 # Nhật ký sử dụng AI theo chuẩn môn học
├── gateway/                  # NestJS 11 Core API + 7 cặp SQL migrations + Contract & Hardening tests
├── judge/                    # Standalone Queue Worker + Hardened C++17 Sandbox + 11 Attack tests
├── checker/                  # Python 3.12 Constraint Checker + AST Hard Rules + Eval CLI + pytest
├── web/                      # React 18 + Vite 5 SPA + Nginx config + Vitest suite
├── load/                     # Container Load Test 80 bài nộp đồng thời + unit tests + RESULT.md
├── deploy/                   # Caddyfile, deploy.sh (backup + tag :previous), rollback.sh, .env.prod.example
├── scripts/                  # run-check.mjs, verify-n1-worker.mjs, e2e-pa3-flow.mjs, e2e-live-attacks.mjs, e2e-pa5-walkthrough.mjs
├── docs/
│   ├── contract/             # Đặc tả API & nội bộ chuẩn hóa (Contract-First)
│   ├── proposal/             # Proposal & FAQ-01..FAQ-14
│   ├── rubric/ & task/       # Rubrics PA3/PA4/PA5 & bảng phân chia công việc
│   ├── evidence/             # Minh chứng CI, gitleaks, real-model eval runs
│   └── guide/                # Bộ tài liệu kiến trúc & vận hành chuyên sâu (01..13)
├── leetkob-eval/             # Dev set bất biến của giảng viên (47 bài, 102 cặp, check SHA-256 trong CI)
└── leetkob-eval-team/        # Bộ eval tự biên soạn của nhóm (2 bài, 12 solutions, 24 cặp)
```

### 4.2 Các nguyên tắc thiết kế & kỹ thuật xuyên suốt

1. **Contract-First & RFC 9457 (`docs/contract/`)**: Mọi lỗi HTTP của Gateway đều trả `Content-Type: application/problem+json` với 5 trường chuẩn (`type`, `title`, `status`, `detail`, `instance`) + mảng `errors[]` khi validate nhiều trường, không bao giờ lộ SQL/stack trace ở lỗi `500`.
2. **Không dùng Redis — Hợp nhất lên PostgreSQL 16**: Dùng bảng `submission_jobs` làm **Transactional Outbox** (`FOR UPDATE SKIP LOCKED` + `LISTEN/NOTIFY`) và `idempotency_records` (TTL 24h) trong cùng transaction tạo tài nguyên để triệt tiêu hoàn toàn lỗi *dual-write* giữa DB và queue/cache.
3. **Không giữ DB Transaction qua Network/Sandbox I/O**: Worker luôn chia thành các transaction cực ngắn (*claim* → chạy Docker/HTTP ngoài transaction → *record* có kiểm tra `locked_by` fencing).
4. **Đơn vị số nguyên cho điểm & tiền**: Điểm và mức trừ `[0, 10]` lưu dưới dạng integer **centipoints** `[0, 1000]`; chi phí LLM lưu dạng `BIGINT` **microdollars** (`estimated_cost_micros`).
5. **Dual Persistence (`postgres` vs `memory`)**: Toàn bộ test unit/contract của `gateway` và `judge` chạy 100% offline trên In-Memory Adapter (và `MockApiClient` trên `web`), không cần DB hay API key thật.
6. **Chống rò rỉ Secret & PII đa tầng**: LLM API keys chỉ nằm trong `checker`; `judge-worker` tự crash lúc boot nếu thấy LLM key trong `env`; cả 3 service (`gateway`, `judge-worker`, `checker`) đều chạy bộ **Log Redactor** xóa API key, JWT, connection string, source code, prompt và PII sinh viên trước khi xuất log hoặc lưu DB.
7. **Quality Gate thống nhất (`scripts/run-check.mjs`)**: 4 lệnh `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run test` chạy giống hệt nhau ở máy local và GitHub Actions (bao gồm cả `load/load-test.spec.mjs`).

---

## 5. Khởi chạy nhanh (Quick Start)

```bash
# 1. Cài đặt Node workspaces & Python dev tools
npm ci
python3 -m pip install -r checker/requirements-dev.txt
cp .env.example .env   # Điền DATABASE_PASSWORD, JWT_SECRET (>= 32 bytes), MODEL_OFF=1 (hoặc ANTHROPIC_API_KEY)

# 2. Build C++17 sandbox image & khởi động full stack qua Docker Compose
docker compose --profile build-only build cpp-sandbox
ALLOW_DEMO_SEED=true docker compose up -d --build

# 3. Kiểm tra 4 cổng chất lượng (100% offline)
npm run lint && npm run format:check && npm run typecheck && npm run test
```

> 👉 Xem chi tiết từng thành phần tại [`docs/guide/01-gateway-api.md`](docs/guide/01-gateway-api.md) đến [`docs/guide/13-developer-extension-playbook.md`](docs/guide/13-developer-extension-playbook.md).
