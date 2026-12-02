# Bài đo tải chat (đường đi thật)

Đo chat qua đường đi thật: **HTTP (api) → outbox của tenant → worker → RabbitMQ → realtime-api → WebSocket**, với 300 người
dùng thật đăng nhập và giữ kết nối. Toàn bộ chạy trên hạ tầng tạm của máy bạn; **không chạm DB thật** (script từ chối nếu URL
không phải `127.0.0.1:55xxx` hoặc là cổng tunnel 2543x).

Kết quả đo và kết luận: [docs/chat-load-test-2026-12-02.md](../../../docs/chat-load-test-2026-12-02.md).

## Chạy

Cần Docker, Node 24 và đã `pnpm install`. Chạy từ thư mục gốc repo:

```bash
# 1) Build các dịch vụ (một lần, hoặc sau khi sửa mã)
pnpm nx run-many -t build -p migrator api worker realtime-api

# 2) Hạ tầng tạm: Postgres :55473, RabbitMQ :56720, Valkey :56380
docker compose -p chatload -f tools/load-test/chat/docker-compose.yml up -d
docker exec chatload-pg-1 psql -U postgres -c "create database platform" -c "create database tenant_loadtest"

# 3) Migration nền tảng + tenant thử + dữ liệu mẫu (300 người, 60 nhóm, 1000 chat 1-1, ~500k tin)
source tools/load-test/chat/env.sh
node tools/load-test/chat/setup-db.mjs

# 4) Khởi động api (:3399), realtime-api (:3398), worker (:3397)
tools/load-test/chat/stack.sh start

# 5) Chạy kịch bản
node tools/load-test/chat/load.mjs --scenario=all --duration=20 --reset-cursors --out=/tmp/chat-load/results.json
```

Kịch bản (`--scenario=` một hoặc nhiều, ngăn bằng dấu phẩy): `storm`, `company`, `groups`, `pages`, `mixed`, `all`.
Tham số: `--users=300 --rate=5,10,20 --duration=20 --groups=20 --group-rate=1 --open-ratio=0.2 --reset-cursors`.

- `storm`: mọi người mở chat cùng lúc (danh sách + số chưa đọc), rồi ngắt và nối lại WebSocket đồng loạt. Kèm "probe": một tin
  gửi vào cuộc chung ngay lúc hệ thống đang dồn việc, đo bao lâu tới 95% người.
- `company`: gửi vào cuộc chung theo nhịp mở (5, 10, 20 tin/giây).
- `groups`: 20 nhóm 50 người × 1 tin/giây; máy khách phản ứng như trình duyệt (làm mới một cuộc, 20% người đang mở gọi "đã đọc").
- `pages`: trang tin, tìm tin trên cuộc chung ~100k tin.
- `mixed`: cuộc chung 5/s + nhóm + "đang nhập" + đọc trang cùng lúc.

Script sau mỗi kịch bản chờ outbox và hàng đợi RabbitMQ cạn (báo thời gian cạn trong `settle`) để số đo không dính đuôi kịch bản trước.

## Biến môi trường

`env.sh` đặt mặc định trỏ vào hạ tầng tạm; ghi đè bằng `LOAD_PG_PASSWORD`, `LOAD_PG_PORT`, `LOAD_API_PORT`, `LOAD_REALTIME_PORT`,
`LOAD_TENANT_SLUG`, `LOAD_USER_PASSWORD`, `LOAD_NODE_HEAP_MB`, `WORKER_OUTBOX_BATCH_SIZE`, `WORKER_OUTBOX_DRAIN_BUDGET_MS`. Các mật khẩu
trong `env.sh` chỉ là giá trị giả của container tạm.

## Dọn dẹp

```bash
tools/load-test/chat/stack.sh stop
docker compose -p chatload -f tools/load-test/chat/docker-compose.yml down -v
```

## Phạm vi và giới hạn

- Đo **chat lõi** (cuộc chung, nhóm, 1-1). Hộp thư chat công việc (Workspace) chỉ được đo ở mức truy vấn DB trong đợt kiểm trước,
  chưa dựng workspace-api trong bài này.
- Máy đo chạy cả tải, api, worker, realtime-api, Postgres, RabbitMQ, Valkey trên một máy: số CPU của từng dịch vụ là phần
  đáng tin; số tuyệt đối phụ thuộc máy. Mạng loopback nên độ trễ mạng bằng 0.
- Chưa đo nhiều bản realtime-api (replica) và Redis cluster.
