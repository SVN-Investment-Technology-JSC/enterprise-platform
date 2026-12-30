# Tối ưu hạ tầng ERP, phần A: cấu hình triển khai (29/12/2026)

Phạm vi: chỉ `infrastructure/docker/compose.coolify.yml` (Compose mà Coolify deploy) và cấu hình Postgres/RabbitMQ.
Không đổi code ứng dụng, Dockerfile hay migration, nên merge **không build image nào**; chỉ cần Redeploy trên Coolify.
`compose.full.yml` và `compose.local.yml` (chạy local) giữ nguyên.

## 1. Tóm tắt

| Thay đổi | Hiệu quả dự kiến | Cần tạo lại container |
|---|---|---|
| Healthcheck RabbitMQ: bỏ `rabbitmq-diagnostics ping`, hỏi API quản trị | CPU container RabbitMQ từ ~28% (đỉnh 50–200%) về ~0–1% | `rabbitmq` |
| RabbitMQ: ghi rõ `+sbwt none ...`, 2 bộ lập lịch thay vì 10 | Không đổi CPU (busy-wait đã tắt sẵn), bớt luồng/bộ nhớ Erlang | `rabbitmq` |
| Healthcheck mọi service ERP: 5/10/15 giây lên 30 giây, khởi động vẫn kiểm mỗi 2 giây | Số lần kiểm của ERP giảm ~60% (khoảng 165 xuống 66 lần/phút), bớt ~0,3 nhân CPU trong container | Tất cả service có healthcheck |
| Postgres: bộ nhớ, planner, checkpoint, `jit=off`, timeout giao dịch treo, log câu chậm | Giảm tràn ra đĩa khi sắp xếp, bớt ghi checkpoint; lợi ích CPU nhỏ (tải chính là số câu SQL, phần B) | `tenant-db`, `platform-db` (Postgres khởi động lại) |
| `pg_stat_statements` ở cả hai Postgres + service `db-stats-init` | Đo được thời gian theo từng câu SQL thay cho lấy mẫu | `tenant-db`, `platform-db`, thêm `db-stats-init` |
| Trần bộ nhớ + heap V8 cho 25 service Node | Một tiến trình rò bộ nhớ không làm cạn RAM của cả VPS | 25 service Node |
| `shm_size: 256m` cho `tenant-db` | Truy vấn song song không lỗi thiếu `/dev/shm` khi `work_mem` tăng | `tenant-db` |

Ước tính tổng: tiết kiệm khoảng 0,7–0,9 nhân CPU (RabbitMQ ~0,3, tiến trình `node -e` của healthcheck ~0,3, phần
dockerd/containerd tương ứng ~0,2–0,3). Tải `tenant-db` (~65% CPU) chủ yếu do số câu SQL lặp của ứng dụng; cấu hình ở đây
không thay được việc sửa code (phần B), nhưng `pg_stat_statements` cho biết chính xác câu nào cần sửa.

## 2. Số đo trước khi sửa (chỉ đọc trên VPS 103.146.22.214, 29/12 khoảng 15:00)

Máy: 10 vCPU, 18,5 GB RAM, swap 7,7/8 GB, load 11–13. Docker 29.7.2, Coolify 4.7.13 (Compose trong helper v5.6.1).

### 2.1 RabbitMQ: CPU là của healthcheck, không phải busy-wait

- Tiến trình `beam.smp` của RabbitMQ: **0% CPU** trong 60 giây (đo `utime+stime` của tiến trình).
- Cả container (cgroup `cpu.stat`): **27–28%** trong cùng 60 giây. Phần chênh là healthcheck
  `rabbitmq-diagnostics -q ping` chạy mỗi ~12 giây: mỗi lần dựng một máy ảo Erlang, 2–3 giây, khoảng 3 giây CPU
  (lịch sử healthcheck trong `docker inspect`). Thử trên máy local nhàn: 914 ms CPU một lần ping, so với 10 lần gọi
  HTTP tổng 96 ms (gồm cả chi phí `docker exec`).
- RabbitMQ 4.4.2 trong image đã chạy với `-sbwt none -sbwtdcpu none -sbwtdio none` (`rabbitmq-env` mặc định
  `RABBITMQ_SCHEDULER_BUSY_WAIT_THRESHOLD=none`). Nên số "46% trung bình, đỉnh 200%" trong `toi-uu-erp-2912.md` là
  healthcheck, không phải Erlang busy-wait; chỉ thêm cờ busy-wait thì không giảm được gì.

### 2.2 Healthcheck

| Service | Nhịp cũ | Thời gian một lần kiểm |
|---|---|---|
| 24 service Node (`node -e "fetch(...)"`, khai báo trong Dockerfile) | 15 giây | 0,3–0,7 giây, ~0,3–0,4 giây CPU |
| `tenant-db`, `platform-db` (`pg_isready`), `valkey`, `minio` | 5 giây | 0,1–0,25 giây |
| `rabbitmq` | 10 giây | 2–3 giây |
| `gateway` | 10 giây | 0,1–0,2 giây |
| `livekit`, `office-preview` | 15 giây | 0,1–0,2 giây |

Mỗi lần kiểm là một `exec` qua dockerd, containerd, runc; trên cả VPS (66 container của mọi hệ) dockerd+containerd tốn
~1,3 nhân. Phần của ERP là khoảng 1/3 số lần kiểm.

Chi phí nằm ở chính tiến trình kiểm, không ở service: đo 60 giây trên ba container rảnh (maintenance-web, hrm-web,
correspondence-api), cả container tốn 1,2–1,7 giây CPU, tiến trình chính của service chỉ 10–30 ms; mỗi lần `node -e`
khoảng 0,3–0,4 giây CPU. 24 container × 4 lần/phút là ~0,5 nhân, chưa kể dockerd/containerd. Giãn lên 30 giây giảm một
nửa; bỏ hẳn phần này cần lệnh kiểm rẻ hơn `node` (mục 3.7).

### 2.3 Postgres

| | tenant-db | platform-db |
|---|---|---|
| Dữ liệu | 7 DB, ~1,25 GB (savina 351 MB, posotec 315 MB, 2 bản `_dry` 461 MB) | 20 MB |
| Kết nối lúc đo | 59 (1 đang chạy), cao nhất thấy 63; sáng 29/12 ~95 | 22, cao nhất 25 |
| Cache hit | 99,96% savina, 99,61% posotec | 99,995% |
| File tạm (từ khi tạo DB) | savina 159 file / 1 GB, posotec 23 / 118 MB | 0 |
| Checkpoint từ 17/09 | 29.457 do hết `checkpoint_timeout`, 244 do đầy WAL | 29.473 / 197 |
| `/dev/shm` | 64 MB (dùng 5 MB) | 64 MB |

Cấu hình cũ (cả hai): `shared_buffers` 128 MB, `work_mem` 4 MB, `effective_cache_size` 4 GB, `random_page_cost` 4,
`effective_io_concurrency` 1, `jit` on, `idle_in_transaction_session_timeout` 0, `shared_preload_libraries` rỗng,
`track_io_timing` off, `max_wal_size` 1 GB, `checkpoint_timeout` 5 phút. `max_connections` 300 (tenant, dòng lệnh) và 100
(platform). Image `postgres:17-alpine` có sẵn `pg_stat_statements` 1.11.

### 2.4 Bộ nhớ container (cgroup, từ lúc khởi động 28/12 13:33 đến 29/12 15:00)

| Service | Hiện tại | Đỉnh |
|---|---|---|
| tenant-db (gồm page cache) | 896 MB | 1.169 MB |
| procedure-api | 146 MB | 653 MB |
| api | 229 MB | 367 MB |
| web | 167 MB | 296 MB |
| hrm-api | 122 MB | 295 MB |
| worker (khởi động lại 06:31) | 198 MB | 266 MB |
| inventory-api | 65 MB | 196 MB |
| Các service Node còn lại | 44–86 MB | 83–176 MB |

Không service Node nào có trần bộ nhớ (chỉ `office-preview` 2 GB, `video-worker` 3 GB). Không đặt `--max-old-space-size`,
nên heap V8 mặc định tính theo RAM máy, khoảng 4 GB mỗi tiến trình. Log Docker đã xoay vòng (`json-file`, 10 MB × 3).

## 3. Chi tiết thay đổi

### 3.1 RabbitMQ

```yaml
RABBITMQ_SERVER_ADDITIONAL_ERL_ARGS: '+sbwt none +sbwtdcpu none +sbwtdio none +S ${ERP_RABBITMQ_SCHEDULERS:-2}:${ERP_RABBITMQ_SCHEDULERS:-2}'
healthcheck:
  test: ['CMD-SHELL', 'wget -q -O /dev/null -T 4 "http://$$RABBITMQ_DEFAULT_USER:$$RABBITMQ_DEFAULT_PASS@127.0.0.1:15672/api/health/checks/port-listener/5672"']
```

- Healthcheck mới hỏi API quản trị (plugin `rabbitmq_management` bật sẵn trong image `-management`) xem cổng AMQP 5672
  có đang nghe không: trả 200 khi có, 503 khi không, 401 khi sai mật khẩu. Mạnh hơn `ping` (ping chỉ hỏi máy ảo Erlang
  còn sống). Tài khoản lấy từ biến của container lúc chạy (`$$`), không nằm trong cấu hình; `docker inspect` chỉ thấy tên
  biến. Đã gọi thử trong container prod (một yêu cầu GET) và trên container local.
- Cờ busy-wait trùng với mặc định của image, ghi rõ để đổi image không bật lại. `+S 2:2`: 2 bộ lập lịch thường và 2 bộ
  lập lịch dirty CPU (thay vì 10 và 10). Đã kiểm local: `smp:2:2 ds:2:2:10`. Tải vài tin mỗi giây nên 2 là dư.
- Plugin quản trị giữ nguyên.

### 3.2 Healthcheck

- Service Node, `livekit`, `office-preview`: `healthcheck: *app-healthcheck` chỉ đổi nhịp, lệnh kiểm vẫn lấy từ
  `HEALTHCHECK` trong Dockerfile (Docker gộp từng trường; đã kiểm bằng `docker compose create` trên máy local: `Test` lấy
  từ image, `Interval` 30 giây, `StartInterval` 2 giây). Không sửa Dockerfile vì sẽ phải build lại 24 image.
- Nhịp mới: `interval` 30 giây, `timeout` giữ như cũ (3 giây; RabbitMQ 5 giây), `start_interval` 2 giây.
- `start_period` nâng lên 90 giây (Node), 60 giây (valkey, minio, gateway), 120 giây (Postgres, RabbitMQ). Trong
  khoảng này Docker kiểm mỗi 2 giây và báo healthy ngay lần đầu thành công, nên chuỗi `depends_on: service_healthy` lúc
  deploy (api, procedure-api, rồi inventory/finance/hrm, rồi các trang web) không chậm đi, kể cả khi VPS tải cao làm
  NestJS khởi động quá 25 giây. Sau khi healthy, nhịp là 30 giây.
- Thời gian phát hiện service hỏng hẳn: Node 90 giây (3 × 30), hạ tầng 150 giây (5 × 30). Healthcheck ở đây chỉ dùng cho
  `depends_on` lúc deploy và trạng thái trên Coolify; không có gì tự khởi động lại container theo healthcheck.
- `video-worker` đã 30 giây trong Dockerfile, giữ nguyên. `worker`, `migrator` không có healthcheck.

### 3.3 Postgres

Đặt bằng `command: postgres -c ...`. Tham số dòng lệnh thắng `postgresql.conf` và `ALTER SYSTEM`: muốn đổi thì đặt biến
trên Coolify rồi deploy lại; `ALTER SYSTEM` cho các tham số này sẽ không có tác dụng.

| Tham số | Cũ | Mới (tenant / platform) | Biến Coolify | Ghi chú |
|---|---|---|---|---|
| `max_connections` | 300 / 100 | 300 / 100 | `TENANT_DB_MAX_CONNECTIONS`, `PLATFORM_DB_MAX_CONNECTIONS` | Xem mục 3.5 |
| `shared_buffers` | 128MB | 512MB / 128MB | `TENANT_DB_SHARED_BUFFERS`, `PLATFORM_DB_SHARED_BUFFERS` | Phần dữ liệu nóng (savina + posotec ~670 MB) nằm gần trọn; thêm tối đa ~384 MB RAM, còn 7,7 GB "available" |
| `effective_cache_size` | 4GB | 2GB / 1GB | `TENANT_DB_EFFECTIVE_CACHE_SIZE`, `PLATFORM_DB_EFFECTIVE_CACHE_SIZE` | Chỉ ảnh hưởng chọn kế hoạch; 4 GB lạc quan cho máy dùng chung |
| `work_mem` | 4MB | 8MB / 4MB | `TENANT_DB_WORK_MEM`, `PLATFORM_DB_WORK_MEM` | File tạm trung bình ~6 MB; chỉ vài kết nối chạy cùng lúc |
| `maintenance_work_mem` | 64MB | 128MB / mặc định | `TENANT_DB_MAINTENANCE_WORK_MEM` | Vacuum, tạo chỉ mục |
| `wal_buffers` | 4MB (tự tính) | 16MB / mặc định | | |
| `checkpoint_timeout` | 5min | 15min / mặc định | | Bớt ghi trang đầy đủ sau checkpoint; khôi phục sau sập vẫn vài giây ở mức ghi hiện tại |
| `max_wal_size` | 1GB | 2GB / mặc định | `TENANT_DB_MAX_WAL_SIZE` | Đĩa còn 121 GB |
| `random_page_cost` | 4 | 1.1 | | Dữ liệu nằm gần trọn trong cache nên đọc ngẫu nhiên gần như tuần tự (không xác minh được loại đĩa từ trong VPS) |
| `effective_io_concurrency` | 1 | 200 | | Đọc trước khi bitmap scan |
| `jit` | on | off | | Tải OLTP; JIT chỉ thêm thời gian biên dịch cho câu ước tính đắt |
| `idle_in_transaction_session_timeout` | 0 | 10min | `DB_IDLE_IN_TRANSACTION_SESSION_TIMEOUT` (0 = tắt) | Xem rủi ro mục 4 |
| `shared_preload_libraries` | rỗng | `pg_stat_statements` | | Cần khởi động lại Postgres |
| `pg_stat_statements.max` | | 10000 / 5000 | | 7 DB × vài nghìn mẫu câu; ~5 MB bộ nhớ chung |
| `track_io_timing` | off | on | | Thời gian đọc đĩa trong `pg_stat_statements` |
| `log_min_duration_statement` | -1 | 1s | `DB_LOG_MIN_DURATION_STATEMENT` (-1 = tắt) | Câu chậm nhất đo được 0,2 giây nên gần như không có dòng log |
| `log_parameter_max_length` | -1 | 0 | | Không ghi giá trị tham số (dữ liệu cá nhân) vào log |
| `log_lock_waits` | off | on | | Ghi khi chờ khoá quá 1 giây |

Thêm `shm_size: 256m` cho `tenant-db`: truy vấn song song dùng `/dev/shm` (mặc định 64 MB của Docker); `work_mem` lớn
hơn làm hash join song song cần nhiều hơn, thiếu thì lỗi "could not resize shared memory segment".

Không đặt `idle_session_timeout`: pool giữ kết nối rảnh tới 30 giây, và AMIS, Testinghub, quyết định nhân sự, xoá tenant
giữ khoá advisory theo phiên trên một kết nối rảnh (không trong giao dịch); cắt phiên rảnh làm mất khoá.

Không thử trên prod (không được đổi gì ở VPS). Đã khởi động một Postgres 17 tạm trên máy local với đúng dòng lệnh trên:
mọi tham số nhận giá trị (`source = command line`), `CREATE EXTENSION` chạy hai lần không lỗi, `pg_stat_statements` đọc được.

### 3.4 pg_stat_statements

- `shared_preload_libraries=pg_stat_statements` ở cả hai Postgres.
- Service một lần `db-stats-init` (image `postgres:17-alpine`, chờ hai DB healthy) chạy
  `CREATE EXTENSION IF NOT EXISTS pg_stat_statements` ở DB `postgres` của `tenant-db` và DB `platform` của `platform-db`.
  Thống kê là của cả máy chủ Postgres, nên một extension mỗi máy chủ là đủ thấy truy vấn của mọi DB tenant. Chạy lại mỗi
  lần deploy, không đổi gì nếu đã có. Không service nào `depends_on` nó, nên nếu lỗi thì ERP vẫn chạy (container thoát mã
  khác 0, thấy trên Coolify). Không thêm migration, không đổi migrator.

Đọc (chỉ đọc, sau deploy):

```sql
-- docker exec -i <tenant-db> psql -U tenant -d postgres
SELECT d.datname, s.calls, round(s.total_exec_time) AS total_ms, round(s.mean_exec_time::numeric, 2) AS mean_ms,
       round(s.total_plan_time) AS plan_ms, s.rows, s.shared_blks_read, left(regexp_replace(s.query, '\s+', ' ', 'g'), 160) AS query
FROM pg_stat_statements s JOIN pg_database d ON d.oid = s.dbid
ORDER BY s.total_exec_time DESC LIMIT 30;
-- Xoá số liệu để đo một khoảng mới: SELECT pg_stat_statements_reset();
```

Lưu ý `pg_stat_statements.track_planning` mặc định tắt nên `total_plan_time` bằng 0; bật bằng `-c
pg_stat_statements.track_planning=on` khi cần đo thời gian lập kế hoạch (tốn thêm một ít CPU).

### 3.5 Pool kết nối và PgBouncer

Trần pool theo từng service (mỗi service chạy 1 bản; 4 tenant có kết nối, 7 DB):

| Service | Pool mỗi tenant | Trần lý thuyết (4 tenant) | Thực tế 29/12 15:00 |
|---|---|---|---|
| worker | 32 (`WORKER_MAX_CONNECTIONS_PER_TENANT`) + relay 2 | 136 | 17 |
| api | core 12 (`CORE_TENANT_POOL_SIZE`) + phân quyền 6 + vài pool 1 kết nối | ~80 | 8 |
| 10 API phân hệ | 10 (mặc định `PostgresPoolRegistry`, chưa có biến) | 400 | ~14 |
| realtime-api, notification-worker, video-worker | 4 mỗi service | 48 | 4 |
| **Tổng tenant-db** | | **~660** | **59** (cao nhất thấy ~95) |
| platform-db | api ~25, mỗi API phân hệ 10, worker 10 + 4, realtime 6, notification 4 | ~150 | 22 |

Trần lý thuyết đã vượt `max_connections` từ trước, nhưng pool chỉ mở kết nối khi cần và đóng sau 30 giây rảnh, nên thực
tế thấp hơn nhiều. **Không giảm pool nào**: pool lớn nhất (worker 32) được nâng sau sự cố 14/12 (mỗi sự kiện giữ hai kết
nối: một kết nối inbox trong giao dịch chờ handler), giảm là mở lại sự cố đó. Giữ `max_connections` 300/100 (mỗi chỗ
kết nối chỉ tốn vài chục KB bộ nhớ chung; kết nối thật mới tốn RAM).

**PgBouncer: chưa thêm.** Chế độ transaction làm sai các chỗ dùng khoá advisory theo phiên
(`pg_try_advisory_lock` rồi `pg_advisory_unlock` trên cùng một client, ngoài giao dịch):
`packages/adapters/database/src/lib/tenant-lifecycle.ts`, `packages/platform/tenancy/src/lib/tenant-deletion.ts`,
`packages/modules/inventory/src/lib/infrastructure/postgres-amis.store.ts`,
`packages/modules/crm/src/lib/infrastructure/testinghub-sync.ts`,
`packages/modules/hrm/src/lib/infrastructure/hrm-personnel-decisions.ts`. Qua PgBouncer, khoá nằm lại trên kết nối máy
chủ đã trả về pool, lệnh mở khoá có thể chạy trên kết nối khác: khoá kẹt mãi. Không thấy LISTEN/NOTIFY, prepared
statement có tên, bảng tạm hay `SET` theo phiên (`set_config(..., true)` là theo giao dịch, dùng được). Ngoài ra 59–95
kết nối, 1–5 câu chạy cùng lúc thì PgBouncer không giúp gì; nút thắt là số câu SQL. Khi lên máy riêng và chạy nhiều bản
mỗi service: đổi 5 chỗ trên sang `pg_try_advisory_xact_lock` (hoặc cho chúng một kết nối thẳng không qua PgBouncer),
cho pool của API phân hệ đọc biến môi trường, rồi mới thêm PgBouncer.

### 3.6 Trần bộ nhớ và heap Node

| Bậc | Service | Trần (`deploy.resources.limits.memory`) | Heap (`NODE_OPTIONS=--max-old-space-size`) |
|---|---|---|---|
| large | api, procedure-api, hrm-api, worker | 2g (`NODE_MEMORY_LIMIT_LARGE`) | 1536 (`NODE_HEAP_MB_LARGE`) |
| api | 8 API phân hệ còn lại, realtime-api, web | 1g (`NODE_MEMORY_LIMIT_API`) | 768 (`NODE_HEAP_MB_API`) |
| web | 10 trang `*-web`, notification-worker | 768m (`NODE_MEMORY_LIMIT_WEB`) | 512 (`NODE_HEAP_MB_WEB`) |

- Trần gấp 3–7 lần đỉnh đo được (procedure-api 653 MB là gần nhất, 3 lần; hrm-api xếp vào bậc large vì bảng công, lương
  tính trong bộ nhớ). Đây là trần chống rò bộ nhớ, không phải phần giữ trước; tổng các trần lớn hơn RAM máy là bình thường.
- Phải đặt heap cùng trần: khi có trần cgroup, Node tự đặt heap bằng 1/4 trần (trần 1 GB chỉ còn heap 256 MB). Heap thấp
  hơn trần ~250–500 MB cho buffer, mã và bộ nhớ ngoài heap.
- `office-preview` (2 GB) và `video-worker` (3 GB) giữ trần cũ. Không đặt trần cho Postgres (bộ nhớ đã giới hạn bằng cấu
  hình; OOM giết một backend làm cả Postgres khởi động lại), RabbitMQ (ngưỡng cảnh báo bộ nhớ tính theo trần, trần thấp
  có thể chặn publish), valkey, minio, gateway, livekit (nhỏ hoặc phụ thuộc số cuộc gọi).

### 3.7 Xem xét nhưng không đổi

- Mức log: không có service nào đặt log debug (không thấy `LOG_LEVEL`, `logger: [...]` trong `apps/*/src`).
- Gateway nginx: upstream chưa có `keepalive` nên mỗi request mở một kết nối TCP mới tới Node. Ở 5 request/giây không
  đáng kể; ở 2.000+ người nên thêm `keepalive 32;` cho từng upstream và đổi map `$connection_upgrade` (mặc định `''`
  thành chuỗi rỗng thay vì `close`). Sửa `infrastructure/nginx` là build lại image gateway, để đợt sau.
- Trong lúc đo thấy Coolify gắn **mọi** biến môi trường của stack (kể cả khoá riêng, khoá APNs, mật khẩu DB) vào **mọi**
  container, cả RabbitMQ, MinIO, Postgres. Đó là cách Coolify dựng `.env`, không do file Compose; nên giới hạn khi có thể.
- Valkey (24 MB), MinIO trong stack (94 MB, tệp đã chuyển sang NAS): không thấy lãng phí đáng kể.
- Lệnh healthcheck rẻ hơn `node -e`: image `node:24-bookworm-slim` có `bash`, nên có thể kiểm bằng
  `bash -c 'exec 3<>/dev/tcp/127.0.0.1/<cổng> && printf "GET <đường dẫn> HTTP/1.0\r\n\r\n" >&3 && read -r _ c _ <&3 && [ "$c" -lt 400 ]'`
  (vài ms thay vì 0,3–0,4 giây CPU), bớt thêm ~0,25 nhân. Chưa làm: phải ghi cổng và đường dẫn của 24 service (trong
  Dockerfile hoặc lặp lại trong Compose), và khác ngữ nghĩa `fetch` (không theo chuyển hướng); sai một chỗ là deploy kẹt
  ở `depends_on`. Nên làm trong Dockerfile ở một đợt build image.

## 4. Rủi ro

1. **`idle_in_transaction_session_timeout` làm sập tiến trình Node, không chỉ hỏng một giao dịch.** Khi Postgres cắt một
   phiên đang được ứng dụng mượn (không có câu đang chạy), `pg` phát sự kiện `error` trên client; pool đã gỡ listener lúc
   cho mượn, nên Node ném lỗi chưa bắt và thoát; Docker khởi động lại (`restart: unless-stopped`). Vì vậy đặt 10 phút:
   giao dịch hợp lệ dài nhất là inbox của worker chờ handler (gọi HTTP, chờ pool tới 10 giây), xa dưới 10 phút; chạm mức
   này gần như chắc là client bị rò, khi đó khởi động lại là cách giải phóng khoá. Không hạ dưới vài phút. Tắt: đặt
   `DB_IDLE_IN_TRANSACTION_SESSION_TIMEOUT=0`.
2. **Trần bộ nhớ:** một yêu cầu hợp lệ cần nhiều hơn heap của bậc (vd. xuất báo cáo cực lớn) sẽ làm service đó khởi động
   lại (~20–30 giây) thay vì chạy chậm vì swap. Theo dõi mục 5.3 vài ngày đầu; nâng biến của bậc nếu cần.
3. **`shared_buffers` 512 MB** trên máy đã đầy swap: thêm tối đa ~384 MB RAM cho `tenant-db` (page cache của hệ điều hành
   co lại tương ứng vì dữ liệu được đệm hai lần). "available" lúc đo 7,7 GB.
4. **Healthcheck RabbitMQ** phụ thuộc plugin quản trị (image `-management`) và mật khẩu không có ký tự phải mã hoá URL
   (đã bắt buộc vì mật khẩu cũng nằm trong `amqp://` của các service).
5. **Coolify sẽ hiện thêm các biến mới** (`TENANT_DB_*`, `PLATFORM_DB_*`, `DB_*`, `NODE_*`, `ERP_RABBITMQ_SCHEDULERS`)
   với giá trị mặc định trong file. Không cần đặt gì; để trống là dùng mặc định.
6. Deploy lần này khởi động lại Postgres như mọi lần deploy (stack tạo lại toàn bộ, ~2 phút). Không đụng dữ liệu, không
   cần sao lưu riêng, nhưng nên deploy vào giờ ít người dùng như thường lệ.

## 5. Triển khai

### 5.1 Các bước

1. Merge nhánh vào `dev/release`. Chỉ đổi `infrastructure/docker/**` và `docs/**` nên CI chỉ kiểm cú pháp Compose,
   không build image.
2. Trước khi deploy (chỉ đọc): `free -m` còn trên ~2 GB "available".
3. Coolify, stack ERP: **Redeploy**. Coolify đọc lại `compose.coolify.yml` từ `dev/release` và tạo lại mọi container
   (cần thiết: Postgres khởi động lại để nạp `shared_preload_libraries` và `shared_buffers`, RabbitMQ nhận cờ Erlang,
   service Node nhận healthcheck, trần bộ nhớ, `NODE_OPTIONS`). Service mới `db-stats-init` chạy một lần rồi thoát mã 0.
4. Không cần đặt biến nào trên Coolify; mặc định trong file đã cho VPS hiện tại.

### 5.2 Kiểm tra sau deploy (chỉ đọc)

```bash
C() { docker ps --format '{{.Names}}' | grep "^$1-fhad5"; }
# Cấu hình Postgres và extension
docker exec -i "$(C tenant-db)" psql -U tenant -d postgres -Atc "SELECT name, setting, source FROM pg_settings WHERE name IN ('shared_buffers','work_mem','jit','shared_preload_libraries','idle_in_transaction_session_timeout')" -c "SELECT extversion FROM pg_extension WHERE extname='pg_stat_statements'"
docker exec -i "$(C platform-db)" psql -U platform -d platform -Atc "SELECT extversion FROM pg_extension WHERE extname='pg_stat_statements'"
docker inspect "$(docker ps -a --format '{{.Names}}' | grep '^db-stats-init-fhad5')" --format '{{.State.ExitCode}}'   # 0
# Healthcheck và trần bộ nhớ
docker inspect "$(C api)" --format '{{json .Config.Healthcheck}} mem={{.HostConfig.Memory}}'   # Interval 30s, StartInterval 2s, mem 2147483648
docker inspect "$(C rabbitmq)" --format '{{range .State.Health.Log}}{{.End.Sub .Start}} rc={{.ExitCode}} {{end}}'  # vài ms, rc=0
docker top "$(C rabbitmq)" | grep -o -- '-S 2:2'
# CPU RabbitMQ trung bình 60 giây (trước 27-28%)
ID=$(docker inspect "$(C rabbitmq)" --format '{{.Id}}'); F=/sys/fs/cgroup/system.slice/docker-$ID.scope
a=$(awk '/usage_usec/{print $2}' $F/cpu.stat); sleep 60; b=$(awk '/usage_usec/{print $2}' $F/cpu.stat); echo $(( (b-a)/600000 ))%
```

Không chạy `env` hay `docker inspect` không có `--format` trên container: Coolify gắn mọi bí mật vào mọi container.

### 5.3 Theo dõi vài ngày đầu

```bash
# Container bị giết vì hết bộ nhớ hoặc khởi động lại nhiều
for n in $(docker ps --format '{{.Names}}' | grep fhad5); do echo "$n $(docker inspect $n --format '{{.State.OOMKilled}} restarts={{.RestartCount}}')"; done | grep -v 'false restarts=0'
docker logs --since 24h "$(C api)" 2>&1 | grep -i 'heap out of memory'
# Câu chậm và chờ khoá
docker logs --since 24h "$(C tenant-db)" 2>&1 | grep -E 'duration:|still waiting' | tail
# Phiên bị cắt vì giao dịch treo
docker logs --since 24h "$(C tenant-db)" 2>&1 | grep -i 'idle-in-transaction timeout'
```

## 6. Rollback

- Toàn bộ: revert commit trên `dev/release` rồi Redeploy (Compose cũ; Postgres về 128 MB, không nạp extension; extension
  đã tạo nằm lại vô hại, xoá được bằng `DROP EXTENSION pg_stat_statements` ở DB `postgres`/`platform`).
- Từng phần, không cần sửa file (đặt biến trên Coolify rồi Redeploy):
  - Postgres về như cũ: `TENANT_DB_SHARED_BUFFERS=128MB`, `TENANT_DB_WORK_MEM=4MB`, `TENANT_DB_EFFECTIVE_CACHE_SIZE=4GB`,
    `TENANT_DB_MAINTENANCE_WORK_MEM=64MB`, `TENANT_DB_MAX_WAL_SIZE=1GB`, `PLATFORM_DB_EFFECTIVE_CACHE_SIZE=4GB`.
  - Tắt cắt giao dịch treo: `DB_IDLE_IN_TRANSACTION_SESSION_TIMEOUT=0`. Tắt log câu chậm: `DB_LOG_MIN_DURATION_STATEMENT=-1`.
  - Bỏ trần bộ nhớ: `NODE_MEMORY_LIMIT_LARGE=0` (tương tự `_API`, `_WEB`; giá trị 0 là không giới hạn) và đặt
    `NODE_HEAP_MB_*=4096` cho giống heap mặc định cũ.
  - RabbitMQ: `ERP_RABBITMQ_SCHEDULERS=10` để về số bộ lập lịch cũ.
- Healthcheck: sửa file (revert) vì nhịp không lấy từ biến.

## 7. Máy riêng 12 nhân / 32 GB (2.000–2.500 người)

Đặt các biến sau trên Coolify (giả định Postgres và ứng dụng cùng máy, ứng dụng chiếm ~8–10 GB khi chạy nhiều bản):

| Biến | VPS hiện tại | Máy riêng 32 GB |
|---|---|---|
| `TENANT_DB_SHARED_BUFFERS` | 512MB | 6GB (tới 8GB nếu ứng dụng dùng dưới 8 GB) |
| `TENANT_DB_EFFECTIVE_CACHE_SIZE` | 2GB | 20GB |
| `TENANT_DB_WORK_MEM` | 8MB | 16MB |
| `TENANT_DB_MAINTENANCE_WORK_MEM` | 128MB | 1GB |
| `TENANT_DB_MAX_WAL_SIZE` | 2GB | 4GB |
| `TENANT_DB_MAX_CONNECTIONS` | 300 | 400 khi chạy 2 bản mỗi API (tính lại theo bảng 3.5 × số bản); trên đó nên dùng PgBouncer |
| `PLATFORM_DB_SHARED_BUFFERS` | 128MB | 512MB |
| `PLATFORM_DB_EFFECTIVE_CACHE_SIZE` | 1GB | 4GB |
| `PLATFORM_DB_WORK_MEM` | 4MB | 8MB |
| `PLATFORM_DB_MAX_CONNECTIONS` | 100 | 200 |
| `NODE_MEMORY_LIMIT_LARGE` / `NODE_HEAP_MB_LARGE` | 2g / 1536 | 3g / 2304 |
| `NODE_MEMORY_LIMIT_API` / `NODE_HEAP_MB_API` | 1g / 768 | 1536m / 1152 |
| `NODE_MEMORY_LIMIT_WEB` / `NODE_HEAP_MB_WEB` | 768m / 512 | giữ |
| `ERP_RABBITMQ_SCHEDULERS` | 2 | 2–4 |

Thêm ở máy riêng (cần sửa file Compose hoặc cấu hình máy):

- `shm_size` của `tenant-db` lên 1g; huge pages cho `shared_buffers` 6 GB (`vm.nr_hugepages` ≈ 3.200 trang 2 MB trên máy
  chủ, Postgres để `huge_pages=try` sẵn).
- `autovacuum_max_workers=4` (nhiều DB tenant), `max_worker_processes=12`, `max_parallel_workers=8`,
  `max_parallel_workers_per_gather=2` (giữ thấp cho tải OLTP), `max_parallel_maintenance_workers=4`.
- `checkpoint_timeout` 15 phút giữ nguyên; `wal_compression=lz4` nếu ghi nhiều.
- Trước khi chạy nhiều bản mỗi service: làm các bước PgBouncer ở mục 3.5.
