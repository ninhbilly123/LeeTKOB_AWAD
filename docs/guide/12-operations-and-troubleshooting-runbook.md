# 12. Sổ tay Vận hành & Xử lý Sự cố Thực chiến (Operations & Troubleshooting Runbook)

> **Đối tượng:** Thành viên trực vận hành VPS Production (`deploy/`), chạy kiểm thử chịu tải 80 bài (`load/`), hoặc chẩn đoán lỗi trên môi trường Docker Compose.

---

## 1. Kiểm tra Sức khỏe Nhanh (60-Second Health Triage)

Khi nghi ngờ hệ thống có bất thường trên VPS, chạy ngay chuỗi lệnh sau từ thư mục gốc repo:

```bash
COMPOSE="docker compose -f docker-compose.yml -f docker-compose.prod.yml"

# 1. Trạng thái tất cả containers (phải là healthy, riêng gateway-migrate/seed là Exited (0))
$COMPOSE ps -a

# 2. Kiểm tra Nginx, Gateway DB connectivity và phiên bản commit đang chạy
curl -sf http://127.0.0.1:8080/healthz
curl -sf http://127.0.0.1:8080/api/health
curl -sf http://127.0.0.1:8080/api/version

# 3. Xem 50 dòng structured JSON logs gần nhất của 3 service xử lý bài
$COMPOSE logs --tail=50 gateway judge-worker checker
```

---

## 2. Chẩn đoán & Khắc phục Các Sự cố Điển hình

### Sự cố A: Bài nộp bị kẹt mãi ở trạng thái `QUEUED` hoặc `JUDGING`
1. **Kiểm tra độ sâu hàng đợi:** Mở `/admin/observability` (bằng tài khoản `ADMIN` hoặc `OBSERVER`) xem `queue.judgePending`, `queue.judgeProcessing`, `queue.oldestPendingAgeSec`.
2. **Nguyên nhân 1 — Chưa build image `leetkob-cpp-sandbox:pa3`:**
   - Dấu hiệu trong log `judge-worker`: `Unable to find image 'leetkob-cpp-sandbox:pa3'` (lỗi hạ tầng Docker exit `125` khiến job chuyển sang retry → `JUDGE_ERROR`).
   - Khắc phục:
     ```bash
     docker compose --profile build-only build cpp-sandbox
     ```
3. **Nguyên nhân 2 — `judge-worker` không gọi được `docker-proxy`:**
   - Kiểm tra `docker compose ps docker-proxy` và đảm bảo `judge-worker` có cả 2 mạng `default` và `sandbox_ctrl`.
4. **Nguyên nhân 3 — Worker bị kill đột ngột khi đang giữ lease:**
   - Không cần sửa DB bằng tay! Bộ quét `requeueStaleJobs` sẽ tự động thu hồi mọi job `PROCESSING` có `locked_at` cũ hơn `STALE_JOB_AFTER_SEC` (mặc định `120s`, quét mỗi `30s` hoặc ngay khi khởi động lại `judge-worker`).

---

### Sự cố B: Tỉ lệ `unsure` tăng đột biến trong Hàng chờ TA
Mở `/admin/observability` xem bảng phân rã **`unsure.byReason`** (7 mã `FAQ-09`):

| Mã `unsureReason` tăng cao | Nguyên nhân gốc | Cách xử lý |
| :--- | :--- | :--- |
| **`COST_CAP_EXCEEDED`** | Chạm trần `MAX_LLM_CALLS_PER_LAB` (lưu ý `docker-compose.prod.yml` đặt mặc định **`25`**!), `MAX_LLM_COST_USD_PER_LAB` (`$2.0`), hoặc `MAX_LLM_COST_USD_TOTAL` (`$100.0`) | Tăng `MAX_LLM_CALLS_PER_LAB=200` (hoặc `MAX_LLM_COST_USD_PER_LAB`) trong `.env` rồi recreate `gateway` + `judge-worker` |
| **`MODEL_OFF`** | Biến `MODEL_OFF=1` đang bật trên container `checker` | Đổi `MODEL_OFF=0` trong `.env` và recreate `checker` |
| **`PROVIDER_ERROR`** | Sai/hết hạn `ANTHROPIC_API_KEY`, hết tiền trên `api.mwapi.dev`, hoặc lỗi mạng/HTTP 5xx sau 4 lần retry | Xem `$COMPOSE logs --tail=50 checker` (`event: "check_completed"` / `callStatus`); kiểm tra quota API key |
| **`TIMEOUT`** | Mạng tới `api.mwapi.dev` chậm hoặc 1 bài có nhiều semantic constraints làm cạn `CHECKER_TIMEOUT_MS` | Tăng `CHECKER_TIMEOUT_MS=60000` trên `judge-worker` hoặc giảm nhẹ `CHECKER_MIN_INTERVAL_MS` nếu đang đặt quá cao |
| **`SCHEMA_INVALID`** / **`EVIDENCE_MISMATCH`** | Proxy/model trả sai định dạng hoặc trích dẫn dòng comment/ngoài biên | Tra cứu `submissionId` trên **Trace Waterfall** ở `/admin/observability` để xem model ID thực tế đã trả lời |

---

### Sự cố C: Upload file `.zip` Test Cases (`C2`) báo lỗi `413 Payload Too Large` trên HTTPS
- Nếu file `.zip` nặng từ **1 MB đến 2 MB**: nguyên nhân do [`deploy/Caddyfile`](../../deploy/Caddyfile) hiện đặt `request_body { max_size 1MB }` (trong khi Nginx và Gateway cho phép `2 MiB`).
- Giải pháp tạm thời khi vận hành: nén gọn bộ test `< 1 MB`, hoặc nâng `max_size 3MB` trong `deploy/Caddyfile` rồi `docker compose ... restart caddy`.

---

### Sự cố D: Stream SSE không nhảy realtime mà phải đợi hoặc rơi về Polling
- Kiểm tra reverse proxy đứng trước (ví dụ Cloudflare Proxy cam hoặc Nginx ngoài): đảm bảo không bật response buffering/gzip trên đường dẫn `/api/submissions/*/events` và `/api/labs/*/submissions/*/events`.
- Trên hệ thống chuẩn của repo, cả [`deploy/Caddyfile`](../../deploy/Caddyfile) (`flush_interval -1`) và [`web/nginx.conf`](../../web/nginx.conf) (`proxy_buffering off`) đều đã tắt đệm cho SSE. Ngay cả khi mạng chặn giữ kết nối dài, `StudentLabSolvePage` vẫn tự động fallback sang polling `1200ms`.

---

## 3. Quy trình Xoay vòng Khóa Bí mật (Secret Rotation)

Theo [`docs/engineering-rules.md §4`](../engineering-rules.md), nếu nghi ngờ lộ bất kỳ khóa nào:

1. **Xoay vòng `ANTHROPIC_API_KEY` (hoặc `GEMINI_API_KEY`):**
   - Thu hồi (revoke) key cũ ngay trên trang quản trị nhà cung cấp và tạo key mới.
   - Cập nhật key mới vào `.env` trên VPS (và GitHub Repository Secrets cho CI `eval-gate`).
   - Chỉ cần khởi động lại duy nhất container `checker` (zero downtime cho web/gateway):
     ```bash
     docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --no-deps checker
     ```
2. **Xoay vòng `JWT_SECRET`:**
   - Sinh secret mới `openssl rand -hex 48` (>= 32 bytes), cập nhật vào `.env`.
   - Khởi động lại `gateway` và thu hồi toàn bộ `refresh_tokens` cũ trong DB để ép đăng nhập lại sạch sẽ:
     ```bash
     docker compose -f docker-compose.yml -f docker-compose.prod.yml exec -T postgres \
       psql -U leetkob -d leetkob -c "UPDATE refresh_tokens SET revoked_at = NOW() WHERE revoked_at IS NULL;"
     docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --no-deps gateway
     ```
3. Ghi nhận sự kiện xoay vòng vào [`AI-LOG.md`](../../AI-LOG.md).

---

## 4. Checklist Chuẩn bị Trước Khi Chạy Load Test 80 Bài trên VPS (`PA#5`)

Trước khi bắn [`leetkob-load:pa5`](../../load/Dockerfile) vào VPS công khai:

1. **Kiểm tra RAM & cgroup swap trên Linux VM:** Đảm bảo `docker info` không cảnh báo thiếu swap limit và ổ đĩa còn trống `>= 5 GB`.
2. **Đặt `MAX_LLM_CALLS_PER_LAB` phù hợp mục tiêu đo:**
   - Trong `.env` trên VPS, đặt rõ `MAX_LLM_CALLS_PER_LAB=200` trên cả `gateway` và `judge-worker` nếu muốn toàn bộ 80 bài `AC` đều gọi LLM thật (thay vì chạm mức mặc định `25` của `docker-compose.prod.yml`).
3. **Đảm bảo đã seed bộ tài khoản chấm điểm PA#5:**
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.prod.yml exec -T gateway \
     node dist/persistence/seed-grading.cli.js --public-url "https://<PUBLIC_DOMAIN>" > ACCESS.md
   chmod 600 ACCESS.md
   ```
   *(Kiểm tra `git status` để chắc chắn `ACCESS.md` được `.gitignore` ẩn hoàn toàn.)*
4. Mở sẵn trang `/admin/observability` bằng tài khoản `marking_observer` (bật `Tự động làm mới 10s`) để chụp ảnh màn hình lúc queue đạt đỉnh theo yêu cầu của [`load/RESULT.md`](../../load/RESULT.md).

---

## 5. Quy trình Sao lưu, Khôi phục DB & Rollback Khẩn cấp

- **Rollback ứng dụng trong `< 15 giây` (giữ nguyên DB khi migration là expand-only):**
  ```bash
  ./deploy/rollback.sh
  ```
- **Hoàn tác 1 bước migration SQL vừa chạy (nếu cần):**
  ```bash
  docker compose -f docker-compose.yml -f docker-compose.prod.yml run --rm --no-deps \
    gateway node dist/persistence/migrate.cli.js down
  ```
- **Khôi phục bản backup đầy đủ trước khi deploy (`deploy/deploy.sh` tự tạo sẵn trong `deploy/backups/`):**
  ```bash
  cat deploy/backups/previous-release.env
  docker compose -f docker-compose.yml -f docker-compose.prod.yml exec -T postgres \
    pg_restore -U leetkob -d leetkob --clean --if-exists < deploy/backups/<ten-file>.dump
  ```
