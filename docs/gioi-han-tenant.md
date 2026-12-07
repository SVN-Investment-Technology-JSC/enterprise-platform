# Hạn mức và tính năng theo tenant

Mục đích: cho doanh nghiệp nhỏ, startup dùng miễn phí trong một khung giới hạn; lớn lên thì phải nâng gói hoặc mua thêm.
Super admin đặt cho từng tenant: số người dùng, số quy trình, số dự án (tổng hoặc theo tháng), dung lượng, các giới hạn
khác, và bật/tắt tính năng. Mỗi mục có ba chế độ: **giới hạn** (có con số), **không giới hạn**, **chặn** (0). Vượt hạn
mức thì **chặn cứng**, hoặc **cho vượt nhưng ghi nhận để tính phí**.

Kiểu dữ liệu và danh mục tài nguyên nằm ở `packages/contracts/tenancy/src/lib/tenant-limits-catalog.ts` (nguồn sự thật;
thêm tài nguyên mới thì thêm vào `LIMIT_RESOURCES` hoặc `LIMIT_FEATURES`; tài nguyên mới tự có đủ bốn lớp cấu hình bên dưới).

## Thứ tự áp dụng

1. **Ghi đè theo tenant** (chưa hết hạn: `tenant_limit_overrides`, `tenant_feature_overrides`).
2. **Gói đang dùng** (`subscriptions.plan_id`; sau khi hết dùng thử với chính sách `fallback_plan` thì là gói dự phòng).
3. **Mặc định hệ thống** (`platform_limit_defaults`, `platform_feature_defaults`; sửa được ở `PUT /limits/defaults`).
4. **Hằng khởi tạo** `LIMIT_CATALOG_DEFAULTS` trong contract (chỉ dùng khi bảng mặc định hệ thống chưa có dòng): không giới hạn, trừ
   `storage_gb` 50 GB chặn cứng.

Gói có cờ `unlimited_by_default` (gói `full`): thứ gói không khai báo thì **không giới hạn / bật**, KHÔNG rơi xuống mặc định
hệ thống. Nhờ vậy siết mặc định hệ thống không ảnh hưởng tenant đang ở gói này.

Gói mua thêm (`tenant_limit_addons`) cộng vào hạn mức khi đang trong khoảng `starts_on..ends_on`, chỉ với chế độ `limited`
(`unlimited` và `blocked` thì không có tác dụng).

## Không ảnh hưởng tenant đang chạy

Migration `0019` tạo gói **`full`** ("Đầy đủ (không giới hạn)", `unlimited_by_default = true`, không có chính sách dùng thử)
và **gắn gói này cho mọi tenant hiện chưa có subscription** (trạng thái `active`, không hạn dùng thử). Chỉ thêm dòng, không
sửa dòng nào có sẵn; chạy lại không làm gì thêm (có điều kiện "chưa có gói `full`"), tenant tạo sau đó không bị động tới.
Hệ quả trên prod: Savina và tenant demo An Phát nhận subscription `full`; hành vi của họ giữ nguyên.

Ngoại lệ có chủ ý: gói `full` giữ dòng `storage_gb` = 50 GB, chặn cứng (như trước), vì phân hệ Kho tự chặn 50 GB và dùng
50 khi `limitValue` không phải số dương. Gói `full` không xoá được, không đổi được `unlimited_by_default`, không lưu trữ được.

Tenant tạo SAU migration và chưa được gán gói thì theo mặc định hệ thống (ban đầu: không giới hạn, trừ dung lượng).

## Hết hạn dùng thử

`subscriptions.trial_ends_at`. Trạng thái (`SubscriptionState`): `none` (chưa có gói), `active`, `trial` (còn hạn, kèm `daysLeft`),
`trial_expired`. Việc làm khi hết hạn (`TrialExpiredPolicy`), đặt ở hệ thống và ghi đè được theo tenant:

- `warn` (mặc định): chỉ hiển thị cảnh báo.
- `block_create`: mọi lần `check` với `adding > 0` bị từ chối, HTTP 402 code `TENANT_TRIAL_EXPIRED`.
- `fallback_plan`: dùng hạn mức/tính năng của gói dự phòng (`fallbackPlanKey`, bắt buộc khi chọn chính sách này).

Gói `full` không bị áp chính sách hết dùng thử.

## Cấu hình

Mọi thứ trước đây là hằng số đều sửa được ở bốn lớp:

| Lớp | Nơi sửa | Bảng |
|---|---|---|
| Mặc định hệ thống: hạn mức, tính năng, `warnPercent`, `onTrialExpired`, `fallbackPlanKey` | `GET/PUT /limits/defaults` | `platform_limit_defaults`, `platform_feature_defaults`, `platform_limit_settings` |
| Liên hệ hệ thống | `GET/PUT /platform-settings/support-contact` | `platform_support_contact` |
| Cấu hình riêng tenant: `warnPercent`, `onTrialExpired`, `fallbackPlanKey`, `customLimitMessage` | `PUT/DELETE /tenants/:id/limit-settings` | `tenant_limit_settings` |
| Liên hệ riêng tenant (trường `null` thì lấy của hệ thống) | `GET/PUT/DELETE /tenants/:id/support-contact` | `tenant_support_contact_overrides` |

- `warnPercent` (mặc định 80): ngưỡng chuyển trạng thái mức dùng sang `warning` (`limitState(used, limit, warnPercent)`).
- `customLimitMessage`: nối vào cuối thông báo 402/403 của tenant đó.
- Tenant chưa có subscription vẫn có cấu hình riêng (bảng riêng, không nằm trong `subscriptions`).
- `PUT /limits/defaults` sửa từng phần; dòng `reset: true` xoá dòng tuỳ chỉnh (về hằng khởi tạo).

## Dữ liệu (DB platform, migration `migrations/platform/0019-tenant-limits.sql`)

- `subscription_schema.plans`: thêm `version`, `description`, `updated_at`, `unlimited_by_default`. Gói có danh sách phân hệ
  (bảng nối sẵn có giữa gói và phân hệ), kiểm tra theo `module_registry`.
- `plan_limits`: thêm `mode`, `overage_unit_price`; `limit_value` cho phép 0 khi `mode` khác `limited`.
- `plan_features(plan_id, feature_key, enabled)`.
- `tenant_limit_overrides`, `tenant_feature_overrides` (khoá `(tenant_id, key)`, có `expires_at`, `note`, `updated_by`).
- `tenant_limit_addons`: thêm `unit_price`, `price_period` (`monthly|once`).
- `subscriptions`: thêm `trial_ends_at`.
- Các bảng cấu hình ở mục "Cấu hình".
- Mọi thay đổi của super admin ghi `audit_schema.audit_logs` cùng giao dịch (ai, tenant nào, thao tác, giá trị cũ và mới).
- Migration chạy lại được, chỉ thêm, không sửa migration cũ. Không gieo giới hạn mới vào gói chuẩn (chỉ gói `full`).

## API

Super admin (platform-admin, tiền tố `/api/platform/v1`; ghi cần CSRF). Phản hồi ghi hạn mức/tenant trả `TenantLimitsAdminView`
mới nhất. Gói trả bọc `{ plans }` (danh sách) hoặc `{ plan }` (một gói).

| Phương thức | Đường dẫn | Việc |
|---|---|---|
| GET | `/limits/catalog` | `{ resources, features }` |
| GET | `/limits/defaults` | `PlatformLimitDefaults` |
| PUT | `/limits/defaults` | `SetPlatformLimitDefaultsRequest` |
| GET | `/tenants/:tenantId/limits` | `TenantLimitsAdminView` (kèm `subscriptionState`, `daysLeft`, `contact`, ước tính phí) |
| PUT/DELETE | `/tenants/:tenantId/limits/:resourceKey` | ghi đè hạn mức / bỏ ghi đè (404 `OVERRIDE_NOT_FOUND` nếu chưa có) |
| PUT/DELETE | `/tenants/:tenantId/features/:featureKey` | ghi đè tính năng / bỏ ghi đè |
| DELETE | `/tenants/:tenantId/overrides` | xoá hết ghi đè, trả `ClearTenantOverridesResult` |
| POST | `/tenants/:tenantId/limit-addons` | `CreateTenantLimitAddonRequest` |
| DELETE | `/tenants/:tenantId/limit-addons/:addonId` | gỡ gói mua thêm |
| PUT | `/tenants/:tenantId/subscription` | `SetTenantSubscriptionRequest` (`planKey`, `trialEndsAt`, `enableModules`) |
| PUT/DELETE | `/tenants/:tenantId/limit-settings` | cấu hình riêng tenant |
| GET/PUT/DELETE | `/tenants/:tenantId/support-contact` | liên hệ riêng tenant (`TenantSupportContactView`) |
| GET/PUT | `/platform-settings/support-contact` | liên hệ hệ thống (`PlatformSupportContact`) |
| GET | `/plans`, `/plans/:planId` | `{ plans }`, `{ plan }` (`PlanDetail`, có `tenantCount`, `modules`) |
| GET | `/plans/modules` | `{ modules }` (`PlanModuleOption`): phân hệ chọn được cho gói |
| POST, PUT | `/plans`, `/plans/:planId` | `SavePlanRequest` (`modules` tuỳ chọn: không gửi thì giữ nguyên) |
| DELETE | `/plans/:planId` | 409 `PLAN_IN_USE` kèm `tenantCount` nếu còn tenant dùng; 409 `PLAN_PROTECTED` với `full` |
| GET | `/plans/:planId/tenants` | `{ tenants }` (`PlanTenantRef`) |
| POST | `/plans/:planId/preview` | thân `SavePlanRequest`; `PlanPreviewResult` (tenant nào vượt hạn mức mới, tính năng bị tắt), không ghi gì |
| POST | `/plans/:planId/clone` | `ClonePlanRequest` -> `{ plan }` |
| POST | `/plans/:planId/assign` | `AssignPlanRequest` -> `AssignPlanResult` (từng tenant thành công/thất bại) |
| GET | `/usage-overview?month=YYYY-MM` | `UsageOverview`: mọi tenant đang hoạt động |

Tenant xem của chính mình (mọi người dùng đăng nhập của tenant):

- `GET /api/platform/v1/tenant/limits` -> `TenantOwnLimitsView` (tính năng cho mọi người dùng; phần hạn mức cho quản trị tenant,
  người khác nhận `resources: []`). Có `subscriptionState`, `daysLeft`, `contact`, `warnPercent`, `onTrialExpired`, `customLimitMessage`.
- `GET /api/platform/v1/tenant/support-contact` -> liên hệ hiệu lực (hệ thống gộp với riêng tenant).

Nội bộ giữa các dịch vụ (header `x-service-token`, tiền tố `/api/platform/internal/v1`):

- `GET /tenant-limits/:tenantId` (hình dạng cũ giữ nguyên, chỉ thêm trường): `limits` đủ `EffectiveLimit`, thêm `features`.
  Khác cũ: `limitValue` là `null` khi không giới hạn hoặc bị chặn; Kho đang dùng 50 khi không phải số dương, nên Kho cần vá
  riêng nếu một tenant được đặt dung lượng không giới hạn hoặc chặn.
- `POST /tenant-limits/:tenantId/check` thân `{ resourceKey, adding? }` -> `LimitCheckResponse` (Platform tự đếm mức dùng; trả
  200 cả khi `allowed=false`).
- `GET /tenant-features/:tenantId/:featureKey` -> `FeatureCheckResponse`.

### Quy tắc `check`

`adding` mặc định 1. `unlimited` luôn cho. `blocked` từ chối mọi `adding > 0`. `limited` + `hard` từ chối khi `used + adding`
vượt hạn mức. `limited` + `soft` luôn cho và trả `overageAfter` (phần vượt, để tính phí). Hết dùng thử + `block_create` từ
chối mọi lần tạo (code `TENANT_TRIAL_EXPIRED`).

### Mức dùng tổng hợp

`GET /usage-overview` chỉ super admin, chỉ tenant đang hoạt động; đếm song song 3 tenant, mỗi tenant tối đa 5 giây (lỗi hoặc
quá hạn: `resources` rỗng kèm `error`), cache 60 giây. Tháng quá khứ: tài nguyên theo tháng đếm đúng tháng đó, tài nguyên tổng
vẫn đếm ở hiện tại (có `note`).

## Đếm mức dùng

Platform đếm trực tiếp trong DB tenant (qua `TenantCoreAccess.pool`), bảng chưa tồn tại (phân hệ chưa cấp, mã 42P01) thì coi là 0.
Tài nguyên theo tháng đếm theo tháng dương lịch giờ Việt Nam (`Asia/Ho_Chi_Minh`). Cache 5 giây. Quy trình đếm giống cách Procedure
Engine đọc: bảng chuẩn hoá, và khi định nghĩa lẫn hồ sơ đều trống thì đọc `runtime_state` JSON cũ; bỏ lịch sử 1Office.
**Platform không đo** `storage_gb`, `call_participants_max`, `procedure_from_standard`, `customers_total`, `ai_requests_month`:
phân hệ sở hữu tự đếm và tự chặn, Platform chỉ cung cấp hạn mức hiệu lực.

## Chặn ở phân hệ

Dùng thư viện `TenantLimitsClient` (`@enterprise-platform/platform-module-access`, hướng dẫn ở đầu file
`packages/platform/module-access/src/lib/tenant-limits-client.ts`):

```ts
const limits = new TenantLimitsClient();
await limits.assertWithinLimit(tenantId, 'projects_total');     // ném HTTP 402 TenantLimitErrorBody
await limits.assertFeature(tenantId, 'feature.video_call');     // ném HTTP 403 TenantFeatureErrorBody
```

`check` luôn hỏi Platform (cần mức dùng mới); `limits()` và `assertFeature` cache 30 giây. Platform lỗi hoặc quá 3 giây thì
**cho qua** và ghi log cảnh báo (không để sự cố Platform làm cả công ty không làm việc được). Chế độ mềm vẫn cho làm và ghi nhận
phần vượt.

### Điểm chặn đã gắn

Chặn nằm ở tầng application/service, trước khi ghi dữ liệu; mọi điểm cho qua khi hạn mức không đặt / không giới hạn / Platform lỗi
(gói `full` và tenant chưa có gói đi đúng đường cũ). Mã `TENANT_TRIAL_EXPIRED` và `message` của Platform đi nguyên vẹn tới client.

| Tài nguyên / tính năng | Nơi chặn | Ghi chú |
|---|---|---|
| `active_users` | `PlatformIdentityService.createCoreUser` (tạo lẻ), `updateCoreUser` (mở lại tài khoản `disabled` -> `active`), `PlatformDataImportService.importCoreData` | Nhập hàng loạt của super admin (`platformImport`) kiểm MỘT lần theo tổng số người (`adding`) trước khi tạo ai; từng người không kiểm lại (đếm có cache 5 giây). Giữ nguyên tài khoản đang hoạt động thì không tính |
| `procedure_definitions` | `ProcedureEngineApplication.createDefinition` | Chỉ tạo MỚI; sửa, công bố, mở lại bản nháp (`revise` chỉ đổi trạng thái cùng bản ghi), lưu trữ không tính. Nhập dữ liệu Platform kiểm trước theo số quy trình trong tệp |
| `procedure_instances_month` | `ProcedureEngineApplication.startInstanceDetailed` | Một điểm cho `POST instances`, `POST internal/instances` (Tài chính, Kho, Bảo trì, HRM, CRM gọi) và hồ sơ mở từ Workspace. Gọi lại cùng `idempotencyKey` (hồ sơ đã có) không bị chặn. Hồ sơ con tự mở khi một bước hoàn thành và hồ sơ do worker mở theo sự kiện KHÔNG chặn (đã là tiếp nối của một việc đang chạy) |
| `projects_total`, `projects_month` | `ProjectService.create` (kiểm cả hai) | Tạo dự án (`createProjectWithInitialTasks` đi qua đây) |
| `projects_total` | `ProjectDeletionService.restore` (dự án chưa huỷ), `ProjectService.update` (đưa dự án đã huỷ trở lại) | Không tính `projects_month` vì dự án không được tạo mới |
| `storage_gb` | `StorageQuotaService.ensureCapacity` (Kho tài liệu, Mạng nội bộ qua Kho) | `unlimited` không chặn; `blocked` chặn mọi lần tải lên với thông báo rõ. Giữ nguyên hình dạng cũ cho tenant thường; `StorageUsage` có thêm `mode` khi không phải `limited` |
| `call_participants_max` | `RealtimeCalls` (realtime-api): `invite`, `joinMeeting` | Trần = `min(trần hệ thống, hạn mức gói)`, tối thiểu 2; không bao giờ nới trần cứng `CALL_MAX_PARTICIPANTS`. `blocked` = 2 (chỉ 1-1). Chỉ áp cho cuộc/phòng mới mở (bản ghi lưu trần). `GET realtime/v1/calls/config` trả trần của tenant. Không đếm mức dùng |
| `feature.video_call` | `RealtimeCalls.invite` | Chặn BẮT ĐẦU cuộc gọi; nhận cuộc gọi (`accept`) không bị chặn. Ack lỗi `error: 'feature_disabled'` kèm `message` tiếng Việt |
| `feature.meeting_link` | `MeetingController.create` (tạo link, HTTP 403 `TENANT_FEATURE_DISABLED`), `RealtimeCalls.joinMeeting` (vào họp, ack `feature_disabled`) | Tra cứu theo mã (`by-code`) không chặn |
| `feature.call_recording` | `POST realtime/v1/calls/:callId/recording` (realtime-api), gọi từ `CallController.startRecording` trước khi ghi | Ghi âm chạy trên trình duyệt người ghi nên đây là rào ở bước bắt đầu (403 `TENANT_FEATURE_DISABLED`); máy chủ cũ (404) hoặc lỗi mạng thì ghi như trước |

Không gắn đợt này (danh mục ghi `enforced: false`): `procedure_from_standard`, `customers_total`, `ai_requests_month`,
`feature.data_export`, `feature.data_import`, `feature.custom_branding`, `feature.api_access`, `feature.ai_assistant`.

Kiến trúc: Workspace và Quy trình không được phụ thuộc package Platform (`architecture-boundary.spec.ts`), nên mỗi phân hệ có port
`TenantLimitsGate` (`application/tenant-limits.port.ts`) và bản HTTP `HttpTenantLimitsGate` (`infrastructure/http-tenant-limits.gate.ts`)
gọi `POST /tenant-limits/:tenantId/check`, cùng mẫu với `HttpPlatformLimits` của Kho. Identity, chat (Platform) dùng `TenantLimitGate`
trong cùng tiến trình (`assertWithin`, `assertFeature`). realtime-api là app nên dùng thẳng `TenantLimitsClient`.
Giá trị `PLATFORM_TENANT_LIMITS_URL` của compose (`.../internal/v1/tenant-limits`) và dạng gốc (`.../internal/v1`) đều được chấp nhận.

## Triển khai (Coolify)

Mỗi service dưới đây cần cả hai biến; giá trị bí mật chỉ đặt trên Coolify, không đặt trong repo. Compose
(`infrastructure/docker/compose.coolify.yml`, `compose.full.yml`) đã khai báo sẵn.

| Service | `INTERNAL_SERVICE_TOKEN` | `PLATFORM_TENANT_LIMITS_URL` | Dùng cho |
|---|---|---|---|
| `api` (Platform) | có (đã có) | không cần | chặn trong tiến trình (người dùng, họp bằng link); phục vụ endpoint hạn mức |
| `workspace-api` | có (qua `x-platform-access-environment`) | `http://api:3333/api/platform/internal/v1/tenant-limits` (đã thêm vào cùng khối) | dự án |
| `procedure-api` | như trên | như trên | quy trình, hồ sơ |
| `shared-api` | như trên | như trên (đã có) | dung lượng tệp (Kho, Mạng nội bộ) |
| `realtime-api` | THÊM MỚI | THÊM MỚI | trần số người, gọi, họp, ghi âm |
| `hrm-api`, `finance-api`, `inventory-api`, `maintenance-api`, `crm-api`, `correspondence-api`, `social-api` | có | có (nhận qua khối chung, chưa dùng) | không chặn ở đợt này |
| `worker`, `notification-worker` | có | không cần | không chặn (hồ sơ do sự kiện mở không bị chặn) |

Trên Coolify cần có `INTERNAL_SERVICE_TOKEN` (đã có) và redeploy `realtime-api` để nhận hai biến mới. Thiếu biến thì mọi điểm chặn
**cho qua** (ghi log cảnh báo "Không hỏi được hạn mức của Platform"), nghĩa là không đổi hành vi nhưng cũng chưa chặn.

## Tính phí

Hai nguồn: gói mua thêm có đơn giá (`unit_price`, theo tháng hoặc một lần), và phần vượt ở chế độ `soft` có
`overage_unit_price`. Màn super admin hiện **ước tính** phí tháng này (`TenantBillingEstimate`). Hệ thống chưa xuất hoá
đơn; số liệu để super admin lập hoá đơn bên ngoài.

## Phân hệ của gói

Gói có `modules: string[]` (khoá phân hệ trong registry, từ `GET /plans/modules`). Khi gắn gói (`PUT subscription` hoặc
`POST /plans/:id/assign`) với `enableModules: true`, phân hệ của gói mà công ty chưa có sẽ được kích hoạt bằng đúng luồng cấp
phân hệ hiện có (`setEntitlement`). Không bao giờ thu hồi phân hệ. Mặc định `false`.

## Giao diện

- Super admin: trang tenant `/platform/tenants/:tenantId` thêm tab **Hạn mức & tính năng**; trang `/platform/plans` nối
  API thật; màn mặc định hệ thống và tổng hợp mức dùng.
- Tenant admin: mục **Gói & hạn mức** trong cài đặt, thanh dùng/giới hạn (vàng từ `warnPercent`, đỏ khi hết), liên hệ nâng gói.
- Khi bị chặn (402/403): web và mobile hiện đúng `message` của máy chủ, có gợi ý "Liên hệ nâng gói", không báo lỗi chung chung.

## Kiểm thử

Test đơn vị trong `packages/platform/identity`, `packages/platform/module-access`, từng điểm chặn của phân hệ (client giả: chặn khi 402, cho qua khi ok, không ghi khi bị chặn) và `apps/realtime-api`. Test tích hợp PostgreSQL
(`tenant-limits.integration.spec.ts`, bật bằng biến `LIMITS_TEST_ADMIN_URL` trỏ tới PostgreSQL cục bộ dùng một lần; tạo và xoá
DB `limits_test_*`) chạy migration thật, kiểm tra tenant đang chạy giữ nguyên khi siết mặc định hệ thống, đếm mức dùng trong DB
tenant thật, quản lý gói.

Luồng thật Workspace -> Platform -> PostgreSQL: `apps/workspace-api/src/app/tenant-limits.integration.spec.ts` (cùng biến
`LIMITS_TEST_ADMIN_URL`; tạo và xoá DB `limits_wsi_*`): gói `full` và tenant chưa có gói tạo dự án không giới hạn; hạn mức
`projects_total` = 1 thì dự án thứ hai bị 402 và không ghi dòng nào; đổi sang không giới hạn thì tạo tiếp; `projects_month` tính cả dự án
đã xoá mềm; `TENANT_TRIAL_EXPIRED` đi nguyên mã tới lỗi 402.
