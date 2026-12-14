# Phạm vi xem theo nhánh sơ đồ tổ chức

Cho một người hoặc một vai trò **xem** dữ liệu của mọi nhân sự trong một nhánh đơn vị (luôn gồm đơn vị con), giống ô
"Xem theo chi nhánh / phòng ban" của 1Office nhưng chọn đích danh nhánh. Chỉ mở quyền đọc: không duyệt, không sửa, không
có lương.

## Cấp ở đâu

Vai trò & phân quyền → nút **Phạm vi xem**. Cần `core.data_scope.manage` (quản trị tenant luôn có). Mỗi phạm vi gồm:

- **Cấp cho**: người (chọn được nhiều người một lần, mỗi người một dòng) hoặc vai trò.
- **Nhánh**: đơn vị chọn sẵn, hoặc "đơn vị của chính người đó" (theo chức danh đang giữ, tự đổi khi chuyển đơn vị).
- **Dữ liệu**: Đơn từ và lịch công tác (`hrm.request`), Chấm công (`hrm.attendance`), Hồ sơ cơ bản (`hrm.employee`),
  Dự án và công việc (`workspace.project`).

Lưu ghi nhật ký `data_scope.save` / `data_scope.delete` (bảng `core_schema.authorization_audit`) và làm mới cache quyền.

## Áp vào đâu

| Loại dữ liệu | Màn hình / API |
|---|---|
| Đơn từ và lịch công tác | Danh sách nghỉ phép, tăng ca, công tác, vắng mặt, giải trình công, đơn khác; màn Đơn từ (tab xem, không vào "chờ tôi duyệt"); Lịch biểu (lịch của người trong nhánh). Không gồm tạm ứng, sửa hồ sơ, đổi ca. |
| Chấm công | Dữ liệu chấm công, lượt chấm, Bảng công tháng, Theo dõi chấm công trong ngày. Màn "Dữ liệu chấm công" toàn công ty vẫn cần `hrm.attendance.read`. |
| Hồ sơ cơ bản | Danh sách nhân viên và hồ sơ (che giấy tờ, lương; không có hợp đồng, người phụ thuộc). |
| Dự án và công việc | Dự án do đơn vị trong nhánh phụ trách; dự án chưa gắn đơn vị thì xét chủ nhiệm. Vào với vai `viewer`, thấy mọi công việc, không sửa. |

Báo cáo tuỳ biến dùng đúng các phạm vi này (xem `docs/bao-cao-tuy-bien.md`).

## Kỹ thuật

- Bảng `core_schema.data_scope_grants` (migration core 0051). Trải nhánh và tìm nhân sự ở `packages/platform/data-scope`
  (gồm cả nhân sự chưa có tài khoản, bỏ phân công hết hạn và đơn vị đã xoá).
- HRM đọc thẳng (cùng DB core): `HrmContextService.scoped(..., area)` trả `employeeIds`; route dùng `employeeScopeParam`.
- Workspace hỏi Platform qua `GET /api/platform/internal/v1/data-scopes/:tenantId/users/:userId?area=workspace.project`
  (biến `TENANT_CORE_DATA_SCOPE_URL`; không đặt thì suy từ `TENANT_CORE_ORGANIZATION_CONTEXT_URL`), lỗi thì coi như không có phạm vi.
- Giao diện HRM đọc `dataScopes` từ `GET /api/hrm/v1/capabilities` để mở menu/tab xem (`anyView`), nút thao tác vẫn theo quyền thật.
