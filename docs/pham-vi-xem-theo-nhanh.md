# Phạm vi xem theo nhánh sơ đồ tổ chức

Cho một người hoặc một vai trò **xem** dữ liệu của mọi nhân sự trong một nhánh đơn vị (luôn gồm đơn vị con), giống ô
"Xem theo chi nhánh / phòng ban" của 1Office nhưng chọn đích danh nhánh. Chỉ mở quyền đọc: không duyệt, không sửa, không
có lương.

## Cấp ở đâu

Vai trò & phân quyền → nút **Phạm vi xem**. Cần `core.data_scope.manage` (quản trị tenant luôn có). Mỗi phạm vi gồm:

- **Cấp cho**: người (chọn được nhiều người một lần, mỗi người một dòng) hoặc vai trò.
- **Nhánh**: đơn vị chọn sẵn, hoặc "đơn vị của chính người đó" (theo chức danh đang giữ, tự đổi khi chuyển đơn vị).
- **Dữ liệu được xem**: danh sách khu vực chia nhóm theo phân hệ, lấy từ máy chủ (`GET v1/data-scope-grants/options` →
  `areaGroups`), chỉ phân hệ tenant đang bật. Mỗi nhóm có ô "chọn cả phân hệ" (nửa chọn khi chọn một phần), thu gọn được;
  ô tìm lọc theo tên, mô tả (gõ không dấu). Khu vực bắt buộc đi kèm được tự chọn (Hợp đồng lao động cần Hồ sơ cơ bản).

Lưu ghi nhật ký `data_scope.save` / `data_scope.delete` (bảng `core_schema.authorization_audit`) và làm mới cache quyền.

## Áp vào đâu

| Phân hệ | Khu vực (khoá) | Màn hình / API |
|---|---|---|
| Nhân sự | Hồ sơ cơ bản (`hrm.employee`) | Danh sách nhân viên và hồ sơ (che giấy tờ, lương; không có người phụ thuộc). |
| Nhân sự | Hợp đồng lao động (`hrm.contract`) | Tab Hợp đồng trong hồ sơ nhân viên của nhánh và `GET employees/:id/contracts`; luôn che mức lương. Cần kèm Hồ sơ cơ bản. |
| Nhân sự | Quyết định nhân sự (`hrm.decision`) | Tab Quyết định nhân sự (danh sách, chi tiết); quyết định chỉ thấy nhờ nhánh luôn che lương, thưởng, phạt. Không nút lập/duyệt. |
| Nhân sự | Đơn từ và lịch công tác (`hrm.request`) | Danh sách nghỉ phép, tăng ca, công tác, vắng mặt, giải trình công, đơn khác; màn Đơn từ (tab xem, không vào "chờ tôi duyệt"); Lịch biểu (lịch của người trong nhánh). Không gồm tạm ứng, sửa hồ sơ, đổi ca. |
| Nhân sự | Chấm công (`hrm.attendance`) | Dữ liệu chấm công, lượt chấm, Bảng công tháng, Theo dõi chấm công trong ngày. Màn "Dữ liệu chấm công" toàn công ty vẫn cần `hrm.attendance.read`. |
| Quy trình | Hồ sơ quy trình (`procedure.instance`) | Màn Hồ sơ xử lý (tab Tất cả, Đang theo dõi, đã đóng…), chi tiết, tài liệu, xuất: hồ sơ do người trong nhánh khởi tạo, hoặc đang chạy mà bước đang mở (vai R/A) giao cho người, đơn vị hay chức danh trong nhánh, kể cả đầu việc và uỷ quyền. Chỉ xem: không thao tác, không trao đổi, không bổ sung tài liệu; số tiền theo `procedure.instance.read_sensitive`. Lịch sử 1Office không xét nhánh. |
| Dự án & Công việc | Dự án (`workspace.project`) | Dự án do đơn vị trong nhánh phụ trách; dự án chưa gắn đơn vị thì xét chủ nhiệm. Vào với vai `viewer`, thấy mọi công việc, không sửa. |
| Dự án & Công việc | Công việc ngoài dự án (`workspace.task`) | Ngăn "Trong nhánh" ở màn Công việc ngoài dự án: việc do người trong nhánh giao, phụ trách hoặc thực hiện; mở chi tiết với vai `viewer`. Tài liệu gắn việc chưa mở theo nhánh. |
| Kinh doanh | Khách hàng & liên hệ (`crm.customer`) | Màn Khách hàng (danh sách, hồ sơ, người liên hệ, hoạt động, dòng thời gian): khách do người trong nhánh phụ trách. Chỉ xem, nhãn "Chỉ xem"; tab Tài liệu ẩn. |
| Kinh doanh | Cơ hội & báo giá (`crm.opportunity`) | Dự án bán hàng (danh sách, kanban không kéo được, chi tiết, kế hoạch giai đoạn, khuyến mãi, hoạt động) và Báo giá (danh sách, chi tiết, so sánh phiên bản, người theo dõi, liên quan). Hồ sơ thầu, tài liệu ẩn. |
| Kinh doanh | Hợp đồng & đơn hàng bán (`crm.order`) | Hợp đồng, đơn bán (danh sách, chi tiết). Không xác nhận, giao hàng, huỷ; tài liệu ẩn. |

Báo cáo tuỳ biến dùng đúng các phạm vi này (xem `docs/bao-cao-tuy-bien.md`).

## Kỹ thuật

- **Danh mục khu vực do phân hệ tự khai báo** trong contracts của mình: `HRM_DATA_SCOPE` (`contracts-hrm`),
  `PROCEDURE_DATA_SCOPE` (`contracts-procedure-engine`), `WORKSPACE_DATA_SCOPE` (`contracts-workspace`), `CRM_DATA_SCOPE`
  (`contracts-crm`). `module` là khoá
  ứng dụng trong gói (để lọc theo ứng dụng đang bật). `platform-identity/data-scope-registry.ts` gom lại, kiểm hợp lệ khi
  lưu và tự thêm khu vực `requires`. Thêm khu vực: lọc theo nhánh ở máy chủ phân hệ TRƯỚC, rồi khai báo; khai báo mà không
  lọc là sai. Không đổi `key` đã có (dữ liệu phạm vi lưu theo khoá). Thêm phân hệ mới: thêm khai báo của nó vào
  `DATA_SCOPE_MODULES`. Màn Phân quyền tự hiện, không phải sửa.
- Bảng `core_schema.data_scope_grants` (migration core 0051). Trải nhánh và tìm nhân sự ở `packages/platform/data-scope`
  (gồm cả nhân sự chưa có tài khoản, bỏ phân công hết hạn và đơn vị đã xoá).
- HRM đọc thẳng (cùng DB core): `HrmContextService.scoped(..., area)` trả `employeeIds`; route dùng `employeeScopeParam`.
- Workspace, Quy trình và CRM hỏi Platform qua `GET /api/platform/internal/v1/data-scopes/:tenantId/users/:userId?area=...`
  (`workspace.project`, `workspace.task`, `procedure.instance`, `crm.*`; biến `TENANT_CORE_DATA_SCOPE_URL`, không đặt thì suy từ
  `TENANT_CORE_ORGANIZATION_CONTEXT_URL`), giữ 15 giây, lỗi thì coi như không có phạm vi.
- Quy trình: guard gắn `branchScope` vào actor; `canViewProcedureInstance` chỉ dùng ở lối đọc, lối ghi vẫn
  `isProcedureParticipant` nên người xem theo nhánh không làm được gì.
- Giao diện HRM đọc `dataScopes` từ `GET /api/hrm/v1/capabilities` (mọi khu vực trong `HRM_DATA_SCOPE`) để mở menu/tab xem
  (`anyView`, bảng `BRANCH_VIEW_ACTIONS`), nút thao tác vẫn theo quyền thật.
- CRM: phạm vi ghi vẫn là chuỗi "Báo cáo cho" (`CrmDataScopeService.resolve`), mọi lệnh ghi dùng nó. Lối đọc mở theo nhánh
  gọi tường minh `access(actor, area).read` (= ghi ∪ người phụ trách trong nhánh): `view` của khách/cơ hội/báo giá/hợp đồng/đơn
  (`GET .../:id`), kế hoạch giai đoạn, khuyến mãi của dự án, người theo dõi/liên quan, so sánh phiên bản, dòng thời gian,
  hoạt động lọc theo khách/cơ hội. `get` cũ giữ phạm vi ghi (phân hệ khác, đối tượng liên kết, đọc lại sau ghi dùng nó).
  Danh sách chỉ mở theo nhánh khi màn duyệt gửi `includeBranch=true`; ô chọn đối tượng không gửi nên không chọn được bản
  ghi chỉ xem. Bản ghi chỉ thấy nhờ nhánh mang `readOnly: true`; lối ghi trả 403 (`assertNotBranchOnly`) thay vì 404.
  Giao diện bọc màn chi tiết bằng `CrmReadOnlyScope` (tắt mọi quyền ghi trong context).
