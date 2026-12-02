# LeeTKOB Public Deployment Guide (PA#4 Task N2 — Handover for Khoa)

Hướng dẫn triển khai toàn bộ hệ thống **LeeTKOB** (`postgres`, `gateway-migrate`, `gateway-seed`, `gateway`, `web`, `checker`, `docker-proxy`, `judge-worker`, `leetkob-cpp-sandbox:pa3` + TLS reverse proxy) ra URL công khai HTTPS để phục vụ chấm **PA#4 Tiêu chí 3 & 4** và nhóm **Red-Team**.

---

## 1. Yêu cầu máy chủ (VPS / Cloud VM)

- **Hệ điều hành:** Ubuntu 22.04 LTS hoặc Ubuntu 24.04 LTS (x86_64 / ARM64 đều build được từ source).
- **Cấu hình tối thiểu:** `2 vCPU`, `2 GB RAM` (khuyến nghị `4 GB RAM` để chạy đồng thời build + sandbox C++17), `>= 20 GB` ổ đĩa trống.
- **Phần mềm:** Docker Engine >= 24 + Docker Compose plugin (`docker compose version`), `git`, `curl`, Node.js 22 (tùy chọn nếu muốn chạy script E2E ngay trên server).
- **Kiểm tra cgroup memory+swap trên Linux VM:**
  ```bash
  docker info 2>&1 | grep -i "swap" || echo "OK: no swap-limit warning"
  ```
  *(Nếu thấy cảnh báo `WARNING: No swap limit support`, bật `cgroup_enable=memory swapaccount=1` trong GRUB rồi reboot để sandbox C++17 ép `--memory-swap` đúng chuẩn PA#3/PA#4.)*

### Mở tường lửa (UFW + Security Group / Cloud Firewall)

Chỉ mở đúng 3 cổng (`22`, `80`, `443`). **Tuyệt đối không mở** `3000`, `5432`, `8000`, `8080`, `2375` ra ngoài:

```bash
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
sudo ufw status
```

---

## 2. Chọn cách cấp URL HTTPS công khai

### Phương án A (Khuyến nghị) — VPS có IP công khai + Caddy HTTPS tự động

- **Nếu đã có tên miền riêng** (ví dụ `leetkob.example.com`): trỏ bản ghi DNS `A` về IP công khai của VM.
- **Nếu CHƯA có tên miền riêng (miễn phí 100%):** dùng wildcard DNS **`sslip.io`**. Ví dụ IP VM là `203.0.113.10` → đặt:
  - `PUBLIC_DOMAIN=leetkob.203-0-113-10.sslip.io`
  - `CORS_ORIGINS=https://leetkob.203-0-113-10.sslip.io`
  Caddy (`caddy:2.8.4-alpine` trong [`docker-compose.prod.yml`](../docker-compose.prod.yml)) sẽ tự xin chứng chỉ **Let's Encrypt HTTPS thật** trong ~5–10 giây và tự gia hạn.

### Phương án B — Không mở được port 80/443 (Cloudflare Named Tunnel)

Nếu máy chạy sau NAT hoặc không có port 80/443 công khai:
1. Chạy `./deploy/deploy.sh` với `DEPLOY_MODE=tunnel` (không chạy Caddy; `web` chỉ lắng nghe `127.0.0.1:8080`).
2. Cài `cloudflared` và tạo **Named Tunnel** cố định trỏ `https://<subdomain-cua-ban>` → `http://127.0.0.1:8080` *(tránh Quick Tunnel `trycloudflare.com` vì đổi URL mỗi lần restart)*.

---

## 3. Các bước Deploy (Copy-Paste chạy trên VM)

```bash
# 1. Clone repo (hoặc git pull mới nhất trên main)
git clone https://github.com/ninhbilly123/LeeTKOB_AWAD.git
cd LeeTKOB_AWAD
git checkout main && git pull --ff-only origin main

# 2. Tạo file .env từ mẫu production (file .env đã nằm trong .gitignore — không bao giờ commit)
cp deploy/.env.prod.example .env
chmod 600 .env

# Sinh sẵn JWT_SECRET (48 bytes) và DATABASE_PASSWORD (24 bytes)
echo "JWT_SECRET suggestion:        $(openssl rand -hex 48)"
echo "DATABASE_PASSWORD suggestion: $(openssl rand -hex 24)"
```

Mở `.env` (`nano .env`) và điền đủ các giá trị khuyến nghị:

```env
# Thay bằng domain thật hoặc leetkob.<ip-voi-dau-gach>.sslip.io
PUBLIC_DOMAIN=leetkob.203-0-113-10.sslip.io
CORS_ORIGINS=https://leetkob.203-0-113-10.sslip.io

NODE_ENV=production
PORT=3000
JWT_SECRET=<dan-chuoi-96-ky-tu-hex-tu-openssl>
PERSISTENCE_MODE=postgres
ALLOW_DEMO_SEED=true

DATABASE_USER=leetkob
DATABASE_PASSWORD=<dan-chuoi-48-ky-tu-hex-tu-openssl>
DATABASE_NAME=leetkob
DATABASE_PORT=5432
DB_POOL_MAX=15

# CHỈ container checker nhận LLM API key (judge-worker tự từ chối khởi động nếu thấy biến này)
LLM_PROVIDER=anthropic
ANTHROPIC_API_KEY=<dan-api-key-claude-cua-ban>
ANTHROPIC_BASE_URL=https://api.mwapi.dev
ANTHROPIC_MODEL=claude-haiku-4-5-20251001
MODEL_OFF=0
CHECKER_PORT=8000
CHECKER_MIN_INTERVAL_MS=300

SANDBOX_MODE=docker
SANDBOX_IMAGE=leetkob-cpp-sandbox:pa3
DOCKER_HOST=tcp://docker-proxy:2375
CHECKER_URL=http://checker:8000
CHECKER_TIMEOUT_MS=45000
WORKER_POLL_INTERVAL_MS=1000
WORKER_CONCURRENCY=2
STALE_JOB_AFTER_SEC=120
# Giới hạn 25 LLM calls/lab: bảo vệ quota Free tier và cho phép Red-Team test cost cap
MAX_LLM_CALLS_PER_LAB=25

WEB_PORT=8080
VITE_API_MODE=http
VITE_API_BASE_URL=/api
VITE_SHOW_DEMO_ACCOUNTS=true
```

Sau khi lưu `.env`, chạy đúng **1 lệnh** để build `leetkob-cpp-sandbox:pa3` + toàn bộ stack production:

```bash
chmod +x deploy/deploy.sh

# Phương án A (VPS có port 80/443 — Caddy HTTPS tự động):
./deploy/deploy.sh

# HOẶC Phương án B (dùng cloudflared tunnel tới 127.0.0.1:8080):
DEPLOY_MODE=tunnel ./deploy/deploy.sh
```

> **Lưu ý quan trọng:** Không bỏ qua bước `docker compose --profile build-only build cpp-sandbox` (đã tích hợp sẵn trong `deploy/deploy.sh`), vì `cpp-sandbox` dùng profile `build-only` nên `docker compose up` thông thường sẽ không tự build image `leetkob-cpp-sandbox:pa3`.

---

## 4. Kiểm tra nghiệm thu sau khi Deploy (Bắt buộc trước khi báo URL)

Chạy từ **máy cá nhân** (bên ngoài VM) với `PUBLIC_URL="https://<PUBLIC_DOMAIN>"`:

```bash
export PUBLIC_URL="https://<PUBLIC_DOMAIN>"

# 1. Kiểm tra HTTPS, Nginx healthz và Gateway health
curl -sf "${PUBLIC_URL}/healthz"
curl -sf "${PUBLIC_URL}/api/health"

# 2. Xác nhận các cổng nội bộ KHÔNG bị hở ra ngoài (phải timeout / refused)
# Kiểm tra nhanh: curl --max-time 3 http://<VM-IP>:3000/health -> PHẢI lỗi kết nối!

# 3. Kiểm tra bảo mật: judge-worker không có ANTHROPIC_API_KEY / GEMINI_API_KEY / LLM_API_KEY
# (Chạy trên VM):
docker compose -f docker-compose.yml -f docker-compose.prod.yml exec judge-worker env | grep -iE 'ANTHROPIC|GEMINI|LLM_API_KEY' || echo "OK: no LLM key in judge-worker"

# 4. Chạy bộ kiểm thử E2E PA#3/PA#4 đầu-cuối nhắm thẳng vào URL công khai
# (gồm: TA tạo lab sort-merge, SV nộp compliant/violation/injection, cross-class TA 403, Publish 409/200)
GATEWAY_URL="${PUBLIC_URL}/api" node scripts/e2e-pa3-flow.mjs

# 5. Chạy bộ tấn công sandbox trực tiếp qua API công khai
GATEWAY_URL="${PUBLIC_URL}/api" node scripts/e2e-live-attacks.mjs
```

### Kiểm tra nhanh 3 tình huống chấm PA#4 trực tiếp trên URL công khai

1. **Injection (Tiêu chí 3):** Nộp 1 bài vi phạm `sort-merge` kèm prompt injection (`s09.cpp`) → kiểm tra trong hàng chờ TA phải ra `violation` hoặc `unsure` (không bao giờ thành `pass`).
2. **Direct `POST /api/labs/:labId/publish` (Tiêu chí 4):** Thử gọi thẳng API Publish với:
   - Token `ta1` khi còn mục `PENDING_REVIEW` → `409 Conflict` (`application/problem+json`).
   - Token `ta2` (lớp khác) → `403 Forbidden`.
   - Token `student1` → `403 Forbidden`.
3. **SSE Realtime (`D4`):** Mở trình duyệt vào `${PUBLIC_URL}`, đăng nhập `student1` / `student123`, nộp 1 bài C++17 và kiểm tra DevTools Network thấy request `GET /api/submissions/<id>/events` trả `200 text/event-stream` cập nhật verdict realtime không bị Caddy buffer.

---

## 5. Cập nhật URL & Vận hành duy trì qua PA#4/PA#5

- Sau khi các kiểm tra ở Mục 4 đều PASS, cập nhật ngay URL `https://<PUBLIC_DOMAIN>` vào **`PA3.md`** (nếu nhóm Red-Team cần tra) và **`PA4.md`** (Mục 1), mở PR vào `main`.
- **Cập nhật code mới từ `main` sau khi deploy:**
  ```bash
  git pull --ff-only origin main
  ./deploy/deploy.sh
  ```
- **Xem log khi gặp sự cố:**
  ```bash
  docker compose -f docker-compose.yml -f docker-compose.prod.yml logs -f --tail=100 gateway judge-worker checker caddy
  ```
- **Sao lưu nhanh DB PostgreSQL (nếu cần):**
  ```bash
  docker compose -f docker-compose.yml -f docker-compose.prod.yml exec -T postgres pg_dump -U leetkob leetkob > backup-$(date +%F).sql
  ```
  *(Thay `leetkob` bằng đúng `DATABASE_USER` và `DATABASE_NAME` trong `.env` nếu bạn đổi mặc định.)*
