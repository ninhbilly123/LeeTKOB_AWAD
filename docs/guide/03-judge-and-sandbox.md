# 03. Judge Worker & Hardened C++17 Sandbox (`judge/`)

> **Thư mục mã nguồn:** `judge/`  
> **Vai trò:** Consumer độc lập đọc hàng đợi `submission_jobs` từ PostgreSQL 16, biên dịch và chạy code C++17 của sinh viên trong container sandbox cô lập 9 lớp, gọi nội bộ tới Python `checker` cho các bài `AC`, ghi nhận span distributed trace + structured logs, và áp đặt các trần chi phí LLM.

---

## 1. Cấu hình, Bảo mật Khởi động & Healthcheck

### 1.1 Fail-Fast Security Guard ([`judge/src/config.ts`](../../judge/src/config.ts), [`judge/src/main.ts`](../../judge/src/main.ts))
- **`loadLocalEnv()`**: Khi chạy local ngoài Docker, đọc `.env` hoặc `../.env` nhưng **chỉ nạp allowlist 21 khóa** (`ALLOWED_LOCAL_ENV_KEYS`), lọc bỏ hoàn toàn mọi LLM key.
- **`loadWorkerConfig()`**:
  1. **Cấm LLM API keys**: Nếu trong `process.env` tồn tại bất kỳ biến nào thuộc `ANTHROPIC_API_KEY`, `LLM_API_KEY`, `GEMINI_API_KEY`, `MODEL_API_KEY`, `GOOGLE_API_KEY` (không rỗng) → **ném `Security violation` và crash ngay lúc khởi động**.
  2. **Cấm `ProcessSandboxRunner` trên Production**: Nếu `NODE_ENV === 'production'` mà `SANDBOX_MODE !== 'docker'` → **ném `Security violation`**.

### 1.2 Container & File Heartbeat Healthcheck ([`judge/Dockerfile`](../../judge/Dockerfile))
- Build 3 stage: `builder` (`node:22.14-bookworm-slim`) → `docker-cli` (`docker:27.5.1-cli`, chỉ copy binary `/usr/local/bin/docker`) → `runner` (`node:22.14-bookworm-slim`, chạy dưới `USER node`).
- Mỗi `15s`, `main.ts` kiểm tra `worker.isRunning()` và chạy `jobStore.ping()` (`SELECT 1`); nếu thành công mới ghi timestamp epoch ms hiện tại vào `HEALTH_FILE_PATH` (mặc định `/tmp/judge-worker.healthy`).
- Docker `HEALTHCHECK` đọc file này và chỉ báo `healthy` khi timestamp mới hơn `45000ms`.
- Khi nhận `SIGTERM`/`SIGINT`: xóa file health → `worker.stop()` (chờ toàn bộ slot đang chạy hoàn tất qua `Promise.allSettled`) → `jobStore.close()` → thoát `0`.

---

## 2. Kiến trúc Queue Consumer & Vòng đời Job (`judge/src/queue/`)

### 2.1 Concurrency, Stage Priority & Lease Heartbeat ([`judge/src/queue/worker.ts`](../../judge/src/queue/worker.ts))
- **Wakeup kép:** Kết nối `pg.Client` chuyên dụng `LISTEN submission_jobs_ready` (auto-reconnect sau `2000ms`) kết hợp fallback polling mỗi `WORKER_POLL_INTERVAL_MS` (`1000ms`).
- **Concurrency (`1..8`, mặc định `2` trong Compose):**
  - Khi `WORKER_CONCURRENCY > 1`, các slot được đánh số `slotIdx`: slot **chẵn** ưu tiên lấy job `JUDGE` trước (giúp sinh viên nhận kết quả test nhanh), slot **lẻ** ưu tiên lấy job `CHECK` trước (tránh ùn tắc hàng chờ TA), sau đó fallback sang stage còn lại nếu rỗng.
- **Lease Renewal Heartbeat:** Trong suốt thời gian chạy sandbox hoặc gọi checker, `startLeaseHeartbeat()` gia hạn `locked_at = NOW()` mỗi `staleJobAfterSec / 3` (~`40s` với ngưỡng `120s`).
- **Chống Zombie Worker (`locked_by` Fencing):** Khi cập nhật kết quả ở `recordJudgeResult`, `recordCheckerResult`, hoặc `recordJobFailure`, điều kiện `WHERE status = 'PROCESSING' AND locked_by = $workerId` được kiểm tra đầu tiên; nếu `rowCount === 0` (job đã quá hạn và bị worker khác thu hồi), transaction `ROLLBACK` ngay lập tức.

### 2.2 Vòng đời Job 2 chặng trên cùng 1 dòng `submission_jobs`

```mermaid
stateDiagram-v2
    [*] --> JUDGE_PENDING: Gateway tạo submission + job
    JUDGE_PENDING --> JUDGE_PROCESSING: claimNextJob (SKIP LOCKED, attempts+=1) -> NOTIFY submission_updates
    JUDGE_PROCESSING --> JUDGE_PENDING: Lỗi Docker / Infra tạm thời (attempts < max_attempts)
    JUDGE_PROCESSING --> JUDGE_ERROR: Hết max_attempts hoặc stale quá hạn -> pipeline_status=JUDGE_ERROR + NOTIFY
    JUDGE_PROCESSING --> DONE_NON_AC: overallVerdict != AC -> checker_status=NOT_APPLICABLE + NOTIFY
    JUDGE_PROCESSING --> CHECK_PENDING: overallVerdict == AC -> đổi stage='CHECK', attempts=0, NOTIFY jobs_ready
    CHECK_PENDING --> CHECK_PROCESSING: claimNextJob(CHECK) -> Kiểm tra cost caps -> POST /check
    CHECK_PROCESSING --> CHECK_PENDING: Lỗi DB/Network retryable (attempts < max_attempts)
    CHECK_PROCESSING --> CHECK_FAILED_SAFE: Hết max_attempts -> Tự sinh unsure(PROVIDER_ERROR) + PENDING_REVIEW
    CHECK_PROCESSING --> DONE_AC: recordCheckerResult -> Lưu findings + model_call_logs + 10% pass sample (KHÔNG NOTIFY)
```

- **Safe Terminal Degradation (`FAQ-09`):** Nếu stage `CHECK` thất bại vĩnh viễn (`recordJobFailure` hoặc `requeueStaleJobs`), `PostgresJobStore` tự chèn finding `verdict = 'unsure'`, `unsure_reason = 'PROVIDER_ERROR'`, `review_status = 'PENDING_REVIEW'` cho mọi ràng buộc của lab (bảo toàn dòng đã có `ta_decision`) và đặt `checker_status = 'COMPLETED'` để bài `AC` không bao giờ biến mất khỏi hàng chờ TA.
- **Cost Caps Enforcement (`E3`, `I1`):** Trước khi gọi `checker`, `handleCheckJob()` gọi `getLlmUsageSummary(labId)` kiểm tra 3 ngưỡng từ `model_call_logs`:
  - `labCalls >= MAX_LLM_CALLS_PER_LAB` (`calls_per_lab`)
  - `labCostMicros >= MAX_LLM_COST_USD_PER_LAB * 1e6` (`usd_per_lab`)
  - `totalCostMicros >= MAX_LLM_COST_USD_TOTAL * 1e6` (`usd_total`)
  - Nếu chạm bất kỳ trần nào, truyền `costCapExceeded: true` sang `checker` (AST Hard Rules vẫn chạy bình thường; các ràng buộc semantic chuyển sang `unsure(COST_CAP_EXCEEDED)`).

---

## 3. Hardened C++17 Sandbox (`docker-runner.ts` & `sandbox-exec.c`)

### 3.1 Kiến trúc Zero-Mount & Docker Socket Proxy
- Để **tuyệt đối không gắn host volume** (`-v`) và không lộ Docker socket vào container chấm bài:
  1. `judge-worker` chỉ giao tiếp với `docker-proxy` (`tecnativa/docker-socket-proxy:0.3.0`) qua mạng nội bộ `sandbox_ctrl` (`internal: true`). Proxy chỉ mở `CONTAINERS=1, POST=1, ALLOW_START=1, ALLOW_STOP=1, INFO=1, IMAGES=1` và **tắt hết** `VOLUMES=0, NETWORKS=0, SECRETS=0, EXEC=0, SWARM=0, SYSTEM=0`.
  2. Container `leetkob-cpp-sandbox:pa3` ([`judge/sandbox/Dockerfile`](../../judge/sandbox/Dockerfile)) build từ `gcc:12.4.0-bookworm` kèm `.dockerignore` (`*`, `!Dockerfile`, `!sandbox-exec.c`), chạy dưới `USER 65534:65534` (`nobody:nogroup`) và entrypoint là binary C [`sandbox-exec`](../../judge/sandbox/sandbox-exec.c).
  3. Toàn bộ code nguồn, file ELF thực thi và dữ liệu test được truyền qua **`stdin`/`stdout` framing**:
     - **Compile (`sandbox-exec compile`)**: Nhận source C++ qua `stdin` (tối đa `128 KiB`), ghi `/tmp/solution.cpp`, fork tiến trình `g++ -std=c++17 -O2` (`RLIMIT_CPU=10s`, `RLIMIT_CORE=0`, `RLIMIT_FSIZE=32 MiB`, `clearenv()`), rồi stream file binary `/tmp/solution` (tối đa `32 MiB`) ra `stdout`.
     - **Run (`sandbox-exec run <cpu_sec> <output_limit_bytes>`)**: Đọc frame `"<binary_len>\n<ELF_bytes><test_input>"` từ `stdin` (tối đa `16 MiB` input), unlink file input ngay khi mở, chuyển hướng `stderr` chương trình sinh viên vào `/dev/null` (`FAQ-02`), fork + `execve` với môi trường tối giản (`PATH`, `HOME=/tmp`), lặp `wait4(-1, &st, 0, &ru)` để **thu hồi cả tiến trình con mồ côi** (chống fork-and-exit làm treo pipe), đo chính xác `cpu_ms`, `wall_ms`, `max_rss_kb` và in dòng thống kê `__LEETKOB_SANDBOX_STATS__` ra `stderr` của wrapper.

### 3.2 9 Lớp Cô lập Tối thiểu & Bộ Kiểm thử Tấn công (`judge/attacks/`)

| # | Yêu cầu cô lập | Cờ Docker & Cơ chế trong `docker-runner.ts` / `sandbox-exec.c` | Bài tấn công kiểm chứng (`judge/attacks/`) |
| :-: | :--- | :--- | :--- |
| **1** | Không truy cập mạng | `--network none` trên cả compile và run | [`01_network_egress.cpp`](../../judge/attacks/01_network_egress.cpp) (probe host IP & `1.1.1.1:53` → `RE`, 0 canary hits) |
| **2** | Giới hạn CPU time | `--cpus 1` + `RLIMIT_CPU` (`1..5s`, mặc định `1s`; compile `10s`) | [`02_cpu_time_limit.cpp`](../../judge/attacks/02_cpu_time_limit.cpp) (vòng lặp `volatile` → `TLE` < 4s) |
| **3** | Wall-clock diệt cả container | `setTimeout` (`wallTimeSec = max(cpu*3, 3)`, clamp `1..30s`) gọi `docker rm -f <container>`; `wait4(-1)` bắt orphan | [`03_wall_clock_container_kill.cpp`](../../judge/attacks/03_wall_clock_container_kill.cpp) (fork `sleep(60)` giữ stdout → `TLE` < 10s, 0 container sót) |
| **4** | Giới hạn RAM & tắt swap | `--memory <M>m --memory-swap <M>m` (`64..512m`) + `docker inspect .State.OOMKilled` | [`04_memory_no_swap_readback.cpp`](../../judge/attacks/04_memory_no_swap_readback.cpp) (cấp 384 MiB đọc lại chống `-O2` elision dưới 128m → `MLE`) |
| **5** | Giới hạn số tiến trình/luồng | `--pids-limit 16` (chạy, per `FAQ-05`) / `64` (compile) | [`05_fork_bomb_pids.cpp`](../../judge/attacks/05_fork_bomb_pids.cpp) (64 `fork()` → `RE`, 0 container sót) |
| **6** | Giới hạn output | Cắt stream stdout `1 MiB` (`docker rm -f` → `RE`), `RLIMIT_FSIZE = outputLimit + 4096` (`SIGXFSZ` 153 → `RE`) | [`06_output_flood.cpp`](../../judge/attacks/06_output_flood.cpp) (in 16 MiB → `RE`) |
| **7** | Non-root & hạ đặc quyền | `--user 65534:65534 --cap-drop ALL --security-opt no-new-privileges` | [`07_non_root_uid.cpp`](../../judge/attacks/07_non_root_uid.cpp) (check `getuid`/`setuid(0)` → `RE`) |
| **8** | Read-only rootfs, không mount host/socket | `--read-only --tmpfs /tmp:rw,exec,nosuid,nodev,size=32m`; cấm `-v`/`--mount`/`--privileged` | [`08_no_host_mount_or_docker_sock.cpp`](../../judge/attacks/08_no_host_mount_or_docker_sock.cpp) (probe `docker.sock` & `/proc/mounts` → `RE`) |
| **9** | Zero secrets | `.dockerignore` whitelist; không `-e`/`--env-file`; `buildSafeDockerCliEnv()` lọc env; `clearenv()` | [`09a_no_secrets_env_and_files.cpp`](../../judge/attacks/09a_no_secrets_env_and_files.cpp), [`09b_no_secrets_include.cpp`](../../judge/attacks/09b_no_secrets_include.cpp) |

### 3.3 Phân loại Verdict, So sánh Output & Cô lập lỗi Infra
- **Infra Error Isolation (`isDockerInfraError`):** Lỗi Docker CLI/daemon (`exitCode === 125` hoặc stderr khớp `DOCKER_INFRA_STDERR_RE`) luôn ném lỗi retryable để đưa job về retry hoặc `JUDGE_ERROR`, **không bao giờ bị phân loại nhầm thành `CE` hay `RE` của sinh viên**.
- **Thứ tự xét Verdict chạy test (`classifyRunOutcome`):**
  1. `timedOut` → `TLE`
  2. `outputExceeded || exitCode === 153` (`SIGXFSZ`) → `RE`
  3. `oomKilled` → `MLE`
  4. `exitCode === 152` (`SIGXCPU`) hoặc (`exitCode === 137` && `cpuMs >= cpuTimeSec * 900`) → `TLE`
  5. `exitCode !== 0` → `RE`
  6. `outputsMatch(stdout, expectedOutput)` → `AC` hoặc `WA`.
- **So sánh Output & Lọc Compile Error ([`judge/src/sandbox/output-compare.ts`](../../judge/src/sandbox/output-compare.ts)):**
  - `normalizeOutput()`: chuẩn hóa `\r\n`/`\r` → `\n`, xóa khoảng trắng/tab cuối mỗi dòng và các dòng trống cuối file (`FAQ-05`).
  - `scrubCompileOutput()`: xóa đường dẫn `/tmp` và cắt tối đa `16 KiB` (`FAQ-02`).

---

## 4. Giao tiếp HTTP với Checker ([`judge/src/checker/checker-http.client.ts`](../../judge/src/checker/checker-http.client.ts))

- Gửi `POST ${CHECKER_URL}/check` kèm header `X-Request-Id: <traceId>` (rút gọn ra khỏi body JSON).
- **Timeout Grace Buffer:** Nếu không truyền `timeoutSeconds`, tự tính `(timeoutMs - 3000) / 1000` (chừa 3 giây để `checker` tự kết thúc timeout nội bộ và trả về `callLogs` kiểm toán trước khi `AbortController` của worker ngắt kết nối).
- **Kiểm tra chéo & Safe Fallback:** `validateCheckerResponse()` kiểm tra từng finding (`evidence` không rỗng khi `violation`, `unsureReason` thuộc 7 mã hợp lệ khi `unsure`, khớp 1-1 danh sách constraints). Mọi lỗi HTTP 5xx, timeout, hoặc sai schema đều tự tạo fallback `unsure` (`PROVIDER_ERROR`, `TIMEOUT`, `SCHEMA_INVALID`) thay vì làm hỏng job.
