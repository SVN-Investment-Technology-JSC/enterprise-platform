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

## Xem trước người trong từng phòng ban

Dưới mỗi dòng phòng ban ở Cấu hình chung có "N người sẽ được tự thêm" (thu gọn/mở rộng; mở sẵn khi không quá 20 người) liệt kê tên, chức danh, đơn vị trực thuộc và vai sẽ được áp. Cuối danh sách là "Tổng: N người duy nhất sẽ được tự thêm" cùng cảnh báo. Xem trước tính theo cấu hình ĐANG SOẠN (đổi phòng ban, vai, "Gồm cả đơn vị con" thì tính lại sau khoảng 0,3 giây, không cần lưu).

- API: `POST /project-auto-units/preview`, body `{ units: [{ unitId, projectRoleId, includeChildren }] }`, chỉ đọc (không ghi gì). Chỉ `workspace.manage` hoặc quản trị tenant; người thường nhận 403. Trả `{ units: [{ unitId, name, projectRoleId, includeChildren, usable, count, members[], listTruncated }], uniqueTotal, addedTotal, truncated, truncatedCount, cutMembers[], warnings[], degraded? }`. Mỗi phòng ban trả tối đa 300 người đầu theo tên (`AUTO_PROJECT_PREVIEW_LIST_MAX`) kèm `count` thật; chưa có phân trang.
- Mỗi người: `userId, name, positionTitle, orgUnitName, alsoIn[]` (các phòng ban khác trong cấu hình mà người này cũng thuộc), `effectiveRoleId` và `effectiveFromUnitId` (vai thật sự được áp và phòng ban cho vai đó: vai nhiều quyền hơn thắng, hoà thì phòng ban đứng trước), `cut` (bị cắt vì vượt trần 300, sẽ không được thêm).
- Cảnh báo: phòng ban rỗng; phòng ban không còn trên cây tổ chức; vai đã xoá (phòng ban bị bỏ qua, `usable: false`); vượt trần 300 (nêu tên tối đa 20 người bị cắt); danh bạ không đọc được (`degraded`).
- Không lệch với thực thi: cả `applyAutoUnits` (`planAutoMembers`) lẫn xem trước (`previewAutoMembers`) gọi cùng hàm thuần `selectAutoMembers` trong `project-auto-units.ts`, cùng bước `resolveAutoUnitRoles` (bỏ vai đã xoá, chấm điểm vai) và cùng trần; test so khớp danh sách và vai của xem trước với kết quả `applyAutoUnits` thật.
- Chỉ người đang hoạt động và có tài khoản mới có trong danh bạ nên mới được liệt kê. Người đã nghỉ và nhân sự chưa có tài khoản không có trong danh bạ tổ chức mà Workspace đọc được, nên không thể đếm riêng theo phòng ban; giao diện chỉ nêu quy tắc này bằng một dòng ghi chú.
- Khác biệt duy nhất có thể có với lúc tạo thật: người tạo dự án (làm chủ nhiệm) bị loại khỏi danh sách thật, còn xem trước không biết ai sẽ tạo nên vẫn hiện người đó.

## Nhân viên cụ thể và loại bớt người thừa

Để dự án mới không có thành viên thừa khi chỉ gán theo cây đơn vị:

- Lưu trong CÙNG khoá JSON `auto_project_units` (không migration): `{ "units": [{ unitId, projectRoleId, includeChildren, excludedUserIds? }], "users"?: [{ userId, projectRoleId }] }`. Cấu hình cũ không có `users`/`excludedUserIds` đọc như rỗng. Lưu mà `users` rỗng thì khoá `users` bị bỏ khỏi JSON.
- `excludedUserIds` (theo từng dòng phòng ban, tối đa 500): người đó không được thêm TỪ DÒNG NÀY. Vẫn được thêm nếu có trong `users` hoặc thuộc dòng phòng ban khác không loại họ. Trên web: bấm "Không thêm người này" trên từng người trong danh sách xem trước; người đã loại hiện mờ, gạch tên, có nút "Hoàn tác"; số "N người sẽ được tự thêm" tính lại ngay.
- `users` (nhân viên cụ thể, tối đa 300, mỗi người một lần): luôn được thêm nếu còn đang làm việc và có tài khoản. Vai cá nhân THẮNG vai từ phòng ban (không so điểm quyền); người đã nằm trong phòng ban chỉ bị đổi vai, không thêm hai lần. Không được dùng vai `owner`.
- Thứ tự khi áp trần 300: nhân viên cụ thể trước, rồi theo phòng ban cấu hình, rồi theo tên (nên chọn cụ thể không bị cắt trước phòng ban). Vượt trần: `autoMembers.truncated = true`. Hình dạng response `autoMembers: { added, truncated }` không đổi.
- API: `PUT /project-archive-settings` nhận thêm `autoProjectUsers` (thay cả danh sách; `[]` để bỏ) và `autoProjectUnits[].excludedUserIds`; lưu riêng một phần không làm mất phần kia. Server trả 400 tiếng Việt khi: người không còn làm việc/không có tài khoản (chỉ kiểm người MỚI thêm vào danh sách), vai không hợp lệ hoặc là chủ nhiệm, trùng người, quá 300. GET: người sửa được cấu hình nhận đầy đủ `autoProjectUsers` và `excludedUserIds`; người khác nhận `autoProjectUsers: []`, bỏ `excludedUserIds` và số `autoProjectUserCount` (form "Dự án mới" dùng để báo "N nhân viên cụ thể").
- `POST /project-auto-units/preview` nhận thêm `users`; trả thêm `users[]` (vai, `usable`/`reason`, `cut`, `alsoIn`), mỗi người của phòng ban có `excluded` và `effectiveFromPersonal`, mỗi phòng ban có `excludedCount`.
- Quyền không đổi: ai sửa được Cài đặt chung Workspace (`workspace.manage` hoặc quản trị tenant) thì sửa được phần này.
