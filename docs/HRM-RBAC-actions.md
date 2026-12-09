# Danh mục quyền HRM trong RBAC động

Cập nhật **09/10/2026**. Nguồn quyền: `packages/contracts/identity/src/lib/tenant-authorization.ts`; navigation HRM dùng định nghĩa chung trong `packages/features/hrm/src/lib/hrm-navigation.ts`.

Tenant cần entitlement HRM hoạt động; tài khoản cần quyền truy cập module và các hành động phù hợp. `hrm.manage` bao gồm toàn bộ quyền HRM; không cấp tự động cho vai trò tùy chỉnh. Nhóm cá nhân giới hạn hồ sơ nhân viên liên kết với tài khoản. Quyền nghiệp vụ quản trị có phạm vi toàn tenant, chưa chia theo phòng ban/pháp nhân.

| Nhóm | Mã hành động | Đầu ra được phép |
|---|---|---|
| HRM · Cá nhân | `hrm.self.read` | Xem hồ sơ, công và đơn của bản thân |
| HRM · Cá nhân | `hrm.self.profile.write` | Cập nhật thông tin cá nhân cho phép |
| HRM · Cá nhân | `hrm.self.attendance` | Chấm công và đăng ký trình duyệt cá nhân |
| HRM · Cá nhân | `hrm.self.request` | Gửi, sửa và rút đơn cá nhân |
| HRM · Cá nhân | `hrm.self.payslip` | Xem phiếu lương của bản thân |
| HRM · Cá nhân | `hrm.self.salary` | Xem mức lương hiện hành và lịch sử lương của bản thân |
| HRM · Nhân sự | `hrm.employee.read` | Xem hồ sơ nhân viên toàn tenant |
| HRM · Nhân sự | `hrm.employee.manage` | Tạo và sửa hồ sơ, chức danh |
| HRM · Nhân sự | `hrm.employee.sensitive` | Xem CCCD, mã số thuế, BHXH, tài khoản ngân hàng của nhân viên (không có quyền này thì các trường đó bị ẩn; chính chủ luôn thấy hồ sơ của mình) |
| HRM · Nhân sự | `hrm.employee.link-account` | Liên kết nhân viên với tài khoản |
| HRM · Nhân sự | `hrm.custody.manage` | Cấp phát tài sản cho nhân viên (Kho tự kiểm trạng thái tài sản) |
| HRM · Báo cáo | `hrm.dashboard.read` | Xem tổng quan nhân sự toàn tenant |
| HRM · Ca và công | `hrm.shift.read` | Xem danh mục ca làm việc |
| HRM · Ca và công | `hrm.shift.manage` | Cấu hình danh mục ca làm việc |
| HRM · Ca và công | `hrm.schedule.read` | Xem lịch phân ca làm việc |
| HRM · Ca và công | `hrm.schedule.manage` | Tạo, gán, sửa và huỷ lịch phân ca; quản lý mẫu lịch tuần |
| HRM · Ca và công | `hrm.schedule.bulk` | Phân ca hàng loạt theo nhóm, phòng ban và toàn công ty |
| HRM · Ca và công | `hrm.schedule.calendar` | Quản lý lịch lễ, Tết và lịch ngoại lệ |
| HRM · Ca và công | `hrm.attendance.read` | Xem công toàn tenant |
| HRM · Ca và công | `hrm.attendance.import` | Nhập sự kiện từ máy chấm công |
| HRM · Ca và công | `hrm.time.configure` | Cấu hình công, IP, GPS, lịch nghỉ |
| HRM · Phép và đơn | `hrm.self.leave` | Xem phép năm và quỹ nghỉ bù của chính mình (họ `hrm.self.*`, tự kéo theo `hrm.self.read`; không bao hàm và không thay quyền toàn tenant bên dưới) |
| HRM · Phép và đơn | `hrm.leave.read` | Xem quỹ phép và sổ phép toàn tenant |
| HRM · Phép và đơn | `hrm.leave.manage` | Cấu hình, tích, chuyển và điều chỉnh quỹ phép |
| HRM · Phép và đơn | `hrm.request.read` | Xem đơn nghiệp vụ toàn tenant |
| HRM · Phép và đơn | `hrm.request.manage` | Tạo đơn thay nhân viên |
| HRM · Phép và đơn | `hrm.request.create.behalf` | Tạo đơn nghỉ phép, tăng ca, công tác, giải trình công hộ nhân viên trong phạm vi được cấu hình |
| HRM · Phép và đơn | `hrm.request.create.behalf.all` | Tạo đơn nghỉ phép, tăng ca, công tác, giải trình công hộ mọi nhân viên (không giới hạn phạm vi) |
| HRM · Phép và đơn | `hrm.request.proxy.configure` | Cấu hình phạm vi tạo đơn hộ |
| HRM · Phép và đơn | `hrm.request.approve` | Duyệt, từ chối và đảo mọi loại đơn từ (nghỉ phép, tăng ca, công tác, giải trình công, đơn tuỳ chỉnh) trong phạm vi của mình: cấp dưới theo sơ đồ tổ chức hoặc đơn được giao |
| HRM · Phép và đơn | `hrm.request.approve.all` | Duyệt mọi loại đơn từ toàn tenant, không giới hạn phạm vi đơn vị |
| HRM · Phép và đơn | `hrm.request.edit_approved` | Chỉnh sửa đơn từ đã duyệt của mọi nhân viên (nhân sự, quản trị): kèm lý do, tính lại quỹ phép, giờ làm thêm, công. Người duyệt không cần quyền này để sửa đơn mình có thẩm quyền duyệt. Xem `docs/hrm-sua-don-sau-duyet.md` |
| HRM · Tạm ứng | `hrm.advance.read` | Xem tạm ứng toàn tenant |
| HRM · Tạm ứng | `hrm.advance.disburse` | Giải ngân và lập lịch thu hồi ứng |
| HRM · Bảng công | `hrm.timesheet.read` | Xem bảng công tổng hợp |
| HRM · Bảng công | `hrm.timesheet.calculate` | Tạo kỳ và tính bảng công |
| HRM · Bảng công | `hrm.timesheet.adjust` | Điều chỉnh bảng công |
| HRM · Bảng công | `hrm.timesheet.lock` | Khóa bảng công |
| HRM · Bảng công | `hrm.timesheet.reopen` | Mở lại bảng công |
| HRM · Bảng công | `hrm.timesheet.export` | Xuất bảng công |
| HRM · Tiền lương | `hrm.salary.read` | Xem ngạch bậc và mức lương nhân viên |
| HRM · Tiền lương | `hrm.salary.manage` | Quản lý mức lương và ngạch bậc |
| HRM · Tiền lương | `hrm.dependent.read` | Xem hồ sơ người phụ thuộc toàn tenant |
| HRM · Tiền lương | `hrm.dependent.manage` | Ghi nhận và kết thúc đăng ký người phụ thuộc |
| HRM · Tiền lương | `hrm.payroll.read` | Xem bảng lương toàn tenant |
| HRM · Tiền lương | `hrm.payroll.configure` | Cấu hình công thức, thuế, bảo hiểm và tham số |
| HRM · Tiền lương | `hrm.payroll.calculate` | Tạo kỳ và tính lương |
| HRM · Tiền lương | `hrm.payroll.adjust` | Điều chỉnh thu nhập và khấu trừ |
| HRM · Tiền lương | `hrm.payroll.finalize` | Chốt lương và thu hồi tạm ứng |
| HRM · Tiền lương | `hrm.payroll.publish` | Phát hành phiếu lương |
| HRM · Tiền lương | `hrm.payroll.pay` | Ghi nhận chi trả |
| HRM · Tiền lương | `hrm.payroll.export` | Xuất dữ liệu thanh toán và đối soát |
| HRM · Tiền lương | `hrm.payroll.read.unit` | Xem bảng lương đã chốt của nhân viên thuộc cấp (không thấy số tài khoản) |
| HRM · Tiền lương | `hrm.payroll.policy.read` | Xem chính sách lương, khoản lương, phạm vi áp dụng |
| HRM · Tiền lương | `hrm.payroll.policy.manage` | Tạo, sửa chính sách lương, khoản lương, nhóm nhân viên, phạm vi áp dụng |
| HRM · Tiền lương | `hrm.payroll.input` | Nhập khoản phát sinh, KPI, số tiền thực tế của kỳ |
| HRM · Tiền lương | `hrm.payroll.submit` | Gửi duyệt bảng lương |
| HRM · Tiền lương | `hrm.payroll.approve` | Duyệt hoặc từ chối bảng lương trước khi chốt |
| HRM · Tiền lương | `hrm.payroll.reopen` | Mở lần điều chỉnh cho bảng lương đã chốt (lý do bắt buộc, có nhật ký) |
| HRM · Tiền lương | `hrm.salary.read.unit` | Xem mức lương của nhân viên thuộc cấp |
| HRM · Nhân sự | `hrm.career.read` | Xem quá trình công tác mọi nhân viên (người có `hrm.employee.read` hoặc `hrm.appointment.read` tự có) |
| HRM · Nhân sự | `hrm.career.read.unit` | Xem quá trình công tác nhân viên thuộc cấp (người có `hrm.appointment.read.unit` tự có) |
| HRM · Vận hành HRM | `hrm.automation.manage` | Cấu hình lịch chạy tích phép |
| HRM · Vận hành HRM | `hrm.integration.manage` | Cấu hình kết nối và theo dõi tích hợp |
| HRM · Vận hành HRM | `hrm.audit.read` | Xem nhật ký nghiệp vụ |
| HRM · Truy cập | `hrm.read` | Vào HRM và xem danh mục dùng chung |
| HRM · Quản trị | `hrm.manage` | Toàn quyền nghiệp vụ HRM trong tenant |

Quyền ghi bổ sung quyền đọc liên quan theo dependency trong nguồn RBAC. **Quyền duyệt (`*.approve`, `*.approve.all`) KHÔNG kéo theo quyền đọc toàn tenant** (`hrm.request.read`, `hrm.attendance.read`, `hrm.leave.read`): người duyệt chỉ thấy đơn trong phạm vi cấp dưới (theo sơ đồ tổ chức) khi mở danh sách chờ duyệt, còn muốn xem dữ liệu toàn công ty phải được cấp quyền đọc riêng. `hrm.employee.manage` kéo theo `hrm.employee.sensitive`; `hrm.employee.read` thì không. Tính lương không mặc nhiên cấp quyền chốt, phát hành hay ghi nhận chi trả. API kiểm tra quyền hiện tại cho mỗi yêu cầu; UI làm mới quyền khi lấy lại tiêu điểm/theo chu kỳ và phản ứng với 403 để không tiếp tục hiển thị thao tác dựa trên quyền cũ. Menu desktop/mobile và route active dùng cùng nguồn định nghĩa navigation để tránh lệch quyền giữa các shell.

Task 14 đã chạy lint 8 app thành công. Browser UAT thu hồi quyền trực tiếp vẫn chưa được đánh dấu đạt vì local `db:provision` đang vướng checksum migration core và fixture đăng nhập hiện không hợp lệ; xem [biên bản ERP-114](ERP-114-implementation-and-UAT.md) để biết blocker cụ thể.

Hướng dẫn cấu hình vai trò, luồng thao tác và nghiệm thu: [HRM ERP-114](HRM-ERP114-chuc-nang-va-huong-dan.md).

Tiền lương (chính sách lương, nhập phát sinh, duyệt, chốt, điều chỉnh sau chốt, phiếu lương) và gợi ý vai trò lương: [hướng dẫn Tiền lương](hrm-tien-luong-huong-dan.md).
