# SVN Connect theo mẫu khách hàng — Triển khai (phase 2)

Checklist triển khai cho đợt "Connect theo mẫu khách hàng" sau khi gộp phase 1 (W1, W2, W4, W5, W6) và phase 2
(W0 tài khoản chung + W3 mời/nhóm/sự kiện + W7 vùng Cá nhân). Nhánh `feat/connect-theo-mau-khach`.

> Lưu ý: "Tính lại công" KHÔNG thuộc đợt này (nhánh riêng); không chạy gì cho nó ở đây.

## 1. Migration (chạy migrator như thường lệ)

Migrator tự áp theo thứ tự. Tất cả idempotent (`IF NOT EXISTS`, `SET LOCAL lock_timeout='3s'`), API chạy được cả khi chưa áp
(kiểm cột `hasColumn`/`schemaReady`, tính năng mới báo 409/503, luồng cũ không đổi).

### Tenant core (mọi DB tenant) — `migrations/tenant/core/`

| Thứ tự | File | Phần |
|---|---|---|
| 0071 | `0071-connect-khach-crm-quyen.sql` | nền: gắn tài khoản ↔ CRM, quyền cổng, `conversations.crm_order_id`, `messages.erp_card` |
| 0072 | `0072-connect-tai-khoan-chung.sql` | W0: `customer_accounts.privacy` (bản sao), vết người mời, `customer_invitations.short_code_hash` |
| 0073 | `0073-connect-rieng-tu-tu-xoa.sql` | W1: tin tự xoá (`messages.expires_at`), cho phép tự xoá / xuất PDF |
| 0074 | `0074-connect-luu-an-tin-mau-tra-loi.sql` | W2: lưu tin, xoá với tôi, mẫu trả lời nhanh, hạn thu hồi |
| 0075 | `0075-connect-moi-dong-nghiep-nhom-su-kien.sql` | W3: mời đồng nghiệp, nhóm khách tạo, cây người mời, sự kiện nhóm |
| 0076 | `0076-connect-crm-don-hang-khuyen-mai.sql` | W4: nhãn CRM lời mời, khuyến mãi, nút thẻ ERP, đợt thông báo |
| 0077 | `0077-connect-lien-ket-nghiep-vu.sql` | W5: liên kết tin ↔ bản ghi ERP (Biến thành…, Hub), `work_settings` |
| 0078 | `0078-connect-goi-nhom-hop-online.sql` | W6: gọi nhóm/họp online, thiết bị mặc định, lịch sử gọi |
| 0079 | `0079-connect-vung-ca-nhan.sql` | W7: vùng Cá nhân (chỉ có dữ liệu ở DB vùng cá nhân; bảng rỗng ở DB doanh nghiệp) |

### Platform (DB nền tảng) — `migrations/platform/`

| Thứ tự | File | Phần |
|---|---|---|
| 0035 | `0035-connect-dang-nhap-mat-khau.sql` | W0: `account_login_handoffs` (mã chuyển một lần từ trang ERP) |
| 0036 | `0036-connect-tai-khoan-chung.sql` | W0: cột tài khoản trên `connect_identities`, vết người mời, cột phiên, `invite_short_codes`, `account_terms` |
| 0037 | `0037-connect-vung-ca-nhan.sql` | W7: `tenancy_schema.tenants.system_kind`, `connect_platform_schema.personal_space`, `personal_accounts` |

Đã đăng ký: `apps/migrator/src/main.ts` (platform 0034→0037), `packages/platform/entitlement/src/lib/tenant-migrations.ts`
(`TENANT_CORE_MIGRATIONS` 0071→0079), harness kiểm thử `packages/platform/connect/src/test-support/connect-harness.ts`.

## 2. Dựng tenant hệ thống của vùng Cá nhân (W7) — MỘT LẦN, sau platform 0037

Vùng Cá nhân nằm ở MỘT DB riêng của tenant hệ thống ẩn (`slug = 'ca-nhan'`, `system_kind = 'connect_personal'`): không người dùng ERP,
không quản trị, không gói/hạn mức. Chưa dựng thì api vẫn chạy, route cá nhân trả 503 `personal_not_ready`, luồng doanh nghiệp không đổi.

```
# Xem trước:
PLATFORM_DATABASE_URL=… TENANT_DATABASE_ADMIN_URL=… DRY_RUN=1 node scripts/connect-personal-space-provision.mjs
# Dựng thật (idempotent):
PLATFORM_DATABASE_URL=… TENANT_DATABASE_ADMIN_URL=… node scripts/connect-personal-space-provision.mjs
```

- `TENANT_DATABASE_ADMIN_URL`: chuỗi kết nối có quyền `CREATE DATABASE` (như khi Super admin tạo công ty).
- Tuỳ chọn: `PERSONAL_DB_NAME` (mặc định `tenant_ca_nhan`), `PERSONAL_DB_HOST`/`PERSONAL_DB_PORT`, `PERSONAL_DB_SECRET_REF` (mặc định `TENANT_DATABASE_URL_CA_NHAN`), `PERSONAL_SLUG` (mặc định `ca-nhan`).
- Script KHÔNG tạo người dùng/quyền/gói.
- Sau script: **chạy lại migrator** để `migrateTenantCoreSchemas` áp core 0061–0079 lên DB vừa tạo.

## 3. Biến môi trường (Coolify)

### api
| Biến | Giá trị / mặc định | Dùng cho |
|---|---|---|
| `CRM_API_URL` | `http://crm-api:3344/api/crm` | W4/W5: thẻ ERP, đơn khách, Hồ sơ ERP, hoá đơn |
| `WORKSPACE_API_URL` | `http://workspace-api:3337/api/workspace` | W5: Biến thành… công việc/dự án |
| `MAINTENANCE_API_URL` | `http://maintenance-api:3335/api/maintenance` | W5: sự cố từ chat |
| `CONNECT_PORTAL_ORIGIN` | `https://connect.svndts.com` | dựng link mời/QR/nhóm (phải GIỐNG ở api và realtime-api) |
| `TENANT_DATABASE_URL_CA_NHAN` | chuỗi kết nối DB vùng Cá nhân | W7 (nếu KHÔNG dùng `TENANT_DATABASE_URL_TEMPLATE`) |
| `CONNECT_CARD_SWEEP_MINUTES` | mặc định `10` (tuỳ chọn; 0 = tắt từng công ty) | W4: nhịp quét làm mới thẻ ERP |

(api env đã dedupe: mỗi biến xuất hiện đúng một lần trong khối `api`.)

### worker, realtime-api, migrator, notification-worker
- `TENANT_DATABASE_URL_CA_NHAN`: cần ở **worker, realtime-api, migrator, notification-worker** (và api) để đọc/ghi DB vùng Cá nhân — trừ khi dùng `TENANT_DATABASE_URL_TEMPLATE` với `{databaseName}` cho mọi tenant.
- realtime-api: `CONNECT_PORTAL_ORIGIN` phải GIỐNG api.

### web
| Biến | Giá trị / mặc định | Dùng cho |
|---|---|---|
| `CONNECT_ERP_ORIGIN` | mặc định tên miền ERP chính thức | W0: URL đăng nhập chung ERP cho khách (nút "Đăng nhập" ở cổng khách) |

## 4. Dịch vụ cần deploy

`api`, `worker`, `realtime-api`, `web`, `notification-worker`.

## 5. Kiểm sau deploy

1. Super admin › SVN Connect: thấy "Thoả thuận ứng dụng của khách" (W0) và "Vùng Cá nhân của khách" (W7) hiện "Đã dựng".
2. Danh sách Công ty ở Super admin KHÔNG có "Cá nhân" (tenant hệ thống ẩn).
3. ERP `/login`: gõ số điện thoại khách → chuyển sang cổng khách (handoff một lần). `/dang-nhap#<mã>` vào đúng doanh nghiệp.
4. Cổng khách: tab "Công việc | Cá nhân"; menu ＋ có "Tạo nhóm", "Mời đồng nghiệp"; Danh bạ có "Đồng nghiệp" và "Bạn bè"; khách chưa có tài khoản thấy nhắc "Tạo tài khoản".
