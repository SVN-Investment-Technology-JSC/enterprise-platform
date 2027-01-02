# Phân quyền thao tác trong module

## Nguyên tắc

Một người dùng chỉ được thao tác khi tenant có module đang kích hoạt và có quyền thao tác tương ứng. Quyền vào module suy ra từ action: có bất kỳ action nào của module là vào được module đó, không cấp module riêng cho role. Quyền của nhiều role cộng dồn; bỏ quyền ở một role không thu hồi quyền vẫn được cấp bởi role khác. Admin cũng có thể bổ sung action riêng cho một người dùng ngoài vai trò (quyền bổ sung, cộng dồn với quyền từ role và không mất khi đổi role); xem [Phân quyền động](./tenant-dynamic-rbac.md).

Core quản lý danh mục action, permission và role. Module kiểm tra action ở API và áp dụng luật nghiệp vụ riêng. Với Procedure, việc sửa ma trận RACI khác với việc thực hiện một bước trong hồ sơ.

## Danh mục hỗ trợ

| Module | Action | Phạm vi |
|---|---|---|
| Inventory | `inventory.read` | Đọc dữ liệu kho, vật tư, tài sản |
| Inventory | `inventory.transaction.write` | Nhập/xuất/chuyển kho, tạo/giải phóng giữ chỗ; cần thêm `inventory.read` |
| Inventory | `inventory.manage` | Quản lý danh mục, tài sản, cấu hình, tài liệu, sê-ri, lắp/tháo vật tư; bao gồm quyền đọc và giao dịch |
| Maintenance | `maintenance.read` | Đọc lịch, ma trận, hồ sơ bảo trì |
| Maintenance | `maintenance.occurrence.manage` | Tạo sự cố, hoàn tất đợt, quản lý tệp hồ sơ; cần thêm `maintenance.read` |
| Maintenance | `maintenance.manage` | Quản lý lịch, ma trận, chạy lịch, cấu hình; bao gồm quyền đọc và xử lý đợt |
| Procedure | `procedure.access` | Chỉ vào module: xem quy trình đã công bố và xử lý hồ sơ theo vai RACI |
| Procedure | `procedure.definition.manage` | Tạo/sửa định nghĩa, phân vai RACI, nhóm, cấu hình và đưa về nháp |
| Procedure | `procedure.definition.publish` | Công bố/lưu trữ; xem được bản nháp nhưng không mặc nhiên sửa RACI |
| Procedure | `procedure.instance.create` | Khởi tạo hồ sơ; còn phải được phân vai S ở bước đầu, trừ người có quyền override |
| Procedure | `procedure.instance.override` | Can thiệp vượt phân vai RACI và xóa hồ sơ; không tự cấp quyền sửa/công bố/khởi tạo |

Xóa định nghĩa quy trình cần cả `procedure.definition.manage` và `procedure.instance.override`, đồng thời tuân thủ ràng buộc nghiệp vụ hiện có. Quyền override nhạy cảm, không cấp cho nhân viên thông thường. Không có action mới cho từng vai R/A/C/S/I/E: module tự xác định hành động từ phân công và trạng thái hồ sơ.

Tenant admin có toàn bộ action được hỗ trợ, nhưng vẫn chịu điều kiện tenant/module đang kích hoạt. Quyền vào module không cấp thêm action. Riêng Procedure, người có `procedure.access` (hoặc bất kỳ action Procedure nào) có thể xem định nghĩa đã công bố và xử lý hồ sơ trong phạm vi RACI của mình mà không cần quyền thiết kế.

## Quyền duyệt công nợ, đảo phiếu và xóa

| Thao tác | Action cần cấp | Phạm vi và điều kiện còn áp dụng |
|---|---|---|
| Quyết định trực tiếp yêu cầu vượt hạn mức đơn bán | `crm.order.credit.approve` | Đơn trong phạm vi dữ liệu. Yêu cầu đi Quy trình vẫn được quyết định ở Quy trình. |
| Duyệt hoặc hủy điều chỉnh công nợ | `crm.receivable.adjustment.approve` | Điều chỉnh trong phạm vi dữ liệu. Người lập không tự duyệt và vẫn có thể hủy bản chờ duyệt của mình. |
| Đảo phiếu thu, chi hoặc chuyển tiền | `finance.receipt.reverse`, `finance.payment.reverse`, `finance.transfer.reverse` tương ứng | Quyền đảo cho phép xem phiếu đã ghi sổ của loại được cấp. Phiếu nguồn Quy trình vẫn phải đi qua luồng hủy hiệu lực hồ sơ. |
| Chuyển tài liệu công ty vào Thùng rác | `shared.document.delete` | Giữ điều kiện quyền trên thư mục. |
| Xóa vĩnh viễn trong Thùng rác | `shared.trash.purge` | Với người dùng thường, cấp cùng `shared.document.delete` và `shared.manage` để giữ phạm vi quản trị kho hiện có. |
| Xóa trên Kho NAS | `shared.nas.delete` | Cần cả quyền ghi tài liệu ở ERP và quyền ghi trên thư mục chia sẻ NAS. |
| Xóa công văn đã hủy | `correspondence.letter.delete` | Công văn phải ở trạng thái đã hủy và người dùng phải xem được công văn đó. |

Cấp từng action cho Permission và vai trò cần thao tác. Vai trò đang giữ quyền đọc toàn bộ CRM, ghi sổ Tài chính, quản trị kho hoặc nghiệp vụ Văn thư cần được rà soát lại nếu công việc của họ bao gồm các thao tác mới tách. Quản trị tenant tiếp tục có quyền nghiệp vụ theo cơ chế hiện hành.

## Quyền ưu tiên bổ sung

| Action | Khi cấp |
|---|---|
| `crm.customer.credit.write` | Cho phép người có quyền sửa khách hàng đổi hạn mức tín dụng và thời hạn thanh toán trong phạm vi khách được phép sửa. |
| `finance.books.lock` | Cho phép khóa hoặc mở kỳ sổ. Người chỉ giữ quyền này thấy mục khóa sổ, còn cấu hình tự duyệt và hạch toán dự án cần `finance.settings.manage`. |
| `social.group.admin` | Cho phép xem và quản trị mọi nhóm, kể cả nhóm riêng tư. Quản lý chuyên mục dùng `social.manage`. Quyền quản trị của thành viên trên nhóm được giao vẫn áp dụng. |
| `correspondence.letter.mention-confidential` | Cho phép nhắc tên để chia sẻ công văn mật mà người dùng đã được xem. Quyền này không mở thêm công văn cho chính người được cấp. |

Cấp các quyền này đích danh cho người phụ trách nghiệp vụ. Xem [thứ tự triển khai các đề xuất còn lại](./tenant-permission-audit-10-modules.md#ưu-tiên-cho-136-đề-xuất-sau-đợt-đầu).

## Quyền xóa, đóng tay và thu hồi

| Action | Điều kiện áp dụng |
|---|---|
| `maintenance.schedule.delete` | Xóa lịch chưa sinh phiếu và gỡ kế hoạch khỏi ma trận; cần quyền quản trị Bảo trì. |
| `maintenance.occurrence.override` | Đóng tay phiếu; cần quyền xử lý phiếu và lý do đóng tay. |
| `maintenance.attachment.delete` | Xóa tệp đính kèm; cần quyền xử lý phiếu. |
| `inventory.material.write` | Tạo, nhập Excel và sửa mã hàng hóa, dịch vụ. Không gồm ngừng dùng, dùng lại, xóa mã, duyệt chứng từ hay cấu hình; đổi giá nhập cần thêm `inventory.cost.write`. Quyền quản trị Kho đã gồm quyền này. |
| `inventory.asset.write` | Khai và sửa hồ sơ thiết bị, thông số, đầu việc bảo trì, phụ tùng tiêu chuẩn, đính kèm tài liệu. Không gồm thanh lý, dùng lại, xóa tài liệu, lắp hay tháo thiết bị (có xuất, nhập kho). Quyền quản trị Kho đã gồm quyền này. |
| `inventory.material.delete` | Xóa vĩnh viễn mã vật tư chưa có liên kết; cần quyền quản trị Kho. |
| `crm.quote.delete` | Xóa báo giá một phiên bản ở trạng thái Nháp hoặc Chờ duyệt. Giữ điều kiện người phụ trách có quyền lập báo giá hoặc quản trị CRM. |
| `crm.order.cancel.returned` | Hủy đơn còn hàng đã xuất và yêu cầu nhập trả, kể cả yêu cầu nhập trả lại sau hủy; cần quyền ghi đơn và phạm vi dữ liệu phù hợp. |
| `crm.order.close` | Đóng đơn bán bằng tay; cần quyền ghi đơn, đúng trạng thái, đúng phạm vi và có lý do. |
| `correspondence.letter.revoke` | Đề nghị thu hồi công văn đã ban hành hoặc hoàn tất; giữ quyền nghiệp vụ theo chiều công văn và thẩm quyền duyệt. |

## Quyền hủy dự án và xóa phiếu, công việc

| Action | Điều kiện áp dụng |
|---|---|
| `finance.receipt.delete`, `finance.payment.delete`, `finance.transfer.delete` | Cấp theo loại phiếu. Áp dụng cho Xóa hoặc Hủy trước khi ghi sổ, gồm phiếu có nguồn nếu đủ điều kiện nghiệp vụ. Người lập hoặc người duyệt vẫn phải đủ quyền theo luồng hiện hành. Phiếu đã ghi sổ dùng quyền đảo. |
| `workspace.project.delete` | Chuyển dự án sang trạng thái Đã hủy. Cần quyền ghi và thẩm quyền hủy dự án như trước. |
| `workspace.report.all` | Xem và xuất báo cáo riêng của tenant (ví dụ Báo cáo Savina) cho toàn bộ dự án, không bị thu hẹp theo vai trò trong dự án. Chỉ đọc; không đổi báo cáo chuẩn. Cấp đích danh, `workspace.manage` không kéo theo. |
| `workspace.work_item.delete` | **Không còn tác dụng** (giữ trong danh mục để không vỡ phân quyền đã lưu). Xoá hẳn công việc chỉ xét VAI: trong dự án là `work_item.delete` của vai (mặc định Chủ nhiệm; tenant bật thêm cho vai khác như Quản lý), công việc lẻ ngoài dự án là người giao việc. |

## Quyền xử lý phiếu có nguồn và hủy hiệu lực

| Action | Điều kiện áp dụng |
|---|---|
| `finance.voucher.source.process` | Sửa, ghi sổ hoặc trả phiếu có nguồn. Cần quyền duyệt loại phiếu và phải được giao bước nếu nguồn là Quy trình. Thử lại đảo phiếu còn cần quyền đảo đúng loại. |
| `finance.voucher.source.take_over` | Cần cả quyền xử lý phiếu có nguồn, quyền duyệt loại phiếu và thẩm quyền ở bước hiện tại. |
| `workspace.work_item.reverse` | Cần quyền ghi và quyền nghiệp vụ theo dự án, người giao việc hoặc người có thẩm quyền yêu cầu hủy hiệu lực đơn. Module nguồn vẫn quyết định có thể hủy hiệu lực đơn hay không. |
| `inventory.document.reverse` | Đảo chứng từ kho đã ghi sổ. Cần cả `inventory.document.approve` và tuân thủ quy định về tự đảo chứng từ do mình lập. |
| `procedure.definition.delete` | Cần quyền thiết kế quy trình. Bản lưu trữ được xoá mềm để giữ hồ sơ cũ. Chỉ xoá hẳn bản chưa có hồ sơ tham chiếu. |

## Quyền chia sẻ thư mục Hồ sơ & Tài liệu

`shared.folder.share` cho phép xem, cập nhật quyền chia sẻ và mở danh bạ chia sẻ. Người được cấp cần có quyền Quản lý ở thư mục hoặc quyền quản trị kho. Quản trị tenant có sẵn quyền này.

## Quyền xuất sổ Văn thư

`correspondence.ledger.export` cho phép xuất Excel từ danh sách công văn và sổ theo dõi. Dữ liệu xuất vẫn theo phạm vi xem công văn và các bộ lọc đang dùng.

## Quyền quản lý kỳ lương và hủy lần tính

- `hrm.payroll.period.manage` cho phép tạo kỳ lương, sửa hoặc xóa kỳ trống. API riêng chỉ trả mã và khoảng ngày của kỳ công đã khóa chưa có kỳ lương.
- `hrm.payroll.run.cancel` cho phép hủy lần tính lương theo trạng thái hiện hành, có lý do và lưu lịch sử.
- Cấp riêng hai quyền cho vai trò chịu trách nhiệm tương ứng. Quyền tính lương vẫn dùng để tạo lần tính và tính lương.

## Quyền lương mở rộng (chính sách, nhập phát sinh, duyệt, điều chỉnh sau chốt)

| Quyền | Cho phép |
|---|---|
| `hrm.self.salary` | Nhân viên xem mức lương và lịch sử lương của mình (có trong bộ quyền nhân viên) |
| `hrm.salary.read.unit` | Xem mức lương nhân viên thuộc cấp theo sơ đồ tổ chức |
| `hrm.career.read`, `hrm.career.read.unit` | Xem quá trình công tác toàn công ty / thuộc cấp |
| `hrm.payroll.policy.read`, `hrm.payroll.policy.manage` | Xem / tạo, sửa chính sách lương, khoản lương, nhóm nhân viên, phạm vi áp dụng |
| `hrm.payroll.input` | Nhập %KPI, thưởng, số tiền thực tế theo tháng (bảng nhập của kỳ và hồ sơ lương nhân viên) |
| `hrm.payroll.submit`, `hrm.payroll.approve` | Gửi duyệt / duyệt hoặc từ chối bảng lương trước khi chốt |
| `hrm.payroll.reopen` | Mở lần điều chỉnh cho bảng lương đã chốt (bắt buộc lý do, có nhật ký) |
| `hrm.payroll.read.unit` | Xem bảng lương đã chốt của nhân viên thuộc cấp, không thấy số tài khoản |

- `hrm.salary.read` mở tab Tiền lương → Thiết lập, chỉ mục Ngạch bậc lương ở chế độ xem.
- Bắt buộc duyệt trước khi chốt và người duyệt khác người tính bật tắt ở Tiền lương → Thiết lập → Duyệt và tách nhiệm vụ.
- Quy trình và gợi ý vai trò: [hướng dẫn Tiền lương](hrm-tien-luong-huong-dan.md).

## Quyền tải xuống tài liệu

`shared.document.download` cho phép dùng tính năng tải xuống từ kho tài liệu công ty và NAS khi người dùng được xem tệp. Xem trước vẫn dùng quyền xem hiện hành. Trình duyệt nhận nội dung tệp được xem trước, nên quyền này chỉ kiểm soát tính năng tải xuống của hệ thống.

## Quyền xuất hồ sơ Quy trình

`procedure.instance.export` mở nút xuất CSV theo bộ lọc đang dùng. Máy chủ kiểm tra phạm vi xem trước khi trả mã, tiêu đề, quy trình, trạng thái và ngày bắt đầu của hồ sơ.

## Quyền xem phép năm và quỹ nghỉ bù của chính mình

`hrm.self.leave` (nhóm "Nhân sự & Công · Phép và đơn", nhãn "Xem phép năm và quỹ nghỉ bù của chính mình") cho từng nhân viên tự xem phép của riêng mình ở **Công của tôi > Phép của tôi**: phép năm theo năm (tồn đầu năm, phát sinh, đã dùng, đang chờ duyệt, còn lại, phép bảo lưu và hạn dùng), số dư quỹ nghỉ bù, các lô theo hạn dùng và sổ giao dịch của mình. Quyền thuộc họ `hrm.self.*` nên tự kéo theo `hrm.self.read`.

| Action | Phạm vi dữ liệu | Dành cho |
|---|---|---|
| `hrm.self.leave` | Chỉ phép năm và quỹ nghỉ bù của chính người đăng nhập (route `GET /v1/me/leave-balances`, `GET /v1/me/comp-off`) | Mọi nhân viên |
| `hrm.leave.read` | Quỹ phép và sổ phép của toàn tenant | Quản lý, nhân sự |
| `hrm.comp_off.view` | Quỹ nghỉ bù và sổ giao dịch của toàn tenant | Quản lý, nhân sự |

- Hai nhóm quyền **độc lập**: quyền toàn tenant không tự cấp quyền của chính mình và ngược lại. Quản lý muốn xem phép của mình ở màn Công của tôi thì cũng cần tích `hrm.self.leave` (quản trị `hrm.manage` có sẵn mọi quyền HRM).
- Máy chủ lấy nhân viên từ phiên đăng nhập, route `me/*` không nhận mã nhân viên từ client nên không thể xem phép người khác. Thiếu quyền trả 403; tài khoản chưa liên kết hồ sơ nhân sự trả 404.
- Quỹ nghỉ bù đang tắt trong cấu hình Làm thêm và nghỉ bù thì `me/comp-off` trả `enabled=false` và không có số liệu.
- Mặc định: mọi vai trò mẫu HRM (Nhân viên, Trưởng bộ phận, Nhân sự...) và gói chọn nhanh "Cá nhân" có quyền này; tenant mới được cấp ngay.
- **Vai trò đã có sẵn trong tenant không tự nhận quyền mới.** Quản trị vào Cài đặt > Phân quyền, tích "Xem phép năm và quỹ nghỉ bù của chính mình" cho vai trò Nhân viên (và các vai trò tuỳ chỉnh cần dùng), hoặc dùng "Đồng bộ vai trò mẫu" (chỉ đụng vai trò mẫu và gỡ cả quyền không còn trong mẫu, nên kiểm trước nếu đã chỉnh tay). Người đang đăng nhập nhận quyền ở lần làm mới quyền kế tiếp.

## Hướng dẫn thao tác

### 1. Nạp phiên bản mới

1. Nếu đang chạy môi trường dev: dừng lệnh `pnpm dev` hiện tại bằng Ctrl+C.
2. Tại thư mục gốc, chạy `pnpm nx run contracts-identity:build`, sau đó `pnpm dev`.
3. Tải lại trang và đăng nhập bằng **tenant admin**, không dùng tài khoản Platform Superadmin.

Đợt bổ sung action module không thay đổi schema hoặc migration đã áp dụng. Nếu tenant đã chạy migration RBAC trước đó thì không cần chạy lại `db:provision` cho thay đổi này. Chưa áp dụng migration RBAC thì xem quy trình migration chuyên biệt trong `tenant-dynamic-rbac.md` trước.

### 2. Nhân viên xử lý Procedure nhưng không sửa RACI

1. Vào **Vai trò & phân quyền** (`/authorization`) → tab **Permission** → **Tạo permission**.
2. Đặt tên `Khởi tạo hồ sơ quy trình`, chọn `procedure.instance.create` → **Lưu**. Nếu nhân viên chỉ xử lý hồ sơ được giao và không khởi tạo, bỏ qua permission này.
3. Sang tab **Vai trò** → **Tạo vai trò**, đặt tên `Nhân viên quy trình`.
4. Chọn permission vừa tạo (và permission chứa `procedure.access` nếu nhân viên chỉ xử lý hồ sơ được giao). Không chọn quyền thiết kế, công bố hoặc override → **Lưu**.
5. Vào **Người dùng** (`/users`) → **Vai trò** tại người cần gán → chọn `Nhân viên quy trình` → **Lưu vai trò**. Kiểm tra và gỡ role khác đang cấp quyền rộng hơn nếu mục tiêu là hạn chế người này; không gỡ admin cuối cùng.
6. Trong Procedure, người có quyền thiết kế phân vai RACI cho người dùng/chức danh/đơn vị tương ứng; người có quyền công bố công bố định nghĩa. Nhân viên cần vai S ở bước đầu nếu được khởi tạo.
7. Mở cửa sổ trình duyệt riêng, đăng nhập nhân viên → vào Procedure. Không có nút thêm/sửa/công bố RACI; vẫn xem quy trình đã công bố và thực hiện hành động đúng vai ở hồ sơ.
8. Thử tạo hồ sơ: chỉ thành công nếu có `procedure.instance.create` và đúng vai S. Việc tự gọi API sửa định nghĩa vẫn bị từ chối 403.

### 3. Các role thường dùng

| Role mẫu | Module (suy ra) | Action nên chọn |
|---|---|---|
| Nhân viên chỉ xem kho | Inventory | `inventory.read` |
| Nhân viên nhập/xuất kho | Inventory | `inventory.read`, `inventory.transaction.write` |
| Quản lý kho | Inventory | `inventory.manage` |
| Kỹ thuật viên bảo trì | Maintenance | `maintenance.read`, `maintenance.occurrence.manage` |
| Quản lý bảo trì | Maintenance | `maintenance.manage` |
| Người thiết kế quy trình | Procedure Engine | `procedure.definition.manage` |
| Người công bố quy trình | Procedure Engine | `procedure.definition.publish` |

Tạo một permission gồm các action trong bảng, gắn vào role, rồi gán role cho người dùng. Một người có thể giữ nhiều role. Không cần tạo user mới để thử phân quyền.

### 4. Kiểm tra thu hồi

1. Đăng nhập nhân viên, thực hiện một thao tác được phép để kiểm tra đường cấp quyền.
2. Ở phiên admin, gỡ permission/action hoặc gỡ role khỏi người dùng.
3. Ở phiên nhân viên, tải lại màn hình và thử lại: nút phù hợp bị ẩn/vô hiệu hóa; API kiểm tra lại quyền ở request tiếp theo.

Cache được dùng qua nhiều request nhưng mỗi lần xác thực đọc revision/user-active. Thay đổi role/permission làm revision tăng và loại kết quả quyền cũ, kể cả qua replica khác. Request đang thực thi trước thời điểm thu hồi không bị hủy giữa chừng. Giao diện đang mở cần tải lại để nhận capability mới.

## Lưu ý triển khai và phạm vi

- User cũ với `legacy-tenant-user` (nay là `tenant-user`) giữ quyền vào Quy trình qua `procedure.access`, không tự nhận quyền ghi. Admin phải gán role phù hợp, đặc biệt bổ sung quyền đọc Inventory/Maintenance.
- Màn giao dịch Inventory có thao tác hỗn hợp: tạo mã vật tư, khai sê-ri lúc nhập và xuất lắp đặt cần `inventory.manage`. Giao diện kiểm tra trước khi ghi phiếu để tránh nhập kho xong mới phát hiện thiếu quyền khai sê-ri.
- Capability Inventory lấy từ `GET /api/inventory/v1/capabilities`; Procedure/Maintenance lấy từ workspace. Cờ UI không thay thế kiểm tra quyền server.
- Các phần Inventory đang dùng dữ liệu cục bộ trước đợt này (lô hàng, kiểm kê, một phần nhật ký sự cố) được giới hạn thao tác trên UI; chưa chuyển thành API/lưu trữ backend. Không xem dữ liệu cục bộ là dữ liệu đã được phân tách và bảo vệ bằng RBAC server. Việc chuyển các chức năng này sang backend là phạm vi riêng.
- Tích hợp service-to-service vẫn dùng cơ chế định danh dịch vụ và kiểm tra tenant/module hiện có; không biến capability của user thành token dịch vụ.
- Không triển khai thêm package/quota, không thay đổi phân công RACI có sẵn, không tự gán role vào dữ liệu thật và không commit mã nguồn.

## Kiểm thử

- Identity: cấp/gỡ action module, độc lập module access, quyền quản lý bao hàm quyền con, cache/revision, PostgreSQL nhiều tenant và replica.
- Procedure: quyền thiết kế/công bố/khởi tạo tách biệt, giữ điều kiện vai S và quyền xóa hồ sơ.
- API guards: từ chối sửa khi chỉ đọc, cho phép thao tác hẹp, không dùng quyền quản trị cũ trong JWT để vượt kết quả quyền mới.
- Giao diện: danh mục permission mở rộng, capability điều khiển nút; test Procedure kiểm tra người chỉ đọc, người công bố và quyền tạo hồ sơ.
- Test dùng fixture/DB kiểm thử tạm; cần UAT bằng tài khoản và dữ liệu nghiệp vụ thực tế trước khi triển khai công ty.

Kết quả: 125 test qua (47 Identity có PostgreSQL integration, 40 Procedure application/domain, 15 API guards/API, 8 UI Inventory/Procedure và 15 Core web). Typecheck các phần thay đổi qua; lint không có lỗi, còn cảnh báo trong code hiện hữu. Không chạy lại bộ Chromium hoặc production build toàn hệ thống trong đợt bổ sung module này.

React Doctor đã kiểm tra Core và ba feature UI. Lỗi hook có điều kiện mới phát hiện tại SerialPanel được sửa. Còn cảnh báo độ phức tạp/hiệu năng; một báo lỗi `no-impure-state-updater` tại Inventory được đối chiếu là nhận diện nhầm: callback truyền vào hàm xử lý sự kiện `perform`, được gọi trực tiếp bằng `await run()`, không phải callback của React state setter. Không tắt hoặc suppress rule.
