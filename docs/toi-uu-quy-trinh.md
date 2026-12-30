# Tối ưu module Quy trình (procedure-engine) — 29/12/2026

Nhánh `perf/toi-uu-quy-trinh` (từ `dev/release` a34c01b45). Phần B của đợt tối ưu ERP (số đo gốc:
`NGUYEN-ANH-FUEL/toi-uu-erp-2912.md`).

## Vấn đề đo được trên prod (chỉ đọc, 29/12)

Kho Postgres của Quy trình (`PostgresProcedureStore`) giữ cả state của máy chạy quy trình (mọi quy trình, mọi hồ sơ
đang chạy, khoá chống lặp) và **mỗi lần đọc state đều tải lại tất cả**. Gần như mọi request (`/workspace`, mở hồ sơ,
duyệt, tra cứu...) và mọi sự kiện của worker đều đọc state, nhiều khi 2–3 lần trong một request.

savina (psql trong container DB, giờ làm việc):

| Câu | Dữ liệu | Thời gian |
|---|---|---|
| `SELECT state FROM runtime_state` | 1 dòng, 4,4 MB JSON (2,25 MB nén) | 110–170 ms |
| `SELECT snapshot, definition_id FROM instances WHERE source_type IS DISTINCT FROM ...` | 198 hồ sơ, 4,1 MB | 150–246 ms |
| `SELECT v.snapshot FROM definitions JOIN versions ...` | 47 quy trình, 285 KB | 15–28 ms |
| `SELECT xmin, updated_at FROM runtime_state` (dấu phiên bản) | vài byte | 0,16–0,5 ms |

→ một lần `read()` ≈ 300–450 ms DB, cộng Node parse ~8,5 MB JSON và `structuredClone` 4,4 MB.

Mỗi lần ghi (`transaction()`) còn: đọc lại như trên dưới khoá `FOR UPDATE`, rồi **ghi lại cả 4,4 MB vào
`runtime_state.state`** (chỉ để giữ `idempotency` ~108 KB; phần quy trình/hồ sơ trong đó không ai đọc nữa từ khi có
bảng chiếu), và mỗi dòng bảng chiếu một câu INSERT (một hồ sơ 25 dòng nhật ký ≈ 60 câu; công bố một quy trình ghi lại
toàn bộ ≈ 2.250 câu tuần tự trong lúc giữ khoá state).

posotec: 0 hồ sơ của máy chạy quy trình, 8.570 hồ sơ lịch sử 1Office (19 MB) — câu đọc hồ sơ phải quét tuần tự cả bảng
(1.700 trang) để lấy 0 dòng.

## Đã đổi

### 1. Cache state trong bộ nhớ theo dấu phiên bản (đọc)

- `packages/modules/procedure-engine/src/lib/infrastructure/procedure-state-cache.ts` (mới): bản chụp state, dấu
  phiên bản, dựng lại theo từng dòng, gộp lần tải.
- `postgres-procedure-store.ts` — `read()`, `transaction()`, `loadConsistentSnapshot()`, `hasVersionColumn()`.

Cách chạy:

1. Mỗi lần `read()` chỉ chạy `SELECT version, xmin FROM runtime_state` (một dòng, không đụng cột JSON).
2. Trùng dấu với bản chụp đang giữ (và bản chụp chưa quá 60 giây) → trả `JSON.parse` của bản chụp: bên gọi nhận bản sao
   riêng, sửa thoải mái như trước, không ai sửa được bản trong bộ nhớ.
3. Lệch dấu → tải lại trong **một** transaction `REPEATABLE READ READ ONLY` (dấu và dữ liệu cùng một ảnh chụp): liệt kê
   `(id, xmin)` của hồ sơ và `(id, version_id, xmin)` của quy trình, **chỉ đọc snapshot của dòng đổi dấu**, dòng còn
   nguyên dấu cắt lại từ chuỗi JSON cũ. Một thao tác đổi một hồ sơ → tiến trình khác chỉ đọc lại một snapshot.
4. Nhiều request cùng thấy dấu mới → gộp thành một lần tải.
5. Tiến trình vừa ghi dựng luôn bản chụp sau khi ghi (ngay trong transaction, dùng chính JSON vừa ghi) và giữ sau khi
   commit, nên lần đọc kế tiếp của nó không tải gì.
6. Bản chụp giữ **một chuỗi JSON** cho cả state kèm vị trí từng dòng (không giữ cây object): GC không phải duyệt cây lớn,
   `JSON.parse` một chuỗi phẳng nhanh gấp ~3 lần ghép rồi parse.

Đúng với nhiều tiến trình / bản sao (procedure-api, worker, nhiều replica): mỗi bản chụp chỉ mang dấu của đúng trạng
thái DB mà nó phản ánh (đọc dấu + dữ liệu trong cùng ảnh chụp, hoặc trong transaction đang giữ khoá `FOR UPDATE` dòng
runtime_state mà mọi lần ghi khác đều phải chờ). Vì thế khi dấu khớp, kết quả giống hệt đọc thẳng DB; lần ghi của tiến
trình khác được thấy **ngay ở lần đọc kế tiếp** (độ trễ 0). Giới hạn tuổi 60 giây chỉ để chặn trên độ trễ với lần ghi
lách cả kho lẫn trigger (`session_replication_role = replica`, `DISABLE TRIGGER`).

`transaction()`: khoá dòng runtime_state (`SELECT version, xmin ... FOR UPDATE`), trùng dấu thì lấy state từ bản chụp
(không đọc lại 4 MB), lệch thì tải phần đổi ngay trong transaction.

### 2. `runtime_state.state` chỉ còn `idempotency` (ghi)

`persistedRuntimeState()` trong `postgres-procedure-store.ts`: khi đã có quy trình, ghi
`{"definitions":[],"instances":[],"idempotency":{...}}` thay vì cả state. Chưa có quy trình nào thì bảng chiếu trống
và kho (cùng đếm hạn mức ở Platform, `tenant-usage.ts`) đọc lại chính dòng này, nên ghi đủ như cũ. Bản app cũ đọc được cả
hai dạng (nó cũng chỉ lấy `idempotency` từ dòng này khi bảng chiếu có dữ liệu). savina: mỗi lần ghi 4,4 MB → ~108 KB.

### 3. Ghi bảng chiếu theo lô (ghi)

`writeInstances()` và nhánh ghi lại toàn bộ của `synchronizeNormalized()`: mỗi bảng một câu
`INSERT ... SELECT * FROM unnest($1::uuid[], ...)` (giữ thứ tự dòng, thứ tự khoá ngoại, kiểu và độ dài cột như INSERT
từng dòng; `actions` vẫn `ON CONFLICT (idempotency_key) DO NOTHING`). Uỷ quyền (`roles text[]`, hiếm) giữ mỗi dòng một
câu. Câu gắn phiên bản hiện hành gộp thành một `UPDATE ... FROM unnest(...)` có điều kiện loại quy trình lịch sử.

### 4. Migration tenant `procedure/0017-runtime-state-version.sql`

Đăng ký ở `packages/platform/entitlement/src/lib/tenant-migrations.ts` (`procedure-engine`, cuối mảng).

- `runtime_state.version bigint NOT NULL DEFAULT 0` (chỉ metadata, không viết lại bảng).
- Hàm `procedure_schema.bump_runtime_state_version()` + trigger `BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ... FOR EACH
  STATEMENT` trên `instances`, `definitions`, `versions`: mọi câu ghi ngoài kho (sửa tay bằng SQL, migration dữ liệu, nhập
  lịch sử 1Office...) tăng `version`, nên mọi tiến trình đọc lại phần đã đổi. BEFORE để lấy khoá dòng runtime_state
  trước khi đụng dòng nào (cùng thứ tự với kho → không deadlock). Kho đặt `SET LOCAL procedure.state_writer = on` nên
  trigger bỏ qua câu của chính kho; kho tự tăng `version` một lần trong câu upsert runtime_state.
- Chỉ mục bộ phận `procedure_instance_engine_started_idx ON instances (started_at DESC, id) WHERE source_type IS DISTINCT
  FROM 'oneoffice_history'` cho câu liệt kê hồ sơ của máy chạy quy trình (và câu so tập hồ sơ lúc ghi). Đo trên dữ liệu
  giả: 0,15 ms (index) so với 0,7 ms quét tuần tự; trên prod heap 1.000–1.700 trang thì quét tuần tự 3–6 ms.
- Không tạo sẵn dòng runtime_state: tenant chưa từng ghi state thì kho đọc thẳng như cũ cho tới lần ghi đầu tiên.

### 5. Việc nhỏ khác

- `apps/procedure-api/src/app/tenant-organization-context.client.ts`: giữ ngữ cảnh tổ chức 15 giây theo tenant, gộp lần
  gọi đang chạy. Trước đây MỖI request của Quy trình (cả `GET organization-context` gọi 2 lần) gọi Tenant Core dựng lại
  ngữ cảnh tổ chức (đọc employees, organization_nodes, users, assignments — nhóm bảng đang bị seq scan nhiều nhất).
  Người dùng chưa có trong bản đang giữ (vừa bổ nhiệm) thì gọi lại ngay; lỗi không được giữ. Cùng mức với phạm vi xem
  theo nhánh (`TenantDataScopeClient`, 15 giây); module khác giữ 30–60 giây. **Khác biệt duy nhất người dùng có thể
  thấy:** đổi sơ đồ tổ chức / bổ nhiệm có hiệu lực trong Quy trình chậm tối đa 15 giây.
- `workspace-link-events.factory.ts`: `ready()` của worker nhớ theo pool khi bảng đã có, không hỏi `to_regclass` ở mỗi sự
  kiện.
- Module Quy trình không có câu kiểm `information_schema` lúc chạy; các câu đó (trong số đo) thuộc module khác.

### Không đổi (cố ý)

- Hợp đồng `/api/procedure/v1/workspace` giữ nguyên: web (`packages/features/procedure-engine`,
  `packages/features/workspace/src/lib/procedure-api.ts`) và mobile (`module_business_service.dart`, kho) đọc cả
  snapshot hồ sơ và định nghĩa trong đó. Chi phí DB của endpoint này (cả câu 120–140 ms trong số đo) đã biến mất nhờ cache;
  còn lại là CPU dựng quyền từng hồ sơ và kích thước phản hồi.
- Gợi ý đợt sau (cần soát UI): `packages/features/workspace` gọi cả `/workspace` chỉ để tìm một hồ sơ (`loadInstance`)
  hoặc danh sách quy trình khởi tạo được — đổi sang `GET /instances/:id` và `GET /definitions/startable`.

## Số đo trước / sau

### Dữ liệu giả cỡ savina (máy local, PostgreSQL 17)

47 quy trình, 198 hồ sơ chạy (3,65 MB snapshot), 4.871 hồ sơ lịch sử, runtime_state 4,08 MB. Cùng dữ liệu, code cũ
(`a34c01b45`, không migration 0017) và code mới (có 0017). Trung vị.

| Thao tác | Trước | Sau |
|---|---|---|
| `read()` (dấu khớp) | 54–58 ms (3 câu, ~8 MB qua mạng) | **4,0 ms** (1 câu ~0,1–0,4 ms + parse) |
| `read()` ngay sau khi tiến trình khác đổi 1 hồ sơ | 45 ms | **11 ms** (đọc lại 1 snapshot) |
| `read()` lần đầu của tiến trình | 63 ms | 36 ms |
| `transaction()` đổi 1 hồ sơ | 171–175 ms | **46 ms** |
| `transaction()` đổi tên 1 quy trình (ghi lại toàn bộ bảng chiếu) | 2.530 ms | **545 ms** |
| `runtime_state.state` sau một lần ghi | 4,08 MB (963 KB nén) | **102 KB** |
| Số câu SQL của một lần duyệt (`procedure-store-sync.integration.spec.ts`, 6 / 16 hồ sơ) | 30 / 33 | 24 / 25 |

SQL thuần trên cùng dữ liệu: đọc cũ = runtime_state 20–22 ms + quy trình 1,7–3 ms + hồ sơ 15 ms; câu dấu mới 0,06–0,4 ms.

### Ước lượng trên prod savina

Mỗi `read()` từ ~300–450 ms DB xuống ~0,2–0,5 ms DB (+ vài ms CPU parse ở procedure-api). Đo 29/12: ~5 lần đọc state
mỗi phút trong giờ làm việc và rất ít lần ghi, nên gần như mọi lần đọc trúng cache. Mỗi lần ghi bớt ~400 ms đọc dưới
khoá và bớt ghi 4,4 MB (≈2,2 MB WAL/TOAST) vào runtime_state.

## Triển khai

1. Migration chạy ở migrator lúc khởi động stack (`procedure-engine/0017-runtime-state-version`), mỗi file một
   transaction, `lock_timeout 5s`. Chỉ thêm cột/hàm/trigger/chỉ mục; chạy lại được.
2. Code mới chạy được cả khi migration chưa chạy (hỏi catalog một lần mỗi pool; chưa có cột thì đọc thẳng như cũ, hỏi lại
   sau 60 giây).
3. Bản cũ chạy cùng lúc với migration mới (lúc cuốn chiếu / rollback image): đúng, vì trigger tăng `version` khi bản cũ
   ghi bảng chiếu và `xmin` runtime_state đổi ở mọi lần ghi. Chi phí phụ: trong lúc đó mỗi câu ghi bảng chiếu của bản cũ
   kèm một UPDATE runtime_state (bản cũ không đặt cờ `procedure.state_writer`).
4. Rollback chỉ lùi image là đủ; không cần lùi schema. Nếu chạy bản cũ lâu dài và muốn bỏ chi phí phụ ở bước 3:
   `ALTER TABLE procedure_schema.{instances,definitions,versions} DISABLE TRIGGER procedure_*_bump_state_version;`
   (bật lại trước khi deploy lại bản mới).
5. Biến môi trường (procedure-api và worker), mặc định không cần đặt:
   - `PROCEDURE_STATE_CACHE=off` — tắt cache, về đúng đường đọc cũ (blob gọn và ghi theo lô vẫn áp dụng).
   - `PROCEDURE_STATE_CACHE_MAX_AGE_MS` (mặc định 60000) — tuổi tối đa bản chụp trước khi dò lại từng dòng.
   - `PROCEDURE_STATE_CACHE_MAX_CHARS` (mặc định 64M ký tự) — state lớn hơn thì không giữ.
6. Bộ nhớ: mỗi tiến trình giữ một chuỗi JSON cỡ state cho mỗi tenant đang dùng (savina ~4 triệu ký tự ≈ 4–8 MB), mất theo
   pool khi pool rảnh quá 5 phút. Bù lại mỗi request không còn dựng 2–3 bản sao 4 MB như trước.

## Kiểm thử

- `procedure-state-cache.spec.ts` (mới, đơn vị): dấu phiên bản, dựng / tải lại chỉ dòng đổi, dùng JSON vừa ghi, đường
  legacy, thiếu dòng thì báo lỗi, bản sao riêng, giới hạn tuổi (chặn trên độ trễ), không để bản cũ đè bản mới, gộp lần
  tải, lỗi không bị giữ, cấu hình env.
- `procedure-state-cache.integration.spec.ts` (mới, PostgreSQL thật, `PROCEDURE_TEST_ADMIN_URL`): đọc lặp chỉ 1 câu và
  đúng như đường cũ; bên gọi sửa không làm bẩn cache; hai "tiến trình" (pool + cache riêng) thấy lần ghi của nhau ngay,
  chỉ đọc lại 1 snapshot; tiến trình vừa ghi không tải lại; blob gọn và đường cũ vẫn đọc đúng; ghi ngoài kho bằng SQL qua
  trigger; một transaction của kho tăng version đúng 1; rollback không lộ thay đổi dở; ghi song song từ hai tiến trình
  không mất lần nào; ghi lách trigger chỉ trễ tối đa bằng tuổi bản chụp; chưa có 0017 thì chạy như cũ, chạy 0017 xong
  tiến trình mới dùng cache, bản chưa biết cột vẫn ghi đúng; chạy lại migration không lỗi.
- `apps/procedure-api/src/app/tenant-organization-context.client.spec.ts` (mới).
- `tenant-migrations.spec.ts`: thêm kiểm 0017 ngay sau 0016; `node tools/check-migrations.mjs` OK.
- Bộ có sẵn: procedure-engine 840/843 (kể cả integration với PostgreSQL), procedure-api 14/14, web
  `features/procedure-engine` 551/551, entitlement 15/15. Lỗi còn lại có sẵn trên `dev/release` (đã chạy lại trên code
  gốc, cùng kết quả): `procedure-attachment-delete.integration.spec.ts` (2, quyền xoá của người vai I),
  `identity/tenant-limits.integration.spec.ts` (2, tính năng nền tảng), `worker/finance-procedure.e2e.spec.ts`
  (5, quyền ghi sổ Tài chính).
