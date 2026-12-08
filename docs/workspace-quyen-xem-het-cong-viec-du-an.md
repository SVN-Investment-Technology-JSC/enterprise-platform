# Quyền "Xem tất cả công việc của dự án" (`work_item.view_all_items`)

Quyền TUỲ CHỌN của vai trò dự án (Cấu hình → Vai trò dự án → tick ở vai, nhãn "Xem tất cả công việc của dự án"). Mặc định TẮT ở mọi vai nên dự án và tenant
hiện có không đổi hành vi. Vai Chủ nhiệm bị khoá chỉ với nhóm quyền NỀN; riêng quyền tuỳ chọn này vẫn tick/bỏ tick được ở chủ nhiệm
(`ProjectRoleService.update` giữ đủ quyền nền và chỉ nhận thêm quyền tuỳ chọn). Chỉ XEM và trao đổi; không tự có quyền sửa, xoá, đổi trạng thái.

## Hiện trạng trước khi có quyền này
- Quyền nền `project.view_all` ("Xem toàn bộ dự án"): thấy cả cây công việc của dự án. Chỉ có `project.view_related` thì chỉ thấy việc mình phụ trách,
  cùng làm hoặc tự tạo, kèm nhánh cha và nhánh con (`relatedItems`). Cả bốn vai hệ thống của Savina đều đã có `project.view_all`.
- "Công việc của tôi" LUÔN chỉ là việc giao cho chính mình (kể cả quản trị tenant) — ràng buộc bảo mật của `MyWorkService`.
- Kênh trao đổi (chat công việc, hộp thư `chat-inbox`, `chat-inbox/groups`) theo THÀNH VIÊN dự án, không theo người được giao; gửi tin đòi vai
  `member` trở lên (có `project.update_related` / `project.update_all`).

## Quyền mới làm gì (chỉ trong dự án mà vai của mình có tick)
1. **Công việc của tôi**: hiện thêm các việc đang mở KHÔNG giao cho mình (mọi cấp, bỏ nhóm công việc `phase`) kèm cờ `notAssignedToMe` và nhãn
   "Không giao cho tôi"; sửa nhanh bị khoá. Số liệu đầu trang (đang mở / quá hạn / xong tuần này), nhắc việc, `projectLoad` và tab "xong tuần này"
   vẫn chỉ tính việc của chính mình. Tối đa 3000 dòng (`EXTRA_VIEW_LIMIT`).
2. **Cây công việc, chi tiết, tìm kiếm** của dự án: thấy mọi việc dù vai chỉ có `project.view_related` (`canViewAllWorkItems`); chi tiết không còn 404.
3. **Trao đổi**: đọc lịch sử và GỬI/trả lời/thả cảm xúc/ghim ở mọi kênh của dự án dù vai không có quyền cập nhật (`requireChatWriter`). Kênh vẫn hiện trong
   hộp thư gom theo dự án vì đã dựa trên thành viên dự án; truy vấn `chat-inbox/groups` không đổi nên hiệu năng giữ nguyên.
4. Người ngoài dự án vẫn 403/không thấy; `viewer` thuần xem không gửi được; sửa/xoá/đổi trạng thái vẫn theo quyền thường.

## Kỹ thuật
- `PROJECT_OPTIONAL_PERMISSIONS` / `ALL_PROJECT_PERMISSIONS` ở `contracts-workspace` (tách khỏi `PROJECT_PERMISSIONS` để chủ nhiệm "đủ quyền nền" không tự có quyền này khi chưa tick).
- Lưu trong `workspace_schema.project_role_definitions.permissions` (TEXT[]); KHÔNG cần migration.
- Truy vấn `myWork.projectViewItems` nối `project_members` → `project_role_definitions`.
- Triển khai: `workspace-api` trước, web sau. Mobile đọc cờ `notAssignedToMe`; không có màn cấu hình vai trò trên mobile.
