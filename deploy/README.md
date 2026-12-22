# LeeTKOB Public Deployment, Rollback & Grading Account Guide (PA#4 / PA#5)

Hướng dẫn triển khai, kiểm chứng phiên bản, rollback một lệnh và khởi tạo tài khoản chấm điểm tách biệt cho toàn bộ hệ thống **LeeTKOB** (`postgres`, `gateway-migrate`, `gateway-seed`, `gateway`, `web`, `checker`, `docker-proxy`, `judge-worker`, `leetkob-cpp-sandbox:pa3` + Caddy TLS reverse proxy).

---

## 1. Yêu cầu máy chủ (VPS / Cloud VM)

- **Hệ điều hành:** Ubuntu 22.04 LTS hoặc Ubuntu 24.04 LTS (`x86_64` / `ARM64`).
- **Cấu hình tối thiểu:** `2 vCPU`, `2 GB RAM` (khuyến nghị `4 GB RAM` để chịu tải 80 bài nộp đồng thời + sandbox C++17), `>= 20 GB` ổ đĩa trống.
- **Phần mềm:** Docker Engine >= 24 + Docker Compose plugin (`docker compose version`), `git`, `curl`, Node.js 22 (tùy chọn).
- **Kiểm tra cgroup memory+swap trên Linux VM:**
  ```bash
  docker info 2>&1 | grep -i "swap" || echo "OK: no swap-limit warning"
  ```
  *(Nếu thấy cảnh báo `WARNING: No swap limit support`, bật `cgroup_enable=memory swapaccount=1` trong GRUB rồi reboot để sandbox C++17 ép `--memory-swap` đúng Brief §5.)*

### Mở tường lửa (UFW + Cloud Security Group)

Chỉ mở đúng 3 cổng (`22`, `80`, `443`). **Tuyệt đối không mở** `3000`, `5432`, `8000`, `8080`, `2375` ra ngoài:

```bash
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
sudo ufw status
```

---

## 2. Cấu hình môi trường (Nơi lưu cấu hình cho từng môi trường)

| Môi trường | Vị trí cấu hình | Ghi chú bảo mật |
| --- | --- | --- |
| **Local dev** | `.env` ở gốc repo (copy từ [`.env.example`](../.env.example), nằm trong `.gitignore`) | Không commit `.env`; các biến `APP_COMMIT_SHA`/`VITE_APP_COMMIT_SHA` mặc định `'dev'` |
| **GitHub Actions CI** | Repository Secrets (`ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`) + biến trong `.github/workflows/ci.yml` | PR từ fork không nhận secrets; 4 quality gates chạy 100% offline |
| **Production VPS** | `.env` (`chmod 600`) ở gốc repo trên VPS (copy từ [`deploy/.env.prod.example`](.env.prod.example)) | Chỉ container `checker` nhận LLM API key; `deploy/backups/` và `ACCESS.md` nằm trong `.gitignore` |

### Phương án HTTPS công khai

- **Phương án A (Khuyến nghị — Caddy Let's Encrypt tự động):** Trỏ DNS `A` (hoặc dùng `sslip.io`) vào IP VM, đặt `PUBLIC_DOMAIN` và `CORS_ORIGINS=https://<PUBLIC_DOMAIN>` trong `.env`, chạy `./deploy/deploy.sh`.
- **Phương án B (Sau NAT — Cloudflare Named Tunnel):** Chạy `DEPLOY_MODE=tunnel ./deploy/deploy.sh` (`web` chỉ bind `127.0.0.1:8080`) và trỏ Named Tunnel về `http://127.0.0.1:8080`.

---

## 3. Triển khai một lệnh (`deploy/deploy.sh`)

```bash
# 1. Clone hoặc kéo bản mới nhất / tag pa5
git clone https://github.com/ninhbilly123/LeeTKOB_AWAD.git
cd LeeTKOB_AWAD
git checkout main && git pull --ff-only origin main

# 2. Tạo file .env từ mẫu production
cp deploy/.env.prod.example .env
chmod 600 .env
echo "JWT_SECRET suggestion:        $(openssl rand -hex 48)"
echo "DATABASE_PASSWORD suggestion: $(openssl rand -hex 24)"
# Mở .env điền PUBLIC_DOMAIN, CORS_ORIGINS, JWT_SECRET, DATABASE_PASSWORD, ANTHROPIC_API_KEY, ...

# 3. Triển khai bằng 1 lệnh
chmod +x deploy/deploy.sh deploy/rollback.sh
./deploy/deploy.sh
# (Hoặc DEPLOY_MODE=tunnel ./deploy/deploy.sh nếu dùng cloudflared)
```

`deploy/deploy.sh` tự động thực hiện đủ 6 bước:
1. Tự lấy `APP_COMMIT_SHA="$(git rev-parse --short=12 HEAD)"` và `APP_BUILD_TIME` (UTC) để nhúng vào cả image `gateway` (`GET /api/version`, `GET /api/health`) và bundle `web` (Footer `Build: <short-sha>`).
2. Gắn tag `:previous` cho các image đang chạy (`leetkob-gateway`, `leetkob-web`, `leetkob-checker`, `leetkob-judge-worker`) và lưu metadata vào `deploy/backups/previous-release.env`.
3. Nếu PostgreSQL đang chạy, tự sao lưu `pg_dump -Fc` vào `deploy/backups/leetkob-<timestamp>-<prev-sha>.dump` **trước khi chạy migration**.
4. Build image sandbox C++17 (`leetkob-cpp-sandbox:pa3`).
5. Build & khởi động stack production (chạy migration tách biệt qua `gateway-migrate`).
6. Chờ healthcheck (`/healthz`, `/api/health`) và xác nhận `/api/version` trả đúng `APP_COMMIT_SHA`.

---

## 4. Khôi phục về bản trước (`deploy/rollback.sh`)

### Cách 1: Rollback nhanh từ image `:previous` (khuyến nghị, < 15 giây, không cần build lại)

```bash
./deploy/rollback.sh
# (Hoặc DEPLOY_MODE=tunnel ./deploy/rollback.sh)
```

Script sẽ lưu bản lỗi hiện tại sang tag `:failed` (để phục vụ post-mortem), re-tag `:previous` → `:latest`, khởi động lại `gateway`, `web`, `checker`, `judge-worker` (và `caddy`) với `--no-build --no-deps`, rồi kiểm tra lại `/healthz`, `/api/health` và `/api/version` khớp đúng commit trước đó.

### Cách 2: Rollback về một git tag / commit cụ thể (khi cần build lại từ lịch sử)

```bash
./deploy/rollback.sh --ref <tag-hoac-commit-sha>
```

### Khôi phục Database (chỉ khi bản phát hành lỗi có migration không tương thích ngược)

- **Hoàn tác migration mới nhất:**
  ```bash
  docker compose -f docker-compose.yml -f docker-compose.prod.yml run --rm --no-deps \
    gateway node dist/persistence/migrate.cli.js down
  ```
- **Khôi phục toàn bộ bản dump trước khi deploy** (xem đường dẫn file trong `deploy/backups/previous-release.env`):
  ```bash
  docker compose -f docker-compose.yml -f docker-compose.prod.yml exec -T postgres \
    pg_restore -U leetkob -d leetkob --clean --if-exists < deploy/backups/<ten-file>.dump
  ```

---

## 5. Khởi tạo tài khoản chấm điểm riêng & `ACCESS.md` (PA#5)

Tuyệt đối **không dùng mật khẩu cá nhân** và **không bao giờ commit `ACCESS.md`** (đã chặn trong `.gitignore`, kiểm tra lại bằng `git check-ignore ACCESS.md`).

Chạy CLI tạo bộ tài khoản chấm điểm tách biệt (`marking_admin`, `marking_ta1`, `marking_ta2`, `marking_student1`, `marking_student2`) kèm 2 lớp (`PA5-CS101`, `PA5-CS102`) với mật khẩu sinh ngẫu nhiên (hoặc truyền qua biến môi trường `MARKING_*_PASSWORD`):

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml exec -T gateway \
  node dist/persistence/seed-grading.cli.js --public-url "https://<PUBLIC_DOMAIN>" > ACCESS.md
chmod 600 ACCESS.md
```

*(Khi Task `D4` bổ sung vai trò `OBSERVER` read-only, thêm tài khoản Observer tương ứng vào `ACCESS.md` trước khi đóng gói ZIP nộp PA#5.)*

---

## 6. Kiểm tra nghiệm thu sau khi Deploy

```bash
export PUBLIC_URL="https://<PUBLIC_DOMAIN>"

# 1. Kiểm tra HTTPS, Nginx healthz, Gateway health và commit hash trên /api/version
curl -sf "${PUBLIC_URL}/healthz"
curl -sf "${PUBLIC_URL}/api/health"
curl -sf "${PUBLIC_URL}/api/version"

# 2. Xác nhận judge-worker không có LLM API key
docker compose -f docker-compose.yml -f docker-compose.prod.yml exec judge-worker env \
  | grep -iE 'ANTHROPIC|GEMINI|LLM_API_KEY' || echo "OK: no LLM key in judge-worker"

# 3. Xem log khi cần chẩn đoán
docker compose -f docker-compose.yml -f docker-compose.prod.yml logs -f --tail=100 gateway judge-worker checker caddy
```
