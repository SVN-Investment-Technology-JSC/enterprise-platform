# Bài đo lưu trữ chat (so sánh phương án lưu tin)

Đo kích thước và độ trễ của nhiều cách lưu tin chat trên **cùng một bộ dữ liệu giả lập** (mặc định 2 triệu tin).
Kết luận và số liệu: `docs/chat-storage-research-2026-12-02.md`. Không kết nối DB thật.

## Chạy

```bash
# 1. Postgres tạm (cần --shm-size lớn, mặc định 64 MB làm truy vấn song song và VACUUM lỗi)
docker run -d --rm --name cs-pg --network host --shm-size=4g -e POSTGRES_PASSWORD="$CS_PG_PASSWORD" postgres:16-alpine \
  -c port=55490 -c shared_buffers=1GB -c max_wal_size=8GB -c synchronous_commit=off -c fsync=off -c autovacuum=off -c maintenance_work_mem=512MB -c jit=off
docker exec cs-pg psql -p 55490 -U postgres -c "CREATE EXTENSION IF NOT EXISTS pg_trgm"

# 2. Dữ liệu giả lập (khoảng 20 giây cho 2 triệu tin)
docker exec -i cs-pg psql -p 55490 -U postgres -v ON_ERROR_STOP=1 -v N=2000000 -v USERS=300 -v CONVS=1200 -q < tools/load-test/chat-storage/seed.sql

# 3. So sánh các phương án (mỗi phương án 1–2 phút), kết quả ghi vào results/<tên>.json
node tools/load-test/chat-storage/run.mjs                 # tất cả
node tools/load-test/chat-storage/run.mjs a_current a6_no_clientid

# 4. Thí nghiệm phụ (tìm kiếm trigram, nén, BRIN, chỉ mục Workspace, tỉ lệ HOT)
node tools/load-test/chat-storage/extras.mjs

docker rm -f cs-pg
```

Biến môi trường: `CS_PG_URL` (chuỗi kết nối tới Postgres tạm, ví dụ `postgres://postgres:<mật khẩu>@127.0.0.1:55490/postgres`; hoặc chỉ đặt `CS_PG_PASSWORD` trùng mật khẩu của container thử; ví dụ `export CS_PG_PASSWORD=$(openssl rand -hex 12)` trước khi chạy container), `CS_KEEP=1` giữ lại schema của phương án để xem thêm.

## Các phương án

| Tên | Nội dung |
|---|---|
| `a_current` | Đúng migration của repo (`chat_schema`), không sửa gì |
| `a1_bigint` / `a2_uuidv7` | Như hiện tại nhưng id bigint / uuid v7 |
| `a3_tuned_idx` | Chỉ mục gọn: GIN một phần, chỉ mục client_id hẹp hơn |
| `a6_no_clientid` | Bỏ cột `client_id`, chuyển chống gửi trùng sang bảng khoá tạm |
| `a4_modern` | Bigint + sắp lại cột + kind smallint + bảng khoá tạm + GIN một phần |
| `a5_modern_part` | `a4` + phân vùng theo tháng |
| `b_jsonb_all` | Gộp nhắc tên, trả lời, tệp, cảm xúc vào một cột JSONB |
| `c_hot_plus_jsonb` | Cột thường cho phần nóng, JSONB cho tệp và cảm xúc |
| `d_normalized` | Nhắc tên ra bảng riêng |

Phân bố dữ liệu giả lập mô tả ở đầu `seed.sql`. Văn bản không chứa đường dẫn (http), nên chỉ mục "tin có liên kết" rỗng.
