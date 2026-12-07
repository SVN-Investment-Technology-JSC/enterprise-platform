# Workspace: tự động thêm phòng ban vào dự án mới

Cài đặt: Dự án & Công việc → Cài đặt → Cấu hình chung → khối "Tạo dự án" → "Tự động thêm phòng ban vào dự án mới".

## Cấu hình (theo tenant, không code cứng tên phòng ban)

- Lưu trong `workspace_schema.workspace_settings`, khoá `auto_project_units`, giá trị `{ "units": [{ "unitId", "projectRoleId", "includeChildren" }] }`. Không có migration.
- `unitId`: đơn vị (không phải chức danh) trên cây tổ chức của tenant. `projectRoleId`: khoá trong "Vai trò trong dự án" của tenant, không được là `owner`. `includeChildren`: gồm cả nhân sự các đơn vị con.
- Tối đa 50 phòng ban, mỗi phòng ban một dòng. Tenant chưa cấu hình (hoặc danh sách rỗng) thì hành vi như cũ.
- API: `GET/PUT /project-archive-settings` (cùng cài đặt chung khác), trường `autoProjectUnits`. Ai cũng đọc được; chỉ `workspace.manage` hoặc quản trị tenant ghi được. PUT thay cả danh sách; `[]` là tắt. Server kiểm phòng ban còn trên cây tổ chức (khi đọc được danh bạ) và vai còn tồn tại.

## Khi tạo dự án

`POST /projects` (mọi nơi tạo dự án đều qua đây: web, mobile, trợ lý, nhập khẩu) sau khi tạo xong gọi `ProjectService.applyAutoUnits`:

1. Đọc danh bạ tổ chức. Danh bạ lỗi hoặc `degraded` thì bỏ qua êm và ghi log; dự án vẫn được tạo. Mọi lỗi trong bước này đều bị nuốt và ghi log.
2. Chọn người từ `people` (đang hoạt động, có tài khoản; người nghỉ nằm ở `formerPeople` nên không bao giờ được chọn). Một người ở nhiều phòng ban thì lấy vai mạnh hơn (nhiều quyền hơn), hoà thì phòng ban đứng trước trong cấu hình.
3. Không gồm đơn vị con: chỉ người thuộc trực tiếp phòng ban. Có gồm: cả người ở đơn vị con. (Người được bổ nhiệm đồng thời vào phòng ban và đơn vị con của nó coi là thuộc đơn vị con khi tắt "gồm đơn vị con".)
4. Trần 300 người; vượt thì cắt (thứ tự: theo phòng ban cấu hình rồi theo tên) và ghi log cảnh báo. Kết quả `autoMembers: { added, truncated }` trả về trong response tạo dự án.
5. Ghi bằng `INSERT ... ON CONFLICT DO NOTHING` trong một transaction: người đã là chủ nhiệm/thành viên/người tạo giữ nguyên vai, không bao giờ bị hạ hay đổi; gọi lại là idempotent.
6. Chỉ áp cho dự án mới, là ảnh chụp lúc tạo; đổi phòng ban hay cấu hình sau đó không ảnh hưởng dự án đã có.

Người tạo chọn thêm người ngay trong form tạo dự án vẫn hoạt động: web lấy danh sách thành viên hiện có (đã gồm người tự thêm) rồi gộp, nên không ghi đè.

## Thông báo

Cùng transaction ghi một sự kiện outbox `workspace.project.members-added` (người nhận là những người thực sự được thêm); notification-worker tạo mỗi người một thông báo "Bạn được thêm vào dự án". Khi số người định thêm vượt 50 thì không phát sự kiện (tắt thông báo hàng loạt).

## Giao diện

Web: khối "Tạo dự án" ở Cấu hình chung có danh sách phòng ban (chọn phòng ban, vai trò, công tắc "Gồm cả đơn vị con", thêm/bỏ), lưu bằng nút "Lưu cấu hình" của trang. Form "Dự án mới" hiện dòng "Sẽ tự thêm: ..." khi tenant có cấu hình. Mobile không có màn cài đặt này; tạo dự án qua cùng API nên tự hưởng.
