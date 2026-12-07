# Sửa đơn từ sau khi đã duyệt (HRM)

Khi đơn đã duyệt có thay đổi (đổi ngày công tác, giờ làm thêm, ngày nghỉ...), người có thẩm quyền sửa thẳng đơn, không bắt nhân viên
huỷ và tạo lại. Đơn **giữ trạng thái đã duyệt**: không về chờ duyệt, không duyệt lại, không phát sự kiện đổi trạng thái.

## Ai được sửa

Quyết định ở máy chủ (`domain/post-approval-edit.ts`, `decideEditAuthority`), theo thứ tự:

1. **Không ai tự sửa đơn của chính mình** (dùng luật tự duyệt hiện có: `allow_self_approval`), người tạo hộ không tự sửa đơn mình
   tạo hộ. Nhân viên chủ đơn không sửa đơn đã duyệt của mình.
2. **Người có quyền `hrm.request.edit_approved`** (hành chính nhân sự, quản trị; mặc định gán cho vai trò mẫu HRM
   "Trưởng phòng nhân sự", "Chấm công viên" và mọi quản trị `hrm.manage`; tenant tự thêm / bớt cho vai trò khác) sửa mọi đơn.
   Quyền này kéo theo `hrm.request.read`.
3. **Người duyệt hợp lệ của đơn theo cấu hình duyệt**, không cần `hrm.request.edit_approved`:
   quản lý trực tiếp, người duyệt cấp trên (trong phạm vi cấp dưới), chức danh chỉ định / dự phòng (mọi người trong nhóm duyệt
   song song, một người đủ quyền, không cần người kia đồng ý), người có `hrm.request.approve.all`, và **người đã duyệt đơn** (có
   bản ghi duyệt: `approved_by`, `direct_approval_decisions`, ý kiến duyệt trong Trao đổi, hoặc tham gia quy trình duyệt của đơn).
4. **Công tắc theo loại đơn** "Cho phép sửa sau khi duyệt" (Cấu hình, Quy trình duyệt; mặc định bật; bảng
   `request_post_approval_settings`). Tắt thì nhóm 3 bị chặn, chỉ nhóm 2 sửa được.

Cấp thấp sửa đơn mà cấp cao đã duyệt: đơn vẫn đã duyệt, **người duyệt khác của đơn được báo** (người được giao duyệt theo cấu hình
và những người đã duyệt), không phải duyệt lại.

## Loại đơn và trường sửa được

| Loại đơn (`kind`) | Trường trong `changes` |
|---|---|
| `leave` nghỉ phép | `leaveTypeId`, `fromAt`, `toAt`, `fromDate`, `toDate`, `duration`, `description`, `attachmentFileId` |
| `ot` làm thêm giờ | `fromAt`, `toAt`, `reasonId`, `description` |
| `business_trip` công tác | `fromAt`, `toAt`, `fromDate`, `toDate`, `destination`, `reasonId`, `description` |
| `correction` giải trình công | `punches`, `reasonId`, `description` (không đổi ngày công) |
| `shift_change` đổi ca | `requestedShiftId`, `fromDate`, `toDate`, `reasonId`, `description` (đổi ca SWAP với đồng nghiệp chưa hỗ trợ) |
| `advance` tạm ứng | `approvedAmount` (0 < số tiền <= số tiền đề nghị, chưa giải ngân), `description` |

Chưa hỗ trợ: `profile_correction` (đã ghi thẳng vào hồ sơ, sửa hồ sơ hoặc tạo đơn mới) và `custom` (biểu mẫu riêng từng loại). Gửi
một mốc `fromAt` hoặc `toAt` thì mốc còn lại lấy từ đơn. Mọi giá trị mới được kiểm tra bằng đúng quy tắc khi tạo đơn (ca, trùng
đơn khác, ngày lễ, hồ sơ chưa vào làm, quỹ phép, giới hạn OT, đơn không qua hai tháng); không áp hạn mức đơn duyệt trong tháng cho
chính đơn này (chỉ kiểm khi đổi sang tháng khác) và không áp quy tắc hạn gửi đơn. Công tác gắn dự án hoặc đặt xe thì chỉ sửa được
nơi công tác / lý do / mô tả, đổi thời gian cần tạo đơn mới (thời gian đã gửi sang lịch dự án / điều xe).

## Hậu quả được tính lại (một giao dịch, lỗi thì không đổi gì)

- **Nghỉ phép**: hoàn tác phần quỹ / phép chuyển theo số ngày cũ, ghi nội dung mới, trừ lại theo số ngày mới (đúng phần chênh; thiếu
  quỹ thì chặn kèm thông báo). Nghỉ bù theo lô và đơn cũ giữ chỗ quỹ kiểu cũ chưa hỗ trợ.
- **Làm thêm giờ**: giờ được duyệt theo giờ mới, giờ thực tế và giờ tính lương đặt lại để tính công tính lại, ca phân loại / ngày nghỉ
  sau ca đêm sinh lại; tổng giờ OT của tháng cũ và mới báo trong hậu quả. Quỹ nghỉ bù cộng khi chuyển đổi tháng nên theo giờ mới; tháng
  đã cộng quỹ nghỉ bù thì chặn cho đến khi đảo quỹ.
- **Công tác**: số ngày công tác, công tác phí (tính khi tính công) theo ngày mới; giờ thực tế theo ngày đã khai bị huỷ khi đổi thời
  gian (kèm ca làm thêm sinh từ đó).
- **Giải trình công**: mốc chấm công của đơn cũ bị thay, mốc gốc được khôi phục rồi áp mốc mới, công của ngày tính lại. Dữ liệu công của
  ngày đã đổi bởi nguồn khác sau giải trình thì chặn.
- **Đổi ca**: lịch phân ca các ngày cũ trả về ca cũ, áp ca mới cho khoảng ngày mới (kiểm xung đột với nghỉ / công tác đã duyệt).
- Mọi loại ảnh hưởng công: bảng công của tháng cũ và tháng mới được đánh dấu tính lại.
- Đơn chạy qua quy trình (Procedure): không có bước duyệt mới; hồ sơ quy trình giữ nguyên bản đã duyệt, nội dung điều chỉnh nằm ở
  lịch sử điều chỉnh.

## Khoá kỳ

Kỳ công khoá, tháng đã chốt đơn từ, kỳ lương khoá / đã trả hoặc đã chốt bảng lương của **tháng cũ hoặc tháng mới** thì chặn với mã
`HRM_PERIOD_LOCKED`: "Kỳ công/lương tháng MM/YYYY đã chốt, cần mở lại kỳ trước khi sửa." Không tự mở kỳ.

## Lịch sử điều chỉnh (bền, chỉ thêm)

Bảng `hrm_schema.request_post_approval_edits` (migration `0097`), một dòng mỗi lần sửa mỗi đơn: loại đơn + mã đơn (+ `group_id`, `batch_id`
cho sửa nhóm), số thứ tự lần sửa, người sửa (mã, tên, căn cứ thẩm quyền), thời điểm, lý do, từng trường cũ → mới (`changes`), hậu quả
đã tính lại (`consequences`, ví dụ quỹ phép +/- bao nhiêu), ảnh chụp giá trị trước / sau. Trigger chặn UPDATE, DELETE, TRUNCATE. Ngoài
ra: nhật ký `REQUEST_EDITED_AFTER_APPROVAL`, một dòng "Đã chỉnh sửa" trong Trao đổi của đơn, và thông báo. Ai xem được đơn (chủ đơn,
người duyệt, nhân sự) xem được lịch sử; web hiện mục "Đã chỉnh sửa sau duyệt" trong chi tiết đơn.

## API (`/api/hrm/v1`, cần `x-csrf-token` với phiên trình duyệt; `:kind` nhận `leave|ot|business_trip|correction|shift_change|advance`
hoặc khoá màn duyệt như `OT`, `ATTENDANCE`)

| Đường dẫn | Việc |
|---|---|
| `GET requests/:kind/:id/edit-approved/capability` | Người gọi có sửa được không (`canEdit`, `reasonCode`, `reason`), `editableFields`, `groupMemberIds`, `editCount`, `updatedAt` |
| `POST requests/:kind/:id/edit-approved/preview` | Chạy thử, không ghi: trả `items[{requestId, changes, consequences}]` |
| `POST requests/:kind/:id/edit-approved` | Sửa thật, body `{ reason, expectedUpdatedAt, changes, members?, idempotencyKey? }` |
| `GET requests/:kind/:id/edit-approved/history` | Lịch sử điều chỉnh (mới nhất trước; đơn thuộc nhóm trả cả nhóm) |
| `GET / PUT post-approval-edit-settings` | Công tắc theo loại đơn (`hrm.automation.manage`); PUT `{ requestKind, approversMayEdit }` |

`expectedUpdatedAt` là `updatedAt` của đơn lúc tải (khoá lạc quan, lệch thì 409 `HRM_STALE_VERSION`); mỗi lần sửa đổi `updatedAt`, lấy
giá trị mới ở `versions`. Nhóm nhiều khoản (nghỉ / OT có `group_id`): `:id` là khoản chính, `members[{id, expectedUpdatedAt, changes}]`
là các khoản khác cùng nhóm sửa chung một lần, cùng lý do (tối đa 10). Lỗi: `{ statusCode, code, message }` với mã
`HRM_EDIT_SELF_EDIT`, `HRM_EDIT_NOT_AUTHORIZED`, `HRM_EDIT_APPROVERS_DISABLED`, `HRM_EDIT_PROXY_CREATOR`, `HRM_PERIOD_LOCKED`,
`HRM_REQUEST_NOT_APPROVED`, `HRM_STALE_VERSION`, `HRM_COMP_OFF_ACCRUED`, `HRM_POST_APPROVAL_UNSUPPORTED`...

## Giới hạn đã biết

- Giao diện web sửa khoản đang hiển thị; sửa cả nhóm cùng lần hiện có ở API (`members`).
- Hồ sơ quy trình (Procedure) không được cập nhật nội dung; chỉ ghi ở lịch sử điều chỉnh.
- Dòng lịch cũ được bật lại khi trả đơn đổi ca chọn theo dòng bị vô hiệu mới nhất của từng ngày.
