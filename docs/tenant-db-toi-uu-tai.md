# Giảm tải Postgres tenant (đo 2026-12-07)

Bối cảnh: VPS prod load 12-15 trên 10 nhân, swap đầy 8 GB, `tenant-db` chiếm 70-125% CPU của một nhân trong stack ERP. DB
`savina` chỉ 229 MB, cache hit 99,99%, nên CPU không do I/O mà do **số lượng truy vấn lặp**. Mọi số liệu dưới đây đo chỉ-đọc
trên prod lúc 10:00-10:10 giờ Việt Nam (thứ Hai, cao điểm chấm công); chưa có gì bị ghi, đổi cấu hình hay khởi động lại.

## 1. Số liệu trước khi sửa

### 1.1 Đếm tích luỹ không dùng được để xếp hạng

`pg_stat_user_tables` cộng dồn từ nhiều tuần trước, nên những con số lớn như `procedure_schema.instances` 887.771 lượt quét,
`business_trip_requests` 1,75 triệu, `outbox_events` 134.851, `vouchers` 160.085 là di sản của các phiên bản cũ. Lấy hai mẫu
cách nhau 60 giây và 171 giây thì tốc độ hiện tại là:

| Bảng | Lượt seq scan mỗi giây (hiện tại) | Tích luỹ |
|---|---|---|
| `hrm_schema.work_schedule_rule_days` | 92,7 | 354.666.682 |
| `hrm_schema.work_schedule_rules` | 93,2 | 9.934.568 |
| `core_schema.organization_nodes` | 32,7 | 7.814.214 |
| `hrm_schema.employee_profiles` | 32,5 | 126.060.730 |
| `core_schema.organization_node_assignments` | 32,2 | 7.801.738 |
| `core_schema.employees` | 32,2 | 11.033.858 |
| `hrm_schema.policy_versions` / `policies` / `shift_definitions` | 30,6 / 31 / 31 | 19,9 triệu / 141,6 triệu / 114,3 triệu |
| `inventory_schema.material_inventory` | 21,1 | 13.644.061 |
| `procedure_schema.instances` | 0,2 (1 lượt mỗi phút) | 887.771 |
| `integration_schema.outbox_events` | 0 (đã có chỉ mục một phần) | 134.851 |
| `finance_schema.vouchers`, `hrm_schema.business_trip_requests` | 0 đến 0,02 | 160.085 / 1.754.433 |

Kết luận: `instances`, `outbox_events`, `vouchers`, `business_trip_requests` **không còn là điểm nóng hiện tại**. Điểm nóng
là cụm bảng HRM và Core cùng quét 32 lần mỗi giây, đúng nhịp một vòng lặp theo từng (nhân viên, ngày).

Các bảng này chỉ có 3 đến 130 dòng (1 đến 8 trang), nên seq scan là kế hoạch đúng và **thêm chỉ mục không giúp gì** (xem
mục 4.3). Không có migration trong đợt này.

### 1.2 Lấy mẫu `pg_stat_activity`

500 lượt lấy mẫu mỗi 0,1 giây các câu đang chạy (kèm hash câu), tính theo số lần thấy:

| Mẫu truy vấn | Số lần thấy trên ~300 lượt có câu đang chạy |
|---|---|
| CTE đệ quy `WITH RECURSIVE emp AS (...)` (tra lịch định kỳ theo cây tổ chức, `resolveRuleDays`) | 154 (51%) |
| `SELECT w.day_type, h.paid ... s.*` (tra ca từng ngày, `resolveDay`) | 27 + 11 |
| `SELECT v.id, v.config_json ... FROM policy_versions v JOIN policies p` (`resolvePolicy`) | 16 |
| `INSERT INTO attendance_events ... 'IN' ... 'OUT' ON CONFLICT DO NOTHING` | 11 |
| Truy vấn của người dùng (danh sách chat, công việc, thông báo...) | mỗi loại 1 đến 6 |

`attendance_events` có 120 sự kiện `AUTO` trong 4 ngày gần nhất, lần tạo mới nhất lúc 00:00:01 giờ Việt Nam; từ đó đến
10:00 không có sự kiện `AUTO` mới nào. Nghĩa là cả buổi sáng vòng lặp chạy trọn vẹn mà không tạo ra gì.

### 1.3 Chi phí một lần gọi

`EXPLAIN (ANALYZE, BUFFERS)` (trong `BEGIN READ ONLY`, hoàn tác) của CTE đệ quy cho một nhân viên một ngày: planning
6 đến 24 ms (700 buffer chỉ để lập kế hoạch), thực thi 2,4 đến 5,4 ms. Bảng nhỏ nên thực thi rẻ; **thời gian lập kế hoạch
mới là phần lớn**, nhân với số lần gọi. Cả chuỗi cho một (nhân viên, ngày) gồm `resolvePolicy` + `resolveDay` (2 đến 3 câu,
một câu là CTE trên) + `INSERT` khoảng 30 ms CPU phía Postgres.

## 2. Nguyên nhân

### 2.1 Vòng chấm công tự động chạy mỗi giây và làm lại toàn bộ (điểm nóng số 1)

`apps/worker/src/main.ts` có `setInterval(tick, 1000)`; mỗi tick gọi `processHrmJobs` cho từng tenant, trong đó
`runAutoAttendance` -> `generateAutoAttendance` (`hrm-auto-attendance.ts`) với cửa sổ 3 ngày gần nhất. Hàm này liệt kê mọi
(nhân viên, ngày) có ca (`candidatesOf`) rồi **cho từng cặp** làm: `resolvePolicy` (1 câu), `dayContextForDate` -> `resolveDay`
(2 đến 3 câu gồm CTE đệ quy theo cây tổ chức) và `INSERT ... ON CONFLICT DO NOTHING`. Sau 00:00 mọi cặp đã có đủ sự kiện
`auto:<nv>:<ngày>:IN/OUT`, nên `INSERT` luôn trả 0 dòng, toàn bộ phần tra cứu phía trước là vô ích, nhưng vẫn lặp mỗi giây.

Đo được: 32 cặp xử lý mỗi giây (32 lượt quét `policies`), tức khoảng 130 đến 160 câu SQL mỗi giây, một backend gần như bận
liên tục. Tick còn có `runHrmAutomation` (1 transaction `SELECT ... FOR UPDATE SKIP LOCKED` mỗi giây dù chỉ chạy theo giờ
và theo ngày), `applyDueDecisions` (2 câu) và `runHrmReminders` (tự giãn 30 phút) cũng chạy mỗi giây.

### 2.2 Các điểm còn lại (chưa sửa trong đợt này, xếp theo mức tác động)

1. **Máy chạy Quy trình đọc cả trạng thái mỗi lần** (`PostgresProcedureStore.read` / `transaction`): mỗi `read` đọc
   `runtime_state.state` (JSON 736 KB nén) cộng toàn bộ `snapshot` của `instances` (4.937 dòng, 18 MB), mỗi `transaction`
   ghi lại cả JSON đó vào `runtime_state` (bảng 1,7 MB, 84.581 lượt quét, 25 dòng chết). Tốc độ hiện tại chỉ 1 lượt mỗi phút
   nên chưa phải nguyên nhân tải lúc này, nhưng đây là thiết kế O(số hồ sơ) cho mỗi yêu cầu và sẽ nóng lại khi dùng nhiều
   (tích luỹ 887 nghìn lần x 679 dòng).
2. **Bảng chấm công theo tháng** (`hrm-timesheet-inputs.ts`): gọi `resolveRuleDays` một lần cho từng ngày của kỳ (khoảng 30 lần
   x 8 ms) vì phòng ban hiệu lực tính theo ngày. Chỉ chạy khi người dùng mở bảng công.
3. **`information_schema.columns` mỗi yêu cầu**: 23 chỗ trong `packages/modules/hrm` hỏi xem cột/bảng đã migrate chưa
   (`hrm-chief-fallback.ts`, `hrm-personnel-decisions.ts`, `hrm-attendance-monitor.ts`, ...); thấy 6/300 mẫu. Kết quả dương
   không bao giờ đổi, nên cache theo tenant như `ruleTableExists` đã làm.
4. **`inventory_schema.material_inventory`** quét 21 lượt mỗi giây (58 dòng, tương ứng truy vấn `EXISTS` theo từng vật tư
   trong màn danh sách kho). Rẻ (1.226 dòng/giây) nhưng đáng gộp thành một truy vấn.
5. **Đồng bộ Quy trình của HRM và Tài chính** (`processHrmProcedureSync`, `processFinanceProcedureSync`) mỗi tick 3 đến 4 câu
   nhẹ mỗi tenant; rẻ (chỉ mục/bảng nhỏ) nên giữ.
6. Pool kết nối đã nhỏ (mặc định 10/tenant/dịch vụ, `idleTimeoutMillis` 30 giây; worker relay 2; realtime 4; thông báo 4; lõi
   chat 12). Lúc đo có 36+7 kết nối idle, không phải áp lực CPU: **không đổi**.

Ngoài tenant-db: `rabbitmq` 125% CPU, một tiến trình `python` 85% (tích luỹ 89 giờ CPU), `franken+` 32%. Các mục này nằm
ngoài phạm vi tenant DB nhưng cũng góp vào load 12-15; cần người phụ trách hạ tầng xem.

## 3. Thay đổi trong nhánh này

| Tệp | Thay đổi | Tác động ước tính |
|---|---|---|
| `packages/modules/hrm/src/lib/infrastructure/hrm-auto-attendance.ts` | Trước vòng lặp ứng viên, đọc MỘT lần các `external_event_id` nguồn `AUTO` trong cửa sổ; bỏ qua cặp (nhân viên, ngày) đã có cả `auto:<nv>:<ngày>:IN` và `:OUT` (đúng bằng trường hợp `INSERT` luôn trả 0 dòng). Cặp thuộc kỳ khoá vẫn đếm `lockedDays` như cũ; cặp thiếu một trong hai sự kiện vẫn xử lý như cũ. | Trạng thái ổn định: từ ~5 câu x 32 cặp mỗi giây về 1 câu (0,4 ms) mỗi lượt. Lần sinh đầu tiên của ngày không đổi. |
| `apps/worker/src/job-interval.ts` (mới) + `apps/worker/src/main.ts` | `createIntervalGate`; `processHrmJobs` chạy `runHrmAutomation`, `runAutoAttendance`, `applyDueDecisions`, `runHrmReminders` mỗi 30 giây mỗi tenant (biến `HRM_SLOW_JOBS_INTERVAL_MS`, 0 là mỗi tick như cũ). `processHrmProcedureSync` vẫn mỗi tick. | Mỗi giây giảm ~8 câu/transaction của HRM xuống ~1 mỗi 4 giây; kết hợp với dòng trên, phần chấm công tự động hết khỏi top. |
| Tests | `hrm-auto-attendance.spec.ts` (+4 ca: bỏ qua đủ IN/OUT, còn thiếu một thì vẫn ghi, đúng một câu đọc cho cả khoảng, kỳ khoá vẫn đếm); `job-interval.spec.ts` (3 ca) | Kết quả nghiệp vụ không đổi. |

Độ trễ chấp nhận được: ca mới thêm vào lịch được sinh sự kiện sau tối đa 30 giây (trước: dưới 1 giây); các đường dùng khác
(`hrm-timesheet-calculation`, bù khi lưu cấu hình riêng) gọi trực tiếp `generateAutoAttendance` nên không bị chậm.

**Dự kiến sau deploy** (cùng giờ cao điểm): `employee_profiles`, `organization_nodes`, `organization_node_assignments`,
`employees`, `policies`, `policy_versions`, `shift_definitions` từ ~32 lượt mỗi giây xuống dưới 1 lượt mỗi giây ở trạng thái
ổn định (nhịp 30 giây, mỗi lượt ~4 câu); `work_schedule_rule_days`/`rules` từ ~93 xuống dưới 3 lượt mỗi giây. CPU của một
backend gần như bận liên tục (khoảng 100% một nhân) sẽ về mức vài phần trăm.

## 4. Chỉ mục: vì sao không thêm

Đã `EXPLAIN` các câu nóng:

- Các bảng `work_schedule_rules` (13 dòng), `work_schedule_rule_days` (44), `shift_definitions` (3), `policies` (3),
  `policy_versions` (10), `organization_nodes` (88), `employees` (101) đã có chỉ mục thích hợp (`idx_hrm_work_schedule_rules_*`,
  `organization_assignments_user_status_idx`, ...). Planner chọn seq scan vì bảng chỉ 1 đến 8 trang: đúng và rẻ hơn dùng chỉ mục.
- `outbox_events` đã có `integration_outbox_pending_idx (occurred_at) WHERE published_at IS NULL`; hiện 0 seq scan.
- `procedure_schema.instances` đã có `procedure_instance_status_idx`; truy vấn của store đọc *mọi* hồ sơ nên chỉ mục không
  giúp, phải đổi thiết kế (mục 2.2.1).
- Truy vấn mới (`attendance_events` theo tenant, nguồn, ngày) dùng chỉ mục unique `(tenant_id, source, external_event_id)`
  hoặc seq scan 66 buffer (0,44 ms với 1.170 dòng); không cần chỉ mục mới.

Khi bảng lớn hơn nhiều (ví dụ `attendance_events` vượt hàng chục nghìn dòng) nên cân nhắc chỉ mục
`(tenant_id, source, work_date)`; chưa cần.

## 5. Cách đo lại sau deploy

Lấy hai mẫu cách nhau 60 giây (chỉ đọc) và so hiệu:

```sql
select extract(epoch from now()) as ts, schemaname||'.'||relname as tbl, seq_scan, seq_tup_read, idx_scan
from pg_stat_user_tables
where schemaname||'.'||relname in (
  'hrm_schema.work_schedule_rule_days','hrm_schema.work_schedule_rules','hrm_schema.employee_profiles',
  'hrm_schema.policies','hrm_schema.policy_versions','hrm_schema.shift_definitions',
  'core_schema.employees','core_schema.organization_nodes','core_schema.organization_node_assignments')
order by 2;
```

Chạy `docker exec -i <tenant-db> psql -U tenant -d savina -At < file.sql` hai lần cách nhau 60 giây; (`seq_scan` mẫu 2 trừ mẫu 1)
chia 60 là lượt mỗi giây. Trước: ~32 (HRM/Core), ~93 (`work_schedule_rule*`). Mục tiêu: dưới 1 và dưới 3.

Lấy mẫu truy vấn đang chạy (500 lượt x 0,1 giây, gom theo mẫu):

```sql
\pset tuples_only on
select 'S', md5(left(regexp_replace(query,'\s+',' ','g'),400)), left(regexp_replace(query,'\s+',' ','g'),200)
from pg_stat_activity where datname='savina' and state='active' and pid<>pg_backend_pid() and backend_type='client backend'
\watch 0.1 count=500
```

rồi `grep '^S' out | cut -d'|' -f2,3 | sort | uniq -c | sort -rn | head`. Trước: CTE `WITH RECURSIVE emp` chiếm 51%; sau: không
còn xuất hiện ở top. Đo thêm `docker stats` của `tenant-db` (trước 90 đến 125%) và `uptime` load average (trước 12-15).

Xác nhận chức năng: ngày mới có ca vẫn có sự kiện `AUTO` lúc 00:00 (`select max(created_at) from hrm_schema.attendance_events where source='AUTO'`).

## 6. Cấu hình Postgres đề xuất (CHƯA áp dụng, chờ chủ sản phẩm duyệt)

29/12/2026: phần lớn mục này đã đưa vào `compose.coolify.yml` (giá trị và lý do ở [toi-uu-ha-tang.md](toi-uu-ha-tang.md)).

Hiện: `shared_buffers` 128 MB (16384 trang), `work_mem` 4 MB, `effective_cache_size` 4 GB, `random_page_cost` 4, `jit` on,
`max_connections` 300, `shared_preload_libraries` rỗng, `log_min_duration_statement` -1, `track_io_timing` off. Chỉ ~43 kết
nối thực tế mỗi tenant DB.

Thứ tự thực hiện và rủi ro:

1. **Không cần restart**, rủi ro thấp (`ALTER SYSTEM` + `SELECT pg_reload_conf()`):
   - `log_min_duration_statement = 250ms`: ghi các câu chậm để lần sau có bằng chứng thay vì lấy mẫu. Rủi ro: log tăng nhẹ.
   - `random_page_cost = 1.1` (SSD): thiên về chỉ mục khi bảng lớn lên; với bảng hiện nay không đổi kế hoạch.
   - `jit = off`: tránh biên dịch JIT cho truy vấn OLTP có chi phí ước tính cao; không có JIT tạo khác biệt có lợi cho tải này.
   - `track_io_timing = on`: đo I/O thật; chi phí không đáng kể trên phần cứng hiện đại.
   - `idle_in_transaction_session_timeout = 60s`: đã thấy một kết nối `idle in transaction` trong mẫu; giải phóng khoá/dòng chết.
2. **Cần restart (một lần, trong cửa sổ deploy 2 phút)**:
   - `shared_preload_libraries = 'pg_stat_statements'` rồi `CREATE EXTENSION pg_stat_statements` (tenant DB và platform DB): cho
     biết chính xác thời gian theo từng câu, thay cho việc lấy mẫu. Chi phí 1 đến 2% CPU. Phải kiểm tra image có gói contrib.
   - `shared_buffers = 256MB` (DB 229 MB nên nằm trọn trong bộ nhớ đệm của Postgres; 128 MB hiện đã đạt cache hit 99,99% nên lợi ích nhỏ).
     Chỉ nâng khi `free -m` còn dư: máy đang swap đầy, **không nên nâng quá 256 MB** lúc này.
   - `max_connections = 100`: 300 chỉ tốn bộ nhớ chia sẻ, không tốn CPU; hạ khi đã chắc tổng pool các dịch vụ (api, worker, realtime,
     notification, hrm-api... mỗi nơi tối đa 10 x số tenant) dưới ngưỡng.
3. **Không khuyến nghị lúc này**:
   - Tăng `work_mem` (4 MB là đủ cho 229 MB dữ liệu; nhân với số kết nối dễ làm cạn RAM khi swap đã đầy).
   - `effective_cache_size`: đặt 2 GB cho đúng thực tế máy dùng chung (4 GB hiện tại là ước lượng lạc quan; chỉ ảnh hưởng chọn kế hoạch).
   - PgBouncer: 43 kết nối là quá ít để đáng; nút thắt là số câu và planning, không phải kết nối. Cân nhắc lại khi tenant tăng nhiều.

## 7. Phần chưa làm (đề xuất bước kế)

1. Máy chạy Quy trình: không nạp lại toàn bộ trạng thái; đọc theo hồ sơ (`readHistoryInstance`-style) và bỏ ghi lại
   `runtime_state` mỗi giao dịch (cần kế hoạch chuyển đổi: `idempotency` còn nằm trong JSON này). Việc lớn, cần thiết kế riêng.
2. Bảng công: gộp `resolveRuleDays` theo cả kỳ thay vì từng ngày (cần giữ đúng ngữ nghĩa phòng ban theo ngày hiệu lực).
3. Cache dương cho 23 chỗ `information_schema.columns` trong HRM; gộp `EXISTS` theo vật tư trong danh sách kho.
4. Nếu sau deploy vẫn còn nóng: đọc `pg_stat_statements` (mục 6.2) để xếp hạng chính xác thay vì suy ra từ mẫu.
