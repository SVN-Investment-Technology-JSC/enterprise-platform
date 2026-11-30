# Phân quyền động Tenant Portal

## Phạm vi

- Tenant admin quản lý role, permission và gán nhiều role cho một người dùng; có thể bổ sung riêng cho một người dùng một số action ngoài vai trò (quyền bổ sung).
- Permission là nhóm hành động Core/module được backend hỗ trợ; không phải mã quyền tùy ý do client khai báo.
- Danh mục action nằm ở `TENANT_PERMISSION_ACTIONS` (contracts-identity): Core (`core.users`, `core.organization`) và các module HRM, Inventory, Maintenance, Procedure, Workspace.
- Quyền vào module **suy ra từ action**: role có bất kỳ action nào của module thì vào được module đó. Tenant có được dùng module hay không do gói (entitlement) quyết định, không cấp lại cho từng role. Role không còn bước chọn module.
- Riêng Quy trình có người chỉ xử lý hồ sơ theo RACI nên có action `procedure.access` (chỉ vào module). Quyền xử lý từng hồ sơ theo RACI giữ nguyên.
- Chưa triển khai package, quota quy trình, quota user, deny rule, role lồng nhau hoặc phân quyền theo từng bản ghi.

## Mô hình và quy tắc

```text
User ── user_roles ── Role ── role_permissions ── Permission ── actionKeys
  └── user_permission_grants ── actionKeys (quyền bổ sung, ngoài vai trò)

Request → kiểm tra session/tenant → lấy revision hiện tại
        → cache quyền theo tenant + user + revision
        → kiểm tra action Core hoặc action module (module được vào = có action của module) + entitlement
        → thực thi nghiệp vụ
```

Hướng dẫn áp dụng và danh mục quyền module: [Phân quyền Inventory, Maintenance, Procedure](./tenant-module-permissions.md).

Quyền hiệu lực là hợp quyền từ các role và quyền bổ sung của user, rồi mở rộng theo `TENANT_ACTION_IMPLIES`; không có deny. Người dùng mới chưa có role thì không có quyền Core/module. Chỉ role hệ thống `tenant-admin` được quản trị phân quyền; không thể tự tạo permission `tenant.manage`, `platform.manage` hoặc wildcard.

Quyền bổ sung (`core_schema.user_permission_grants`, migration `0013`): chỉ nhận action nằm trong `TENANT_PERMISSION_ACTIONS` (từ chối `tenant.manage`, wildcard hoặc khóa lạ); không cấp cho user có role `tenant-admin`. Đổi/gỡ role không làm mất quyền bổ sung. Nếu role sau này cũng có action đó, giao diện báo "Trùng với vai trò". Mỗi lần thay ghi audit `user.permissions.replace` (actionKeys trước/sau), trigger tăng revision nên cache quyền bị vô hiệu và sự kiện `core.authorization.changed` được phát. Người nhận thông báo theo quyền (`usersWithPermission`) tính cả quyền bổ sung.

Role hệ thống không được sửa/xóa. Role còn người dùng hoặc permission còn role sử dụng phải gỡ liên kết trước khi xóa. Không cho phép thu hồi/vô hiệu hóa admin đang hoạt động cuối cùng; các thao tác ghi phân quyền và tài khoản được tuần tự hóa trong transaction của từng tenant. Người chỉ có quyền sửa user không được sửa tài khoản có role admin, kể cả admin đang bị vô hiệu hóa.

Role/permission/assignment nằm trong DB riêng của tenant. Tenant lấy từ session, không lấy từ body. Các thao tác ghi qua portal kiểm tra CSRF. Nhật ký thay đổi role, permission và gán role lưu tại `core_schema.authorization_audit`, gồm trước/sau và không lưu mật khẩu.

## Cache qua nhiều request

- Cache trong bộ nhớ mỗi API instance: tối đa 2.000 cặp tenant/user, TTL 30 giây; tối đa 64 quyết định module trên mỗi entry.
- Mỗi request vẫn đọc revision và trạng thái user từ DB; thay đổi role, permission, assignment hoặc user tăng revision bằng trigger.
- Khi revision khác, bỏ kết quả cũ và tính lại. Các instance dùng chung revision trong DB nên không phụ thuộc thông báo invalidation.
- Session, trạng thái tenant và entitlement không dùng lại từ cache RBAC. Sau khi transaction thu hồi quyền commit, request mới phải kiểm tra quyền mới. Request đang xử lý trước đó không bị hủy hồi tố.
- Đây không phải cache toàn bộ phản hồi xác thực: vẫn có truy vấn DB mỗi request, nhưng tránh lặp các phép join tổng hợp quyền.

## API

Tiền tố: `/api/platform/v1`. Các API phân quyền dưới đây chỉ dành cho tenant admin.

| Endpoint | Method | Kết quả / dữ liệu ghi |
|---|---|---|
| `/tenant-permission-actions` | GET | Danh mục action Core |
| `/tenant-permissions` | GET, POST | Danh sách hoặc tạo `{ name, description, actionKeys }` |
| `/tenant-permissions/:id` | GET, PATCH, DELETE | Chi tiết, cập nhật, xóa permission |
| `/tenant-roles` | GET, POST | Danh sách hoặc tạo `{ name, description, permissionIds }`. `moduleKeys` trả về chỉ để hiển thị (suy từ action); client gửi `moduleKeys` sẽ bị bỏ qua |
| `/tenant-roles/:id` | GET, PATCH, DELETE | Chi tiết, cập nhật, xóa role |
| `/tenant-users/:id/roles` | GET, PUT | Xem/thay toàn bộ `{ roleIds }`; mảng rỗng thu hồi toàn bộ role |
| `/tenant-users/:id/permission-grants` | GET | `{ actionKeys, grants: [{ actionKey, grantedBy, grantedAt }] }` |
| `/tenant-users/:id/permission-grants` | PUT | Thay toàn bộ quyền bổ sung `{ actionKeys }` (CSRF); trả cùng dạng như GET |

Danh sách user (`coreUsers`) trả thêm `directActionKeys`. API user và organization hiện có kiểm tra action tương ứng. Không gán role bằng trường `systemRole` trong API tạo/sửa user của portal. API gán role membership cũ bị chặn để tránh tồn tại đường cập nhật khác.

Lỗi chính: `400` dữ liệu không hợp lệ; `401` phiên/user không hoạt động; `403` thiếu quyền/CSRF; `404` không tìm thấy trong tenant; `409` trùng tên, còn liên kết, role hệ thống hoặc mất admin cuối cùng.

## Giao diện

- `/authorization`: danh sách–chi tiết, tab Vai trò/Permission, tìm kiếm, lọc, phân trang, form tạo/sửa chiếm toàn bộ chiều ngang (thay cột danh sách, không dùng popup) và xác nhận xóa tại nút.

### Trang `/authorization`: cách dùng và hành vi

- Dải "Cách phân quyền hoạt động" dưới tiêu đề giải thích chuỗi Hành động, Permission, Vai trò (kèm số lượng thật, bấm để mở tab tương ứng); thu gọn được và nhớ lựa chọn trong `localStorage`. Dưới thanh tab có một dòng mô tả cho tab đang chọn.
- Tạo/sửa mở form chiếm toàn bộ chiều ngang, thay cho cột danh sách; nút "Quay lại danh sách" ở đầu form. Form gồm thẻ "1. Thông tin định danh" và thẻ "2. Danh mục hành động" (Permission, chọn theo module bằng `ActionPicker`) hoặc "2. Chọn Permission" (vai trò). Thanh lưu dính đáy hiện "Chưa có thay đổi" hoặc "Thay đổi: +N / -M"; "Lưu lại" chỉ bật khi form hợp lệ và (đang tạo mới hoặc có thay đổi).
- Còn thay đổi chưa lưu thì Hủy bỏ, Quay lại, đổi tab, tạo mục khác hay mở người dùng từ thẻ KPI đều hỏi xác nhận, và trình duyệt cảnh báo khi đóng tab hoặc tải lại.
- Permission còn giữ khóa hành động không còn trong `TENANT_PERMISSION_ACTIONS` (ví dụ `hrm.device.manage`) thì form hiện nhóm "Không còn trong danh mục" với chính khóa đó, đếm vào "Đã chọn"; bỏ chọn để gỡ khỏi permission.
- Vai trò chưa có Permission nào thì form vai trò hiện trạng thái trống kèm nút mở form tạo Permission.
- Lưu hoặc xóa xong chỉ hiện thông báo thành công (tải lại ngầm); nút "Làm mới" vẫn báo "Đã làm mới". Xóa xong chọn mục liền kề. Mục đang được dùng không xóa được và hiện lý do ngay cạnh nút Xóa.
- API và dữ liệu gửi đi không đổi: Permission gửi `{ name, description, actionKeys }`, vai trò gửi `{ name, description, permissionIds }`.
- `/users`: popup gán nhiều role, xem quyền tổng hợp; nút "Bổ sung quyền hạn ngoài vai trò" mở popup chọn action (chip trong khối "Bổ sung ngoài vai trò", gỡ bằng nút ✕, báo "Trùng với vai trò" khi trùng) và huy hiệu quyền bổ sung ở bảng; CRUD user hiển thị theo quyền được cấp.
- Menu, trang organization và các thao tác liên quan kiểm tra quyền hiển thị; backend vẫn là nơi quyết định cho phép.
- Giữ component, màu và bố cục hiện tại của hệ thống; áp dụng SearchableSelect, Dialog và Popconfirm theo skill UI. Tham chiếu Stitch qua MCP, không thay đổi dự án Stitch.

## Cập nhật DB và chạy thử

Luồng migration: `0005-tenant-rbac-legacy-compat.sql` → `0005-tenant-rbac.sql` → ... → `0011-module-access-from-actions.sql` → ... → `0013-user-permission-grants.sql` trong `migrations/tenant/core`. `0013` thêm bảng `user_permission_grants` và trigger tăng revision. `0011` cấp action `procedure.access` (qua permission hệ thống "Truy cập Quy trình (hệ thống)") cho role đang có module Quy trình hoặc `*` để giữ nguyên quyền hiện có; chỉ chạy một lần. Bảng `role_modules` được giữ để đối chiếu nhưng mã nguồn không còn đọc/ghi. Không thay đổi checksum của migration RBAC gốc.

1. Sao lưu DB và xác nhận `.env`/biến môi trường trỏ đúng môi trường cần triển khai.
2. Chạy từ thư mục gốc: `pnpm nx run migrator:rbac-migrate`.
3. Build/khởi động API và web theo quy trình hiện có, đăng nhập Tenant Portal bằng admin và kiểm tra `/authorization`.

Target chuyên biệt chỉ chạy registry migration và RBAC cho DB tenant active/disabled có cấu hình DB active; không chạy seed hoặc cleanup CRM. Migration dừng khi không kết nối/resolve được DB. Tenant tạo mới được áp dụng RBAC trong provisioning.

DB chưa có RBAC được backfill một lần: tài khoản `tenant-admin` cũ nhận role admin, người dùng thường cũ nhận `legacy-tenant-user` để giữ quyền truy cập module nhưng không nhận quyền quản trị Core. Admin cần chuyển các user chuyển tiếp sang role phù hợp. Role chuyển tiếp không được gán mới. Chạy lại migration không phục hồi role đã thu hồi. Phiên tenant membership kiểu cũ cần đăng nhập lại bằng luồng Tenant Portal.

### Nâng cấp schema RBAC cũ (`code` / `permission_key`)

- Migration tương thích chạy trước RBAC, đổi `roles.code` thành `key`, chuẩn hóa `role_permissions.permission_id`; giữ ID role, liên kết user–role và thời điểm gán. Không backfill lại từ `users.system_role` khi đã có bảng gán role cũ, kể cả user đang không được gán role.
- Lưu bản chụp roles, role_permissions, role_modules, user_roles tại `core_schema.rbac_legacy_archive` trước khi chuyển đổi. Bản chụp dùng để đối chiếu/khôi phục có kiểm soát, không phải thao tác rollback tự động.
- Các action Core được hỗ trợ ánh xạ một-một sang permission. Quyền tương thích cũ của hai role hệ thống (`*`, `tenant.manage`, quyền module cũ) được giữ trong bản chụp; quyền hiệu lực mới của hai role này theo quy tắc hệ thống và module access, không biến wildcard thành permission tùy biến.
- Gặp role disabled, quyền tùy biến không có ánh xạ, tên trùng không phân biệt hoa thường, không có admin hoạt động hoặc schema trộn lẫn: dừng và báo lỗi để rà soát, không tự bật role hay nâng quyền. Không xóa/reset DB.
- DB mới hoặc DB đã có `permission_id` bỏ qua bước chuyển đổi. Chạy lại không nhân bản bản chụp hoặc phục hồi quyền đã thu hồi.
- Sau khi sao lưu và kiểm tra môi trường, chạy `pnpm nx run migrator:rbac-migrate` để chỉ cập nhật RBAC. `pnpm db:provision` cũng chạy bước tương thích, nhưng còn chạy các bước provision/seed/cleanup hiện hữu ngoài RBAC.

**Migration chưa được áp dụng vào dữ liệu tenant hiện có trong lần triển khai mã nguồn này.** Kiểm thử PostgreSQL dùng DB tạm độc lập, được dọn sau khi chạy.

## Kiểm thử

```powershell
pnpm nx run-many -t test lint typecheck -p platform-identity platform-data-import contracts-identity web web-e2e migrator api
pnpm nx run-many -t build -p api web migrator
pnpm nx run web-e2e:e2e-rbac
```

Để chạy integration test DB, đặt `RBAC_TEST_ADMIN_URL` tới PostgreSQL local dành cho kiểm thử có quyền tạo DB, rồi chạy `pnpm nx run platform-identity:test --skipNxCache`. Test tự tạo/xóa DB tên `rbac_test_<uuid>`; không sửa DB tenant hiện có. Không đưa mật khẩu thật vào tài liệu hoặc commit.

Các tình huống bao phủ: CRUD/gán/thu hồi, hợp quyền (role + quyền bổ sung), cache và revision, phân tách tenant, chống nâng quyền, liên kết đang dùng, chạy lại migration và đồng thời thu hồi admin cuối cùng. Test giao diện chạy Chromium với API fixture riêng: tạo permission → role → gán user → sửa → thu hồi/xóa; user chỉ đọc, bổ sung rồi gỡ quyền ngoài vai trò (fixture hai endpoint `permission-grants`) và bố cục mobile. Đây là kiểm thử UI với fixture, không thay thế UAT toàn hệ thống bằng phiên đăng nhập thật và API/DB thật.

Kết quả kiểm tra mã nguồn: 43 test identity (có PostgreSQL integration, thêm 4 test nâng cấp schema cũ), 5 test data-import, 2 test API, 15 test web và 3 test Chromium qua. Test nâng cấp tái hiện lỗi `42703`, giữ 45 liên kết gán role, kiểm tra CRUD sau nâng cấp, chạy lại an toàn, ánh xạ Core và từ chối dữ liệu chưa hỗ trợ. Build API/web/migrator và typecheck qua; lint không có lỗi, còn 2 cảnh báo từ code có sẵn. React Doctor không có lỗi, còn 13 cảnh báo về độ phức tạp component/tra cứu mảng; chưa mở rộng thành đợt refactor ngoài phạm vi chức năng.
