# Hạn mức và tính năng theo tenant

Mục đích: cho doanh nghiệp nhỏ, startup dùng miễn phí trong một khung giới hạn; lớn lên thì phải nâng gói hoặc mua thêm.
Super admin đặt cho từng tenant: số người dùng, số quy trình, số dự án (tổng hoặc theo tháng), dung lượng, các giới hạn
khác, và bật/tắt tính năng. Mỗi mục có ba chế độ: **giới hạn** (có con số), **không giới hạn**, **chặn** (0). Vượt hạn
mức thì **chặn cứng**, hoặc **cho vượt nhưng ghi nhận để tính phí**.

Kiểu dữ liệu và danh mục tài nguyên nằm ở `packages/contracts/tenancy/src/lib/tenant-limits-catalog.ts` (nguồn sự thật;
thêm tài nguyên mới thì thêm vào `LIMIT_RESOURCES` hoặc `LIMIT_FEATURES`).

## Thứ tự áp dụng

Ghi đè theo tenant (chưa hết hạn) > gói đang dùng (`subscription_schema.subscriptions.plan_id`) > mặc định của danh mục.
Mặc định là **không giới hạn** (trừ `storage_gb` giữ 50 GB, chặn cứng, như trước). Nhờ vậy tenant đang chạy (Savina, An
Phát) không bị chặn khi nâng cấp hệ thống; chỉ bị giới hạn khi super admin đặt. Gói mua thêm (`tenant_limit_addons`) cộng
vào hạn mức khi đang trong khoảng `starts_on..ends_on`. Với chế độ `unlimited` và `blocked` thì gói mua thêm không có tác
dụng.

## Dữ liệu (DB platform, migration `migrations/platform/0019-tenant-limits.sql`)

- `subscription_schema.plan_limits`: thêm `mode` (`limited|unlimited|blocked`, mặc định `limited`),
  `overage_unit_price numeric(14,2) NULL`. `limit_value` cho phép 0 khi `mode` khác `limited`.
- `subscription_schema.plan_features(plan_id, feature_key, enabled)`.
- `subscription_schema.tenant_limit_overrides(tenant_id, resource_key, mode, limit_value, enforcement, overage_unit_price,
  expires_at, note, updated_by, updated_at)`, khoá chính `(tenant_id, resource_key)`.
- `subscription_schema.tenant_feature_overrides(tenant_id, feature_key, enabled, expires_at, note, updated_by, updated_at)`.
- `subscription_schema.tenant_limit_addons`: thêm `unit_price numeric(14,2) NULL`, `price_period` (`monthly|once`,
  mặc định `monthly`).
- `subscription_schema.subscriptions`: thêm `trial_ends_at timestamptz NULL`.
- Mọi thay đổi của super admin ghi `audit_schema.audit_logs` (ai, tenant nào, tài nguyên, giá trị cũ → mới).
- Migration viết chạy lại được (`IF NOT EXISTS`), tương thích ngược, không sửa migration cũ.

## API

Super admin (platform-admin, tiền tố `/api/platform/v1`):

| Phương thức | Đường dẫn | Việc |
|---|---|---|
| GET | `/limits/catalog` | `{ resources, features }` |
| GET | `/tenants/:tenantId/limits` | `TenantLimitsAdminView` |
| PUT | `/tenants/:tenantId/limits/:resourceKey` | `SetTenantLimitOverrideRequest`, tạo/sửa ghi đè |
| DELETE | `/tenants/:tenantId/limits/:resourceKey` | bỏ ghi đè, quay về gói / mặc định |
| PUT | `/tenants/:tenantId/features/:featureKey` | `SetTenantFeatureOverrideRequest` |
| DELETE | `/tenants/:tenantId/features/:featureKey` | bỏ ghi đè |
| POST | `/tenants/:tenantId/limit-addons` | `CreateTenantLimitAddonRequest` |
| DELETE | `/tenants/:tenantId/limit-addons/:addonId` | gỡ gói mua thêm |
| PUT | `/tenants/:tenantId/subscription` | `SetTenantSubscriptionRequest` |
| GET/POST/PUT | `/plans`, `/plans/:planId` | `PlanDetail`, `SavePlanRequest` (thay dữ liệu mẫu ở `/platform/plans`) |

Tenant admin xem của chính mình: `GET /api/platform/v1/tenant/limits` → `TenantOwnLimitsView` (chỉ đọc, mọi người dùng
đăng nhập của tenant xem được phần tính năng; phần hạn mức cho người có quyền quản trị).

Nội bộ giữa các dịch vụ (header `x-service-token`, tiền tố `/api/platform/internal/v1`):

- `GET /tenant-limits/:tenantId` (đã có, giữ nguyên hình dạng cho dung lượng, thêm `limits` cho mọi tài nguyên đã giải
  quyết đủ `EffectiveLimit`, thêm `features`). Phân hệ cũ vẫn đọc được.
- `POST /tenant-limits/:tenantId/check` thân `LimitCheckRequest` → `LimitCheckResponse` (Platform tự đếm mức dùng).
- `GET /tenant-features/:tenantId/:featureKey` → `FeatureCheckResponse`.

## Đếm mức dùng

Platform đếm trực tiếp trong DB tenant (đã có `withTenantCoreDatabase`), bảng chưa tồn tại (phân hệ chưa cấp) thì coi là
0. Tài nguyên theo tháng đếm theo tháng dương lịch giờ Việt Nam (`Asia/Ho_Chi_Minh`). Kết quả đếm giữ trong cache ngắn
(5 giây) để không đếm lại nhiều lần khi tạo hàng loạt.

## Chặn ở phân hệ

Mỗi chỗ tạo mới gọi `check` trước khi ghi. Vượt hạn mức chế độ chặn cứng → HTTP **402** thân `TenantLimitErrorBody`.
Tính năng bị tắt → HTTP **403** thân `TenantFeatureErrorBody`. Platform không trả lời được → **cho qua** (không để sự cố
Platform làm cả công ty không làm việc được), ghi log cảnh báo. Chế độ mềm (`soft`) vẫn cho làm và ghi nhận phần vượt.

Điểm chặn đợt này: `active_users` (tạo người dùng, mở lại tài khoản bị khoá), `procedure_definitions` (tạo, nhân bản),
`procedure_instances_month` (khởi tạo hồ sơ), `projects_total` và `projects_month` (tạo dự án, khôi phục dự án đã xoá),
`storage_gb` (đã có), `call_participants_max`, `feature.video_call`, `feature.meeting_link`, `feature.call_recording`.

## Tính phí

Hai nguồn: gói mua thêm có đơn giá (`unit_price`, theo tháng hoặc một lần), và phần vượt ở chế độ `soft` có
`overage_unit_price`. Màn super admin hiện **ước tính** phí tháng này (`TenantBillingEstimate`). Hệ thống chưa xuất hoá
đơn; số liệu để super admin lập hoá đơn bên ngoài.

## Giao diện

- Super admin: trang tenant `/platform/tenants/:tenantId` thêm tab **Hạn mức & tính năng**; trang `/platform/plans` nối
  API thật.
- Tenant admin: mục **Gói & hạn mức** trong cài đặt, thanh dùng/giới hạn (vàng từ 80%, đỏ khi hết), thông báo khi sắp hết.
- Khi bị chặn (402/403): web và mobile hiện đúng `message` của máy chủ, có nút/gợi ý "Liên hệ nâng gói", không báo lỗi chung chung.
