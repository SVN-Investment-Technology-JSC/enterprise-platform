/** Supported application actions; tenant admins compose these into permissions. */
export const HRM_PERMISSION_ACTIONS = [
  {
    key: 'hrm.self.read',
    group: 'Nhân sự & Công · Cá nhân',
    label: 'Xem hồ sơ, công và đơn của bản thân',
  },
  {
    key: 'hrm.self.profile.write',
    group: 'Nhân sự & Công · Cá nhân',
    label: 'Cập nhật thông tin cá nhân cho phép',
  },
  {
    key: 'hrm.self.attendance',
    group: 'Nhân sự & Công · Cá nhân',
    label: 'Chấm công và đăng ký trình duyệt cá nhân',
  },
  {
    key: 'hrm.self.request',
    group: 'Nhân sự & Công · Cá nhân',
    label: 'Gửi, sửa và rút đơn cá nhân',
  },
  {
    key: 'hrm.self.payslip',
    group: 'Nhân sự & Công · Cá nhân',
    label: 'Xem phiếu lương của bản thân',
  },
  {
    key: 'hrm.self.leave',
    group: 'Nhân sự & Công · Phép và đơn',
    label: 'Xem phép năm và quỹ nghỉ bù của chính mình',
  },
  {
    key: 'hrm.self.salary',
    group: 'Nhân sự & Công · Cá nhân',
    label: 'Xem mức lương hiện hành và lịch sử thay đổi lương của bản thân',
  },
  {
    key: 'hrm.employee.read',
    group: 'Nhân sự & Công · Nhân sự',
    label: 'Xem hồ sơ nhân viên toàn tenant',
  },
  {
    key: 'hrm.employee.read.unit',
    group: 'Nhân sự & Công · Nhân sự',
    label: 'Xem hồ sơ nhân viên trong đơn vị được quản lý (chưa có hiệu lực)',
  },
  {
    key: 'hrm.employee.deactivate',
    group: 'Nhân sự & Công · Nhân sự',
    label: 'Cho nghỉ việc / ngừng kích hoạt hồ sơ nhân viên',
  },
  {
    key: 'hrm.employee.export',
    group: 'Nhân sự & Công · Nhân sự',
    label: 'Xuất danh sách hồ sơ nhân viên (chưa có hiệu lực)',
  },
  {
    key: 'hrm.contract.read',
    group: 'Nhân sự & Công · Nhân sự',
    label: 'Xem hợp đồng lao động nhân viên (chưa có hiệu lực; hiện cần quyền xem hồ sơ nhân viên)',
  },
  {
    key: 'hrm.contract.manage',
    group: 'Nhân sự & Công · Nhân sự',
    label: 'Tạo, sửa, kích hoạt, phụ lục và chấm dứt hợp đồng lao động',
  },
  {
    key: 'hrm.employee.manage',
    group: 'Nhân sự & Công · Nhân sự',
    label: 'Tạo và sửa hồ sơ, chức danh',
  },
  {
    key: 'hrm.employee.sensitive',
    group: 'Nhân sự & Công · Nhân sự',
    label: 'Xem CCCD, mã số thuế, BHXH, tài khoản ngân hàng của nhân viên',
  },
  {
    key: 'hrm.employee.link-account',
    group: 'Nhân sự & Công · Nhân sự',
    label: 'Liên kết nhân viên với tài khoản',
  },
  {
    key: 'hrm.custody.manage',
    group: 'Nhân sự & Công · Nhân sự',
    label: 'Cấp phát tài sản cho nhân viên (Kho tự kiểm trạng thái tài sản)',
  },
  {
    key: 'hrm.appointment.read',
    group: 'Nhân sự & Công · Nhân sự',
    label: 'Xem quyết định nhân sự (bổ nhiệm, điều chuyển, điều chỉnh lương) toàn tenant',
  },
  {
    key: 'hrm.appointment.read.unit',
    group: 'Nhân sự & Công · Nhân sự',
    label: 'Xem quyết định nhân sự và lộ trình thăng tiến của nhân viên thuộc cấp (theo sơ đồ tổ chức)',
  },
  {
    key: 'hrm.appointment.manage',
    group: 'Nhân sự & Công · Nhân sự',
    label: 'Lập, sửa và hủy quyết định nhân sự; quyết định có đổi lương cần thêm quyền xem mức lương',
  },
  {
    key: 'hrm.appointment.approve',
    group: 'Nhân sự & Công · Nhân sự',
    label: 'Duyệt và áp dụng quyết định nhân sự, kể cả quyết định điều chỉnh lương',
  },
  {
    key: 'hrm.career.read',
    group: 'Nhân sự & Công · Nhân sự',
    label: 'Xem quá trình công tác của mọi nhân viên (quyết định, chức vụ, đơn vị, hợp đồng theo thời gian)',
  },
  {
    key: 'hrm.career.read.unit',
    group: 'Nhân sự & Công · Nhân sự',
    label: 'Xem quá trình công tác của nhân viên thuộc cấp (theo sơ đồ tổ chức)',
  },
  {
    key: 'hrm.secondment.manage',
    group: 'Nhân sự & Công · Nhân sự',
    label: 'Lập lệnh điều động nhân viên (gửi duyệt theo quy trình, sửa ngày, kết thúc sớm, huỷ)',
  },
  {
    key: 'hrm.dashboard.read',
    group: 'Nhân sự & Công · Báo cáo',
    label: 'Xem tổng quan nhân sự toàn tenant',
  },
  {
    key: 'hrm.shift.read',
    group: 'Nhân sự & Công · Ca và công',
    label: 'Xem danh mục ca làm việc',
  },
  {
    key: 'hrm.shift.manage',
    group: 'Nhân sự & Công · Ca và công',
    label: 'Cấu hình danh mục ca làm việc',
  },
  {
    key: 'hrm.schedule.read',
    group: 'Nhân sự & Công · Ca và công',
    label: 'Xem lịch phân ca làm việc',
  },
  {
    key: 'hrm.schedule.manage',
    group: 'Nhân sự & Công · Ca và công',
    label: 'Tạo, gán, sửa và huỷ lịch phân ca; quản lý mẫu lịch tuần',
  },
  {
    key: 'hrm.schedule.bulk',
    group: 'Nhân sự & Công · Ca và công',
    label: 'Phân ca hàng loạt theo nhóm, phòng ban và toàn công ty',
  },
  {
    key: 'hrm.schedule.calendar',
    group: 'Nhân sự & Công · Ca và công',
    label: 'Quản lý lịch lễ, Tết và lịch ngoại lệ',
  },
  {
    key: 'hrm.request.approve',
    group: 'Nhân sự & Công · Phép và đơn',
    label: 'Duyệt, từ chối và đảo mọi loại đơn từ trong phạm vi của mình (cấp dưới, đơn được giao)',
  },
  {
    key: 'hrm.request.approve.all',
    group: 'Nhân sự & Công · Phép và đơn',
    label: 'Duyệt mọi loại đơn từ toàn tenant (không giới hạn phạm vi đơn vị)',
  },
  {
    key: 'hrm.request.edit_approved',
    group: 'Nhân sự & Công · Phép và đơn',
    label: 'Chỉnh sửa đơn từ đã duyệt của mọi nhân viên (nhân sự, quản trị): kèm lý do, tính lại quỹ phép, giờ làm thêm, công',
  },
  {
    key: 'hrm.attendance.read',
    group: 'Nhân sự & Công · Ca và công',
    label: 'Xem công toàn tenant',
  },
  {
    key: 'hrm.attendance.read.unit',
    group: 'Nhân sự & Công · Ca và công',
    label: 'Xem chấm công và giám sát ngày của đơn vị mình',
  },
  {
    key: 'hrm.attendance.export',
    group: 'Nhân sự & Công · Ca và công',
    label: 'Xuất dữ liệu chấm công (chưa có hiệu lực)',
  },
  {
    key: 'hrm.attendance.import',
    group: 'Nhân sự & Công · Ca và công',
    label: 'Nhập sự kiện từ máy chấm công',
  },
  {
    key: 'hrm.attendance.adjust',
    group: 'Nhân sự & Công · Ca và công',
    label: 'Điều chỉnh dữ liệu chấm công (huỷ lượt chấm thừa, thêm giờ chấm, có lịch sử)',
  },
  {
    key: 'hrm.time.configure',
    group: 'Nhân sự & Công · Ca và công',
    label: 'Cấu hình công, IP, GPS, lịch nghỉ, hạn mức đi trễ / về sớm và ngưỡng vắng nửa ca',
  },
  {
    key: 'hrm.leave.read',
    group: 'Nhân sự & Công · Phép và đơn',
    label: 'Xem quỹ phép và sổ phép toàn tenant',
  },
  {
    key: 'hrm.leave.manage',
    group: 'Nhân sự & Công · Phép và đơn',
    label: 'Cấu hình phép năm, loại nghỉ, loại đơn, lý do (kể cả lý do vắng mặt), hạn mức và điều chỉnh số dư phép',
  },
  {
    key: 'hrm.comp_off.view',
    group: 'Nhân sự & Công · Phép và đơn',
    label: 'Xem quỹ nghỉ bù và sổ giao dịch toàn tenant',
  },
  {
    key: 'hrm.comp_off.convert',
    group: 'Nhân sự & Công · Phép và đơn',
    label: 'Chuyển giờ làm thêm vượt trần của tháng đã chốt thành ngày nghỉ bù',
  },
  {
    key: 'hrm.comp_off.adjust',
    group: 'Nhân sự & Công · Phép và đơn',
    label: 'Điều chỉnh tay quỹ nghỉ bù (có lý do) và chạy hết hạn lô',
  },
  {
    key: 'hrm.report.view',
    group: 'Nhân sự & Công · Phép và đơn',
    label: 'Xem và xuất báo cáo đơn từ, nghỉ phép, làm thêm, công tác toàn tenant',
  },
  {
    key: 'hrm.overtime.classify',
    group: 'Nhân sự & Công · Phép và đơn',
    label: 'Xem và sửa phân loại làm thêm / ca đêm của từng ca',
  },
  {
    key: 'hrm.policy.view',
    group: 'Nhân sự & Công · Phép và đơn',
    label: 'Xem chính sách làm thêm và nghỉ bù',
  },
  {
    key: 'hrm.policy.manage',
    group: 'Nhân sự & Công · Phép và đơn',
    label: 'Tạo phiên bản chính sách làm thêm và nghỉ bù',
  },
  {
    key: 'hrm.request.read',
    group: 'Nhân sự & Công · Phép và đơn',
    label: 'Xem đơn nghiệp vụ toàn tenant',
  },
  {
    key: 'hrm.request.manage',
    group: 'Nhân sự & Công · Phép và đơn',
    label: 'Thao tác thay nhân viên: tạo, rút đơn, tải chứng từ',
  },
  {
    key: 'hrm.request.create.behalf',
    group: 'Nhân sự & Công · Phép và đơn',
    label: 'Tạo đơn nghỉ phép, tăng ca, công tác, giải trình công, vắng mặt hộ nhân viên trong phạm vi được cấu hình',
  },
  {
    key: 'hrm.request.create.behalf.all',
    group: 'Nhân sự & Công · Phép và đơn',
    label: 'Tạo đơn nghỉ phép, tăng ca, công tác, giải trình công, vắng mặt hộ mọi nhân viên (không giới hạn phạm vi)',
  },
  {
    key: 'hrm.request.proxy.configure',
    group: 'Nhân sự & Công · Phép và đơn',
    label: 'Cấu hình phạm vi tạo đơn hộ',
  },
  {
    key: 'hrm.advance.read',
    group: 'Nhân sự & Công · Tạm ứng',
    label: 'Xem tạm ứng toàn tenant',
  },
  {
    key: 'hrm.advance.disburse',
    group: 'Nhân sự & Công · Tạm ứng',
    label: 'Giải ngân và lập lịch thu hồi ứng',
  },
  {
    key: 'hrm.timesheet.read',
    group: 'Nhân sự & Công · Bảng công',
    label: 'Xem bảng công tổng hợp',
  },
  {
    key: 'hrm.timesheet.read.unit',
    group: 'Nhân sự & Công · Bảng công',
    label: 'Xem bảng công tổng hợp của đơn vị mình (chưa có hiệu lực)',
  },
  {
    key: 'hrm.timesheet.calculate',
    group: 'Nhân sự & Công · Bảng công',
    label: 'Tạo kỳ, tính và chốt bảng công; xác nhận ngày vắng cả ca',
  },
  {
    key: 'hrm.timesheet.adjust',
    group: 'Nhân sự & Công · Bảng công',
    label: 'Điều chỉnh bảng công',
  },
  {
    key: 'hrm.timesheet.lock',
    group: 'Nhân sự & Công · Bảng công',
    label: 'Khóa bảng công (chỉ có tác dụng ở màn kỳ công cũ; chốt công tháng hiện cần quyền Tạo kỳ, tính và chốt bảng công)',
  },
  {
    key: 'hrm.timesheet.reopen',
    group: 'Nhân sự & Công · Bảng công',
    label: 'Mở lại bảng công',
  },
  {
    key: 'hrm.timesheet.export',
    group: 'Nhân sự & Công · Bảng công',
    label: 'Xuất bảng công',
  },
  {
    key: 'hrm.salary.read',
    group: 'Nhân sự & Công · Nhân sự',
    label: 'Xem mức lương, phụ cấp và lịch sử lương của mọi nhân viên (Nhân sự → Mức lương)',
  },
  {
    key: 'hrm.salary.manage',
    group: 'Nhân sự & Công · Nhân sự',
    label: 'Điều chỉnh tay mức lương, phụ cấp trên bảng Mức lương, gán cho nhiều người',
  },
  {
    key: 'hrm.salary.export',
    group: 'Nhân sự & Công · Nhân sự',
    label: 'Xuất Excel bảng Mức lương nhân viên',
  },
  {
    key: 'hrm.salary.read.unit',
    group: 'Nhân sự & Công · Nhân sự',
    label: 'Xem mức lương của nhân viên thuộc cấp (theo sơ đồ tổ chức)',
  },
  {
    key: 'hrm.insurance.read',
    group: 'Nhân sự & Công · Nhân sự',
    label: 'Xem thông tin bảo hiểm của nhân viên (số sổ BHXH, cơ sở đóng bảo hiểm)',
  },
  {
    key: 'hrm.dependent.read',
    group: 'Nhân sự & Công · Tiền lương',
    label: 'Xem hồ sơ người phụ thuộc toàn tenant',
  },
  {
    key: 'hrm.dependent.manage',
    group: 'Nhân sự & Công · Tiền lương',
    label: 'Ghi nhận và kết thúc đăng ký người phụ thuộc',
  },
  {
    key: 'hrm.payroll.read',
    group: 'Nhân sự & Công · Tiền lương',
    label: 'Xem bảng lương toàn tenant',
  },
  {
    key: 'hrm.payroll.configure',
    group: 'Nhân sự & Công · Tiền lương',
    label: 'Cấu hình công thức, thuế, bảo hiểm, tham số và cột bảng mức lương',
  },
  {
    key: 'hrm.payroll.calculate',
    group: 'Nhân sự & Công · Tiền lương',
    label: 'Tạo lần tính và tính lương',
  },
  {
    key: 'hrm.payroll.period.manage',
    group: 'Nhân sự & Công · Tiền lương',
    label: 'Tạo, sửa và xóa kỳ lương',
  },
  {
    key: 'hrm.payroll.run.cancel',
    group: 'Nhân sự & Công · Tiền lương',
    label: 'Hủy lần tính lương',
  },
  {
    key: 'hrm.payroll.adjust',
    group: 'Nhân sự & Công · Tiền lương',
    label: 'Điều chỉnh thu nhập và khấu trừ',
  },
  {
    key: 'hrm.payroll.finalize',
    group: 'Nhân sự & Công · Tiền lương',
    label: 'Chốt lương và thu hồi tạm ứng',
  },
  {
    key: 'hrm.payroll.publish',
    group: 'Nhân sự & Công · Tiền lương',
    label: 'Phát hành phiếu lương',
  },
  {
    key: 'hrm.payroll.pay',
    group: 'Nhân sự & Công · Tiền lương',
    label: 'Ghi nhận chi trả',
  },
  {
    key: 'hrm.payroll.export',
    group: 'Nhân sự & Công · Tiền lương',
    label: 'Xuất dữ liệu thanh toán và đối soát',
  },
  {
    key: 'hrm.payroll.read.unit',
    group: 'Nhân sự & Công · Tiền lương',
    label: 'Xem bảng lương đã chốt của nhân viên thuộc cấp (không thấy số tài khoản ngân hàng)',
  },
  {
    key: 'hrm.payroll.policy.read',
    group: 'Nhân sự & Công · Tiền lương',
    label: 'Xem chính sách lương, khoản lương và phạm vi áp dụng',
  },
  {
    key: 'hrm.payroll.policy.manage',
    group: 'Nhân sự & Công · Tiền lương',
    label: 'Tạo, sửa chính sách lương, khoản lương (kể cả công thức tự nhập), nhóm nhân viên và phạm vi áp dụng',
  },
  {
    key: 'hrm.payroll.input',
    group: 'Nhân sự & Công · Tiền lương',
    label: 'Nhập khoản phát sinh, KPI và số tiền thực tế của kỳ lương',
  },
  {
    key: 'hrm.payroll.submit',
    group: 'Nhân sự & Công · Tiền lương',
    label: 'Gửi duyệt bảng lương đã tính',
  },
  {
    key: 'hrm.payroll.approve',
    group: 'Nhân sự & Công · Tiền lương',
    label: 'Duyệt hoặc từ chối bảng lương trước khi chốt',
  },
  {
    key: 'hrm.payroll.reopen',
    group: 'Nhân sự & Công · Tiền lương',
    label: 'Mở lần điều chỉnh cho bảng lương đã chốt (bắt buộc lý do, ghi nhật ký)',
  },
  {
    key: 'hrm.payroll.payslip.reply',
    group: 'Nhân sự & Công · Tiền lương',
    label: 'Xem và trả lời trao đổi, khiếu nại của nhân viên trên phiếu lương',
  },
  {
    key: 'hrm.automation.manage',
    group: 'Nhân sự & Công · Vận hành HRM',
    label: 'Cấu hình quy trình duyệt đơn và tự động tích phép',
  },
  {
    key: 'hrm.integration.manage',
    group: 'Nhân sự & Công · Vận hành HRM',
    label: 'Ngoại lệ tự duyệt, người duyệt cuối cùng, kết nối quy trình và đồng bộ',
  },
  {
    key: 'hrm.audit.read',
    group: 'Nhân sự & Công · Vận hành HRM',
    label: 'Xem nhật ký nghiệp vụ',
  },
  {
    key: 'hrm.fleet.read',
    group: 'Nhân sự & Công · Lịch xe',
    label: 'Xem lịch xe công ty',
  },
  {
    key: 'hrm.fleet.manage',
    group: 'Nhân sự & Công · Lịch xe',
    label: 'Quản lý danh mục xe và tài xế',
  },
  {
    key: 'hrm.read',
    group: 'Nhân sự & Công · Truy cập',
    label: 'Vào HRM và xem danh mục dùng chung',
  },
  {
    key: 'hrm.role.manage',
    group: 'Nhân sự & Công · Quản trị',
    label: 'Xem và đồng bộ vai trò mẫu phân quyền HRM (chưa có hiệu lực; việc này do quản trị tenant làm)',
  },
  {
    key: 'hrm.manage',
    group: 'Nhân sự & Công · Quản trị',
    label: 'Toàn quyền nghiệp vụ HRM trong tenant',
  },
] as const;
export type HrmAction = (typeof HRM_PERMISSION_ACTIONS)[number]['key'];

/**
 * Quyền của module Tài chính. Phiếu thu, chi và chuyển tiền tách quyền lập và quyền duyệt để
 * người lập không tự duyệt phiếu của mình (nguyên tắc hai người trong kế toán).
 */
export const FINANCE_PERMISSION_ACTIONS = [
  {
    key: 'finance.read',
    group: 'Tài chính · Truy cập',
    label: 'Vào Tài chính và xem TOÀN BỘ phiếu thu, chi, chuyển tiền, số dư tài khoản và báo cáo (không có quyền này thì chỉ thấy phiếu của mình)',
  },
  {
    key: 'finance.receipt.create',
    group: 'Tài chính · Phiếu thu',
    label: 'Lập, sửa và gửi duyệt phiếu thu của mình',
  },
  {
    key: 'finance.receipt.approve',
    group: 'Tài chính · Phiếu thu',
    label: 'Duyệt, từ chối và huỷ phiếu thu; liên kết dự án cho phiếu thu đã duyệt',
  },
  {
    key: 'finance.payment.create',
    group: 'Tài chính · Phiếu chi',
    label: 'Lập, sửa và gửi duyệt phiếu chi của mình',
  },
  {
    key: 'finance.payment.approve',
    group: 'Tài chính · Phiếu chi',
    label: 'Duyệt, từ chối và huỷ phiếu chi; liên kết dự án cho phiếu chi đã duyệt',
  },
  {
    key: 'finance.transfer.create',
    group: 'Tài chính · Chuyển tiền',
    label: 'Lập, sửa và gửi duyệt lệnh chuyển tiền của mình',
  },
  {
    key: 'finance.transfer.approve',
    group: 'Tài chính · Chuyển tiền',
    label: 'Duyệt, từ chối và huỷ lệnh chuyển tiền',
  },
  {
    key: 'finance.account.manage',
    group: 'Tài chính · Danh mục',
    label: 'Quản lý tài khoản ngân hàng và quỹ tiền mặt của công ty',
  },
  {
    key: 'finance.report.read',
    group: 'Tài chính · Báo cáo',
    label: 'Xem báo cáo thu chi và dòng tiền',
  },
  {
    key: 'finance.settings.manage',
    group: 'Tài chính · Cấu hình',
    label: 'Cấu hình danh mục lý do, nhóm đối tượng, bắt buộc phân bổ dự án (đã gồm quyền cấu hình duyệt tiền bên dưới; khoá sổ là quyền riêng)',
  },
  {
    key: 'finance.settings.approval',
    group: 'Tài chính · Cấu hình',
    label: 'Cấu hình duyệt tiền: gán quy trình duyệt cho từng loại phiếu và cho phép người lập tự duyệt phiếu của mình',
  },
  {
    key: 'finance.manage',
    group: 'Tài chính · Quản trị',
    label: 'Quản trị Tài chính: gồm xem toàn bộ, lập, duyệt, tài khoản, báo cáo và cấu hình; KHÔNG gồm xoá, đảo chứng từ, khoá sổ và xử lý phiếu có nguồn (cấp riêng)',
  },
] as const;
export type FinanceAction = (typeof FINANCE_PERMISSION_ACTIONS)[number]['key'];

export const TENANT_PERMISSION_ACTIONS = [
  ...HRM_PERMISSION_ACTIONS,
  { key: 'inventory.document.reverse', group: 'Kho & Tài sản', label: 'Đảo chứng từ kho đã ghi sổ (dùng kèm quyền duyệt chứng từ kho)' },
  { key: 'inventory.material.delete', group: 'Kho & Tài sản', label: 'Xoá vĩnh viễn mã vật tư chưa có liên kết (dùng kèm quyền quản lý kho)' },
  { key: 'inventory.material.write', group: 'Kho & Tài sản', label: 'Tạo, nhập Excel và sửa mã hàng hóa, dịch vụ (không gồm ngừng dùng, xoá, duyệt chứng từ, cấu hình)' },
  { key: 'inventory.asset.write', group: 'Kho & Tài sản', label: 'Khai và sửa hồ sơ thiết bị, đầu việc bảo trì, phụ tùng, tài liệu (không gồm thanh lý, xuất nhập kho, cấu hình)' },
  { key: 'inventory.cost.read', group: 'Kho & Tài sản', label: 'Xem giá vốn, giá nhập, giá trị tồn và chênh lệch kiểm kê' },
  { key: 'inventory.cost.write', group: 'Kho & Tài sản', label: 'Sửa giá nhập và giá vốn của vật tư (đã gồm xem giá vốn)' },
  { key: 'inventory.read', group: 'Kho & Tài sản', label: 'Vào Kho & Tài sản, xem tồn kho, chứng từ, thiết bị (không gồm giá vốn)' },
  {
    key: 'inventory.manage',
    group: 'Kho & Tài sản',
    label: 'Quản lý kho, tài sản, danh mục và cấu hình; đã gồm nhập xuất, kiểm kê, duyệt chứng từ, chất lượng, xem và sửa giá vốn (không gồm xoá vĩnh viễn và đảo chứng từ)',
  },
  {
    key: 'inventory.transaction.write',
    group: 'Kho & Tài sản',
    label: 'Nhập, xuất, chuyển kho và giữ chỗ',
  },
  {
    key: 'inventory.stocktake.create',
    group: 'Kho & Tài sản',
    label: 'Tạo đợt kiểm kê, nhập số đếm và gửi duyệt',
  },
  {
    key: 'inventory.stocktake.approve',
    group: 'Kho & Tài sản',
    label: 'Duyệt và ghi sổ kiểm kê kho',
  },
  {
    key: 'inventory.document.approve',
    group: 'Kho & Tài sản',
    label: 'Duyệt chứng từ nhập khác, xuất khác và điều chỉnh kho',
  },
  {
    key: 'inventory.quality.write',
    group: 'Kho & Tài sản',
    label: 'Đổi trạng thái chất lượng của lô và serial',
  },
  {
    key: 'maintenance.read',
    group: 'Bảo trì',
    label: 'Xem lịch và hồ sơ bảo trì',
  },
  { key: 'maintenance.schedule.delete', group: 'Bảo trì', label: 'Xoá lịch và gỡ kế hoạch bảo trì (dùng kèm quyền quản lý bảo trì)' },
  { key: 'maintenance.occurrence.override', group: 'Bảo trì', label: 'Đóng tay phiếu bảo trì' },
  { key: 'maintenance.attachment.delete', group: 'Bảo trì', label: 'Xoá tệp đính kèm phiếu bảo trì' },
  {
    key: 'maintenance.manage',
    group: 'Bảo trì',
    label: 'Quản lý lịch và cấu hình bảo trì (bao gồm xử lý đợt)',
  },
  {
    key: 'maintenance.occurrence.manage',
    group: 'Bảo trì',
    label: 'Xử lý đợt bảo trì',
  },
  {
    key: 'procedure.access',
    group: 'Quy trình',
    label: 'Vào Quy trình, xem quy trình đã công bố và xử lý hồ sơ theo vai RACI',
  },
  {
    key: 'procedure.definition.manage',
    group: 'Quy trình',
    label: 'Thiết kế quy trình, phân vai RACI và mọi cài đặt (gồm danh mục ngoại lệ phê duyệt, nhóm quy trình)',
  },
  { key: 'procedure.definition.delete', group: 'Quy trình', label: 'Xoá định nghĩa quy trình' },
  {
    key: 'procedure.definition.publish',
    group: 'Quy trình',
    label: 'Công bố và lưu trữ quy trình',
  },
  {
    key: 'procedure.instance.create',
    group: 'Quy trình',
    label: 'Khởi tạo hồ sơ (vẫn kiểm tra vai S)',
  },
  {
    key: 'procedure.instance.create_on_behalf',
    group: 'Quy trình',
    label: 'Tạo hồ sơ hộ người khác (ghi người khởi tạo là người đó)',
  },
  { key: 'procedure.instance.export', group: 'Quy trình', label: 'Xuất danh sách hồ sơ quy trình' },
  { key: 'procedure.instance.read_all', group: 'Quy trình', label: 'Xem toàn bộ hồ sơ toàn tenant (chỉ đọc)' },
  { key: 'procedure.instance.reverse', group: 'Quy trình', label: 'Huỷ hiệu lực hồ sơ đã hoàn tất hoặc bị từ chối' },
  { key: 'procedure.instance.delete', group: 'Quy trình', label: 'Xoá hồ sơ quy trình' },
  {
    key: 'procedure.instance.read_sensitive',
    group: 'Quy trình',
    label: 'Xem số tiền trên hồ sơ (người không có quyền này chỉ thấy khi trực tiếp tham gia hồ sơ)',
  },
  {
    key: 'procedure.instance.override',
    group: 'Quy trình',
    label: 'Can thiệp hồ sơ vượt phân vai RACI: xem mọi hồ sơ, duyệt/hoàn tất/từ chối/trả/huỷ thay, xoá tệp, ủy quyền thay (xoá hồ sơ cần quyền "Xoá hồ sơ quy trình")',
  },
  {
    key: 'core.users.read',
    group: 'Hệ thống · Người dùng',
    label: 'Xem danh sách người dùng, vai trò và quyền được gán',
  },
  { key: 'core.users.create', group: 'Hệ thống · Người dùng', label: 'Tạo người dùng mới' },
  {
    key: 'core.users.update',
    group: 'Hệ thống · Người dùng',
    label: 'Sửa tên, email, đặt lại mật khẩu, khoá và mở khoá tài khoản (đã gồm hai quyền riêng bên dưới)',
  },
  {
    key: 'core.users.password.reset',
    group: 'Hệ thống · Người dùng',
    label: 'Đặt lại mật khẩu của người khác (không áp dụng cho người có quyền cao hơn mình)',
  },
  {
    key: 'core.users.status.manage',
    group: 'Hệ thống · Người dùng',
    label: 'Khoá hoặc mở khoá tài khoản người dùng (không áp dụng cho người có quyền cao hơn mình)',
  },
  { key: 'core.users.delete', group: 'Hệ thống · Người dùng', label: 'Xóa người dùng' },
  { key: 'core.organization.read', group: 'Hệ thống · Tổ chức', label: 'Xem sơ đồ tổ chức' },
  {
    key: 'core.organization.create',
    group: 'Hệ thống · Tổ chức',
    label: 'Tạo đơn vị, chức danh; gán người vào chức danh (đã gồm quyền gán người)',
  },
  {
    key: 'core.organization.update',
    group: 'Hệ thống · Tổ chức',
    label: 'Sửa đơn vị, chức danh; đổi quản lý trực tiếp, vì đổi chuỗi duyệt đơn (đã gồm quyền gán người)',
  },
  {
    key: 'core.organization.assign',
    group: 'Hệ thống · Tổ chức',
    label: 'Gán người vào chức danh, kết thúc phân công và đổi quản lý trực tiếp (ảnh hưởng chuỗi duyệt đơn)',
  },
  {
    key: 'core.organization.delete',
    group: 'Hệ thống · Tổ chức',
    label: 'Xóa đơn vị, chức danh',
  },
  // Phạm vi xem theo nhánh sơ đồ tổ chức (bảng core_schema.data_scope_grants): cấp cho người hoặc vai trò quyền XEM dữ liệu
  // của mọi nhân sự thuộc một nhánh đơn vị (gồm đơn vị con). Quản trị tenant luôn có.
  {
    key: 'core.data_scope.manage',
    group: 'Hệ thống · Phân quyền',
    label: 'Cấu hình phạm vi xem theo đơn vị (cho người hoặc vai trò xem đơn từ, lịch công tác, chấm công, hồ sơ cơ bản, dự án của cả một nhánh)',
  },
  // Giao diện hệ thống (font, màu, cỡ chữ, bảng… dùng chung cho cả công ty). Quản trị tenant luôn có; vai trò khác được cấp đích danh.
  {
    key: 'core.appearance.manage',
    group: 'Hệ thống · Giao diện',
    label: 'Đổi giao diện chung cả công ty: font, màu, cỡ chữ, bảng, biểu tượng, khối chào Trang chủ',
  },
  // Lịch biểu là chức năng chung của core (không phải phân hệ): các action core.calendar.* không ánh xạ vào phân hệ nào.
  // Mặc định vai trò "Nhân viên mặc định" có read, create, room.book, view_team (migration core 0021); các quyền còn lại do quản trị cấp.
  {
    key: 'core.calendar.read',
    group: 'Hệ thống · Lịch biểu',
    label: 'Xem Lịch biểu: lịch của mình, lịch được mời và lịch phòng họp',
  },
  {
    key: 'core.calendar.create',
    group: 'Hệ thống · Lịch biểu',
    label: 'Tạo, sửa, xoá lịch của chính mình (gồm mời người, lịch lặp)',
  },
  {
    key: 'core.calendar.room.book',
    group: 'Hệ thống · Lịch biểu',
    label: 'Đặt phòng họp khi Lịch biểu đang giới hạn người được đặt (cần thêm quyền tạo lịch)',
  },
  {
    key: 'core.calendar.view_team',
    group: 'Hệ thống · Lịch biểu',
    label: 'Xem lịch cấp dưới và thành viên các đơn vị mình làm trưởng',
  },
  {
    key: 'core.calendar.view_all',
    group: 'Hệ thống · Lịch biểu',
    label: 'Xem lịch của mọi người trong tổ chức',
  },
  {
    key: 'core.calendar.event.manage',
    group: 'Hệ thống · Lịch biểu',
    label: 'Mở chi tiết, sửa và xoá lịch do người khác tạo (kể cả lịch riêng tư)',
  },
  {
    key: 'core.calendar.settings',
    group: 'Hệ thống · Lịch biểu',
    label: 'Cấu hình Lịch biểu: loại lịch, phòng họp, công cụ hỗ trợ, nguồn tự động, giờ hiển thị; đã gồm khai báo xe, tài xế',
  },
  // Điều xe (Lịch biểu): chỉ đăng ký xe (request) và khai báo xe, tài xế (manage) là quyền chung. NGƯỜI DUYỆT đăng ký và NGƯỜI ĐIỀU CHỈNH lịch đã duyệt là cấu hình riêng của
  // Lịch biểu (Cài đặt, Duyệt xe), không nằm ở phân quyền chung vì không phải ai quản lý cũng được duyệt. Khoá `dispatch` cũ đã NGƯNG (không còn tác dụng điều xe, ẩn khỏi
  // màn Phân quyền: xem `TENANT_RETIRED_ACTION_KEYS`); vẫn giữ trong danh mục để vai trò đang có không vỡ và lịch sử hiển thị đúng nhãn.
  // Không có quyền nào được gán sẵn cho vai trò nào (không migration): quản trị cấp ở Phân quyền hoặc dùng gói chọn nhanh.
  {
    key: 'core.calendar.fleet.request',
    group: 'Hệ thống · Lịch biểu · Điều xe',
    label: 'Đăng ký xe: gửi, sửa, huỷ đăng ký xe của chính mình và xem trạng thái (chưa được tự xếp xe)',
  },
  {
    key: 'core.calendar.fleet.dispatch',
    group: 'Hệ thống · Lịch biểu · Điều xe',
    label: 'Điều xe (cũ, đã ngưng): không còn tác dụng; người duyệt và người điều chỉnh chọn ở Lịch biểu, Cài đặt, Duyệt xe',
  },
  {
    key: 'core.calendar.fleet.manage',
    group: 'Hệ thống · Lịch biểu · Điều xe',
    label: 'Quản lý xe và tài xế: khai báo xe, tài xế dùng cho lịch điều xe (không gồm cấu hình Lịch biểu khác)',
  },
  // Chat nội bộ là chức năng chung của core. Nhóm chung toàn công ty (migration core 0080: nhóm có danh sách thành viên, nhân viên mới
  // không tự vào) do quyền này quản lý: đổi tên/ảnh, và nếu đang là thành viên thì được như phó nhóm (thêm người không cần duyệt, mời ra,
  // duyệt yêu cầu vào nhóm). Không giải tán, không nhường trưởng nhóm. Nhóm thường vẫn theo luật của nhóm.
  {
    key: 'core.chat.company.manage',
    group: 'Hệ thống · Chat nội bộ',
    label: 'Quản lý nhóm chung toàn công ty: đổi tên, ảnh đại diện và quản lý thành viên (như phó nhóm)',
  },
  // Ghi âm là ghi lại giọng nói của đồng nghiệp nên cần cấp riêng. Migration core 0040 cấp sẵn cho mọi vai trò và người dùng
  // đang dùng được chat hôm nay để không ai mất khả năng; quản trị tự gỡ khỏi vai trò không nên ghi.
  {
    key: 'core.chat.call.record',
    group: 'Hệ thống · Chat nội bộ',
    label: 'Ghi âm cuộc gọi và cuộc họp trên máy mình (mọi người trong cuộc được báo đang ghi âm)',
  },
  { key: 'workspace.read', group: 'Dự án & Công việc', label: 'Xem dự án, công việc và tài liệu' },
  { key: 'workspace.manage', group: 'Dự án & Công việc', label: 'Quản trị dự án, công việc và tài liệu' },
  { key: 'workspace.task.write', group: 'Dự án & Công việc', label: 'Ghi dự án và công việc' },
  { key: 'workspace.document.write', group: 'Dự án & Công việc', label: 'Ghi tài liệu' },
  { key: 'workspace.document.delete', group: 'Dự án & Công việc', label: 'Xoá và lưu trữ tài liệu' },
  { key: 'workspace.project.create', group: 'Dự án & Công việc', label: 'Tạo và nhân bản dự án' },
  { key: 'workspace.finance.write', group: 'Dự án & Công việc', label: 'Sửa tài chính dự án (giá trị hợp đồng, ngân sách, chi phí)' },
  { key: 'workspace.report.export', group: 'Dự án & Công việc', label: 'Xuất tệp báo cáo (Trung tâm báo cáo)' },
  { key: 'workspace.customer.write', group: 'Dự án & Công việc', label: 'Tạo, sửa khách hàng và hợp đồng' },
  { key: 'workspace.customer.delete', group: 'Dự án & Công việc', label: 'Xoá khách hàng và hợp đồng' },
  {
    key: 'workspace.project.admin',
    group: 'Dự án & Công việc',
    label: 'Xem và thao tác toàn bộ dự án, xem mọi tài liệu và trao đổi (số tiền cần thêm quyền xem tài chính)',
  },
  { key: 'workspace.project.delete', group: 'Dự án & Công việc', label: 'Huỷ dự án' },
  {
    key: 'workspace.report.all',
    group: 'Dự án & Công việc',
    label: 'Xem báo cáo riêng của toàn bộ dự án (không phải chủ nhiệm/quản lý dự án)',
  },
  { key: 'workspace.work_item.reverse', group: 'Dự án & Công việc', label: 'Huỷ hiệu lực công việc và đơn từ' },
  { key: 'workspace.work_item.delete', group: 'Dự án & Công việc', label: 'Xoá hẳn công việc (chưa áp dụng: quyền xoá công việc do vai trong dự án quyết định, xem Cài đặt > Vai trò dự án)' },
  { key: 'workspace.finance.read', group: 'Dự án & Công việc', label: 'Xem tài chính, giá trị hợp đồng dự án và hợp đồng khách hàng' },
  { key: 'workspace.document.read', group: 'Dự án & Công việc', label: 'Xem và tải tài liệu kho chung' },
  ...FINANCE_PERMISSION_ACTIONS,
  { key: 'finance.receipt.delete', group: 'Tài chính · Phiếu thu', label: 'Xoá hoặc huỷ phiếu thu chưa ghi sổ' },
  { key: 'finance.payment.delete', group: 'Tài chính · Phiếu chi', label: 'Xoá hoặc huỷ phiếu chi chưa ghi sổ' },
  { key: 'finance.transfer.delete', group: 'Tài chính · Chuyển tiền', label: 'Xoá hoặc huỷ phiếu chuyển tiền chưa ghi sổ' },
  { key: 'finance.voucher.source.process', group: 'Tài chính · Phiếu có nguồn', label: 'Xử lý, ghi sổ hoặc trả hồ sơ phiếu có nguồn' },
  { key: 'finance.voucher.source.take_over', group: 'Tài chính · Phiếu có nguồn', label: 'Nhận xử lý thay phiếu có nguồn' },
  { key: 'finance.voucher.source.unpost', group: 'Tài chính · Phiếu có nguồn', label: 'Huỷ ghi sổ phiếu có nguồn (hồ sơ quay lại chờ ghi sổ)' },
  {
    key: 'finance.voucher.source.override',
    group: 'Tài chính · Phiếu có nguồn',
    label: 'Ghi sổ phiếu chi, phiếu thu của quy trình dù không được giao ở bước Lập phiếu',
  },
  { key: 'finance.books.lock', group: 'Tài chính · Cấu hình', label: 'Khoá và mở kỳ sổ Tài chính' },
  { key: 'finance.receipt.reverse', group: 'Tài chính · Phiếu thu', label: 'Đảo phiếu thu đã ghi sổ; liên kết dự án cho phiếu thu đã duyệt' },
  { key: 'finance.payment.reverse', group: 'Tài chính · Phiếu chi', label: 'Đảo phiếu chi đã ghi sổ; liên kết dự án cho phiếu chi đã duyệt' },
  { key: 'finance.transfer.reverse', group: 'Tài chính · Chuyển tiền', label: 'Đảo phiếu chuyển tiền đã ghi sổ' },
  { key: 'shared.read', group: 'Hồ sơ & Tài liệu', label: 'Xem tài liệu công ty' },
  { key: 'shared.manage', group: 'Hồ sơ & Tài liệu', label: 'Quản trị kho tài liệu: thấy mọi thư mục và tài liệu Mật (trừ công văn mật trong thư mục hệ thống như Văn thư), dựng thư mục gốc, xem cấu hình kho; không gồm xoá, chia sẻ, tải xuống' },
  { key: 'shared.document.write', group: 'Hồ sơ & Tài liệu', label: 'Tải lên và sửa tài liệu công ty' },
  { key: 'shared.trash.purge', group: 'Hồ sơ & Tài liệu', label: 'Xoá vĩnh viễn trong Thùng rác (cần kèm Quản trị kho và Lưu trữ, xoá tài liệu)' },
  { key: 'shared.nas.delete', group: 'Hồ sơ & Tài liệu', label: 'Xoá tệp và thư mục trên Kho NAS (cần kèm quyền tải lên, sửa tài liệu và tài khoản NAS có quyền ghi)' },
  { key: 'shared.folder.share', group: 'Hồ sơ & Tài liệu', label: 'Chia sẻ và phân quyền thư mục' },
  { key: 'shared.document.download', group: 'Hồ sơ & Tài liệu', label: 'Tải xuống tệp tài liệu (xem trước PDF, ảnh vẫn được không cần quyền này)' },
  { key: 'shared.document.confidential', group: 'Hồ sơ & Tài liệu', label: 'Xem tài liệu mật trong các thư mục mình được vào (và tài liệu Mật của thư mục hệ thống như Văn thư)' },
  { key: 'shared.storage.configure', group: 'Hồ sơ & Tài liệu', label: 'Cấu hình kho lưu trữ ngoài và kết nối NAS, chuyển lô tệp (cần kèm Quản trị kho để mở màn cấu hình)' },
  { key: 'shared.document.delete', group: 'Hồ sơ & Tài liệu', label: 'Lưu trữ, xoá tài liệu công ty; xem Thùng rác và khôi phục' },
  { key: 'correspondence.read', group: 'Văn thư', label: 'Xem công văn mình liên quan (được giao, được trình, phòng mình)' },
  { key: 'correspondence.letter.read-all', group: 'Văn thư', label: 'Xem mọi công văn (trừ công văn mật)' },
  { key: 'correspondence.letter.confidential', group: 'Văn thư', label: 'Xem công văn mật' },
  {
    key: 'correspondence.letter.register',
    group: 'Văn thư',
    label: 'Văn thư: tiếp nhận công văn đến, giao phòng ban, kiểm tra và trình duyệt công văn đi',
  },
  { key: 'correspondence.outgoing.create', group: 'Văn thư', label: 'Soạn công văn đi gửi văn thư' },
  {
    key: 'correspondence.letter.direct',
    group: 'Văn thư',
    label: 'Lãnh đạo: được chọn để xem xét, duyệt công văn',
  },
  { key: 'correspondence.letter.publish', group: 'Văn thư', label: 'Đánh số, ban hành công văn đi và theo dõi gửi' },
  { key: 'correspondence.letter.archive', group: 'Văn thư', label: 'Hoàn tất và lưu trữ công văn đến' },
  { key: 'correspondence.ledger.export', group: 'Văn thư', label: 'Xuất sổ công văn ra Excel (không có quyền này chỉ xem tối đa 1.000 dòng đầu của sổ)' },
  { key: 'correspondence.report.read', group: 'Văn thư', label: 'Xem báo cáo, sổ theo dõi và đôn đốc văn thư' },
  {
    key: 'correspondence.config',
    group: 'Văn thư',
    label: 'Cấu hình văn thư: danh mục, quy trình duyệt, người duyệt, sổ và đánh số (đổi người làm văn thư và bỏ cờ mật của độ mật cần Quản trị văn thư)',
  },
  { key: 'correspondence.delegation.manage', group: 'Văn thư', label: 'Quản lý ủy quyền duyệt công văn (không tự ủy quyền cho mình thay người khác)' },
  { key: 'correspondence.letter.mention-confidential', group: 'Văn thư', label: 'Nhắc tên để chia sẻ công văn mật' },
  { key: 'correspondence.letter.revoke', group: 'Văn thư', label: 'Đề nghị thu hồi công văn đã ban hành hoặc hoàn tất (cần kèm quyền lưu trữ của luồng đến hoặc ban hành của luồng đi)' },
  { key: 'correspondence.letter.delete', group: 'Văn thư', label: 'Xoá công văn đã huỷ' },
  { key: 'correspondence.manage', group: 'Văn thư', label: 'Quản trị văn thư: nghiệp vụ, cấu hình, chỉ định người làm văn thư, bỏ cờ mật (chưa gồm xuất sổ, thu hồi, xoá công văn huỷ, nhắc tên công văn mật, quyền lãnh đạo)' },
  { key: 'social.read', group: 'Mạng nội bộ', label: 'Xem bảng tin và bài viết (mặc định mọi thành viên xem được; có tác dụng khi quản trị tenant bật "chỉ người được cấp quyền")' },
  { key: 'social.post.write', group: 'Mạng nội bộ', label: 'Đăng bài, bình luận và phản ứng (mặc định mọi thành viên làm được; có tác dụng khi quản trị tenant bật "chỉ người được cấp quyền")' },
  { key: 'social.post.moderate', group: 'Mạng nội bộ', label: 'Kiểm duyệt: duyệt, từ chối bài, xử lý báo cáo, sửa, xoá, ghim nội dung của người khác, @tất cả (bản cũ bình luận bị sửa được lưu)' },
  { key: 'social.group.admin', group: 'Mạng nội bộ', label: 'Quản trị mọi nhóm, kể cả nhóm riêng tư' },
  { key: 'social.manage', group: 'Mạng nội bộ', label: 'Quản trị Mạng nội bộ: chuyên mục, cài đặt duyệt bài, quyền như quản trị mọi nhóm đã thấy được, và kiểm duyệt' },
  { key: 'social.topic.manage', group: 'Mạng nội bộ', label: 'Quản lý chuyên mục Mạng nội bộ' },
  { key: 'social.settings.manage', group: 'Mạng nội bộ', label: 'Đổi cài đặt Mạng nội bộ (duyệt mọi bài lên Tường)' },
  { key: 'social.directory.read', group: 'Mạng nội bộ', label: 'Xem hồ sơ đồng nghiệp, danh bạ và lịch sinh nhật' },
  { key: 'crm.read', group: 'Kinh doanh', label: 'Vào Kinh doanh; xem khách, cơ hội, báo giá, đơn của mình và của cấp dưới (không gồm giá vốn, công nợ, tài liệu nội bộ)' },
  { key: 'crm.order.cancel.returned', group: 'Kinh doanh', label: 'Huỷ đơn đã xuất kho và yêu cầu nhập trả' },
  { key: 'crm.order.close', group: 'Kinh doanh', label: 'Đóng đơn bán bằng tay' },
  { key: 'crm.quote.delete', group: 'Kinh doanh', label: 'Xoá báo giá nháp hoặc chờ duyệt' },
  { key: 'crm.customer.credit.write', group: 'Kinh doanh', label: 'Thay đổi hạn mức tín dụng và hạn thanh toán' },
  { key: 'crm.order.credit.approve', group: 'Kinh doanh', label: 'Duyệt vượt hạn mức công nợ đơn bán' },
  { key: 'crm.receivable.adjustment.approve', group: 'Kinh doanh', label: 'Duyệt và huỷ điều chỉnh công nợ' },
  { key: 'crm.read.all', group: 'Kinh doanh', label: 'Xem dữ liệu của MỌI người phụ trách (khách, cơ hội, báo giá, đơn, hợp đồng); không gồm giá vốn và công nợ (cấp riêng)' },
  {
    key: 'crm.opportunity.write',
    group: 'Kinh doanh',
    label: 'Tạo và sửa khách hàng, lead, cơ hội, hoạt động, hồ sơ thầu, liên hệ (trong phạm vi xem của mình)',
  },
  { key: 'crm.quote.write', group: 'Kinh doanh', label: 'Lập báo giá (không gồm xem giá vốn, lợi nhuận)' },
  { key: 'crm.quote.approve', group: 'Kinh doanh', label: 'Duyệt báo giá' },
  { key: 'crm.quote.cost.read', group: 'Kinh doanh', label: 'Xem giá vốn, lợi nhuận, biên' },
  { key: 'crm.order.write', group: 'Kinh doanh', label: 'Lập và xác nhận đơn bán' },
  { key: 'crm.contract.write', group: 'Kinh doanh', label: 'Quản lý hợp đồng' },
  { key: 'crm.receivable.read', group: 'Kinh doanh', label: 'Xem công nợ phải thu: sổ công nợ, phiếu thu, báo cáo công nợ, thẻ công nợ ở Tổng quan và lịch sử tiền trong dòng thời gian khách' },
  { key: 'crm.receivable.write', group: 'Kinh doanh', label: 'Thu tiền và điều chỉnh công nợ' },
  { key: 'crm.warranty.write', group: 'Kinh doanh', label: 'Xử lý bảo hành và đổi trả' },
  { key: 'crm.report.read', group: 'Kinh doanh', label: 'Vào mục Báo cáo CRM (doanh thu, chuyển đổi, cảnh báo, chào thầu); lợi nhuận cần thêm quyền xem giá vốn, báo cáo công nợ cần thêm quyền xem công nợ' },
  { key: 'crm.document.internal.read', group: 'Kinh doanh', label: 'Xem và tải tài liệu CRM có đối tượng xem nội bộ, kể cả khi tài liệu đó được đính kèm vào báo giá' },
  {
    key: 'crm.document.write',
    group: 'Kinh doanh',
    label: 'Tải lên, khoá và đổi đối tượng xem tài liệu CRM',
  },
  { key: 'crm.document.delete', group: 'Kinh doanh', label: 'Xoá tài liệu CRM' },
  // Quy trình duyệt của Kinh doanh (sơ đồ duyệt báo giá, đơn vượt hạn mức). Cấp đích danh: không đi theo `crm.manage`.
  { key: 'crm.approval_flow.read', group: 'Kinh doanh', label: 'Xem danh sách và sơ đồ Quy trình duyệt của Kinh doanh' },
  { key: 'crm.approval_flow.write', group: 'Kinh doanh', label: 'Tạo, sửa, nhân bản Quy trình duyệt của Kinh doanh (điều kiện, bước duyệt, người duyệt, người theo dõi)' },
  { key: 'crm.approval_flow.activate', group: 'Kinh doanh', label: 'Kích hoạt hoặc tạm dừng Quy trình duyệt của Kinh doanh (quyết định ai duyệt báo giá, đơn vượt hạn mức)' },
  { key: 'crm.approval_flow.delete', group: 'Kinh doanh', label: 'Xoá Quy trình duyệt của Kinh doanh' },
  {
    key: 'crm.manage',
    group: 'Kinh doanh',
    label: 'Quản trị bán hàng: bảng giá, chính sách chiết khấu, khuyến mãi, nhóm khách, luồng bán hàng, ngưỡng duyệt, cấu hình; đã gồm xem toàn bộ dữ liệu, công nợ, giá vốn, tài liệu nội bộ và ghi tài liệu',
  },
  // Báo cáo tuỳ biến (phân hệ Báo cáo). Báo cáo luôn chạy bằng quyền của người xem: quyền ở đây chỉ cho vào, tạo,
  // chia sẻ báo cáo và dùng nguồn dữ liệu; dữ liệu thấy được vẫn do quyền xem của phân hệ gốc quyết định.
  { key: 'report.access', group: 'Báo cáo', label: 'Vào phân hệ Báo cáo, xem báo cáo của mình và báo cáo được chia sẻ' },
  { key: 'report.create', group: 'Báo cáo', label: 'Tạo báo cáo; sửa, xoá báo cáo của mình' },
  { key: 'report.share', group: 'Báo cáo', label: 'Chia sẻ báo cáo cho người, đơn vị, vai trò' },
  { key: 'report.export', group: 'Báo cáo', label: 'Xuất báo cáo ra Excel' },
  {
    key: 'report.manage',
    group: 'Báo cáo',
    label: 'Quản lý mọi báo cáo và mẫu hệ thống (đã gồm tạo, chia sẻ, xuất; không gồm nguồn dữ liệu)',
  },
  { key: 'report.source.hrm', group: 'Báo cáo · Nguồn dữ liệu', label: 'Dùng nguồn Nhân sự, Đơn từ, Chấm công (chỉ thấy phần được xem ở Nhân sự)' },
  { key: 'report.source.workspace', group: 'Báo cáo · Nguồn dữ liệu', label: 'Dùng nguồn Dự án và Công việc (chỉ thấy phần được xem ở Dự án & Công việc)' },
  { key: 'report.source.finance', group: 'Báo cáo · Nguồn dữ liệu', label: 'Dùng nguồn Tài chính (chỉ thấy phần được xem ở Tài chính)' },
  { key: 'report.source.inventory', group: 'Báo cáo · Nguồn dữ liệu', label: 'Dùng nguồn Kho (chỉ thấy phần được xem ở Kho & Tài sản)' },
  { key: 'report.source.crm', group: 'Báo cáo · Nguồn dữ liệu', label: 'Dùng nguồn CRM (chỉ thấy phần được xem ở CRM)' },
  { key: 'report.source.maintenance', group: 'Báo cáo · Nguồn dữ liệu', label: 'Dùng nguồn Bảo trì (chỉ thấy phần được xem ở Bảo trì)' },
  // Mail (ứng dụng lõi): webmail nối hộp thư của nhà cung cấp mail hosting. Quyền ở đây chỉ cho vào và dùng hộp thư CỦA MÌNH
  // (mật khẩu hộp thư do từng người nhập); không ai, kể cả quản trị, đọc được thư người khác. Không gán sẵn cho vai trò nào.
  { key: 'mail.use', group: 'Mail', label: 'Dùng Mail: nối hộp thư công ty của mình, đọc và gửi thư' },
  { key: 'mail.settings', group: 'Mail', label: 'Cấu hình máy chủ Mail của công ty (đã gồm dùng Mail; không đọc được thư người khác)' },
  // ERP Connect (kênh chat với khách hàng, đối tác): ứng dụng lõi, tenant phải được super admin bật tính năng `feature.connect`.
  { key: 'connect.inbox.view', group: 'Khách hàng · ERP Connect', label: 'Dùng Khách hàng: chat với khách mình phụ trách hoặc được giao, nhóm khách mình tham gia, bấm Xong khi xử lý xong' },
  { key: 'connect.inbox.manage', group: 'Khách hàng · ERP Connect', label: 'Quản lý cuộc trò chuyện với khách: đổi người phụ trách, đổi trạng thái mọi cuộc, gắn nhãn, ghi chú nội bộ, chặn khách, mẫu trả lời nhanh dùng chung (đã gồm dùng Khách hàng)' },
  { key: 'connect.inbox.shared', group: 'Khách hàng · ERP Connect', label: 'Chờ nhận: thấy và bấm Nhận khách chưa có người phụ trách (vào bằng QR công ty/link chung) (đã gồm dùng Khách hàng)' },
  { key: 'connect.invite.manage', group: 'Khách hàng · ERP Connect', label: 'Mời khách: nhập SĐT ở khung Chat để gửi link / QR mời một lần, rồi chat với khách mình mời ngay trong Chat; gửi lại link, link vào nhóm' },
  { key: 'connect.group.manage', group: 'Khách hàng · ERP Connect', label: 'Quản lý nhóm khách: tạo nhóm, thêm bớt nhân viên và khách (đã gồm dùng Khách hàng)' },
  { key: 'connect.customer.message', group: 'Khách hàng · ERP Connect', label: 'Nhắn riêng với khách ngoài phạm vi của mình khi tìm thấy ở ô tìm; người phụ trách được báo (đã gồm dùng Khách hàng)' },
  { key: 'connect.customer.view_all', group: 'Khách hàng · ERP Connect', label: 'Xem TẤT CẢ khách: kể cả khách riêng tư của người khác (chỉ cấp cho quản trị cấp cao; đã gồm dùng Khách hàng)' },
  // Thao tác tin nhắn (mẫu màn 7, 12): mẫu trả lời nhanh dùng chung ("/" trong khung chat), thu hồi quá thời hạn của công ty. Không kéo theo quyền xem khách.
  { key: 'connect.quick_reply.manage', group: 'Khách hàng · ERP Connect', label: 'Quản lý mẫu trả lời nhanh dùng chung của công ty (gõ / trong khung chat với khách); mẫu riêng thì ai chat với khách cũng tự tạo được' },
  { key: 'connect.message.recall_late', group: 'Khách hàng · ERP Connect', label: 'Thu hồi tin mình đã gửi khách kể cả khi quá thời hạn thu hồi của công ty (mặc định 15 phút)' },
  // Kiểm duyệt theo NĐ 147/2024 (gỡ nội dung, khoá tài khoản vi phạm): mỗi thao tác bắt nhập lý do và được ghi nhật ký kiểm duyệt.
  { key: 'connect.moderate', group: 'Khách hàng · ERP Connect', label: 'Kiểm duyệt khách: gỡ tin của khách, khoá / mở khoá tài khoản khách (bắt nhập lý do), xem nhật ký truy cập và nhật ký kiểm duyệt (đã gồm dùng Khách hàng)' },
  { key: 'connect.crm.link', group: 'Khách hàng · ERP Connect', label: 'Gắn khách với khách hàng CRM: chọn khách hàng, người liên hệ; cấp cho khách quyền xem đơn hàng / hoá đơn, phê duyệt chứng từ trong cổng khách' },
  { key: 'connect.promotion.send', group: 'Khách hàng · ERP Connect', label: 'Gửi thông báo chương trình khuyến mãi tới khách đã gắn CRM (tất cả, theo nhóm khách hàng hoặc chọn từng khách)' },
  { key: 'connect.work.create', group: 'Khách hàng · ERP Connect', label: 'Biến tin nhắn khách thành nghiệp vụ (công việc, dự án, hợp đồng, hoá đơn, sự cố, hỗ trợ) và xem Liên kết từ chat; còn cần quyền tạo ở phân hệ tương ứng' },
] as const;
export type TenantAction = (typeof TENANT_PERMISSION_ACTIONS)[number]['key'];
export interface TenantPermission {
  id: string;
  name: string;
  description: string;
  actionKeys: string[];
  roleIds: string[];
}
export interface TenantRole {
  id: string;
  key: string;
  name: string;
  description: string;
  isSystem: boolean;
  permissionIds: string[];
  moduleKeys: string[];
  userIds: string[];
}
/** Quyền hạn gán thẳng cho người dùng, ngoài vai trò. */
export interface TenantUserPermissionGrant {
  actionKey: string;
  grantedBy: string | null;
  grantedAt: string;
}
export interface TenantUserPermissionGrants {
  actionKeys: string[];
  grants: TenantUserPermissionGrant[];
}
/** Một dòng nhật ký đổi vai trò hoặc quyền bổ sung của người dùng. */
export interface TenantAuthorizationAuditEntry {
  id: string;
  /** `user.roles.replace` hoặc `user.permissions.replace`. */
  operation: string;
  actorId: string;
  /** Null khi người thao tác đã bị xoá. */
  actorName: string | null;
  createdAt: string;
  /** Trạng thái trước và sau, nguyên trạng jsonb: `{ roleIds }` hoặc `{ actionKeys }`. */
  before: unknown;
  after: unknown;
}
export interface TenantAuthorization {
  roles: string[];
  /** Tên hiển thị theo khóa vai trò (vai trò tự tạo có khóa `custom-<uuid>` nên không tự đọc được). */
  roleNames?: Record<string, string>;
  permissions: string[];
  moduleKeys: string[];
  authorizationRevision: string;
}
export function hasTenantAction(
  permissions: readonly string[],
  action: TenantAction,
): boolean {
  return permissions.includes('tenant.manage') || permissions.includes(action);
}

/** Khóa vai trò hệ thống của quản trị tenant. */
export const TENANT_ADMIN_ROLE = 'tenant-admin';

export function isTenantAdmin(roles: readonly string[] | undefined): boolean {
  return !!roles?.includes(TENANT_ADMIN_ROLE);
}

/**
 * Action quản lý kéo theo các action con. Đây là nguồn duy nhất cho luật "manage bao hàm quyền hẹp":
 * `expandTenantActions` (quyền hiệu lực) và `tenantActionHeld` (guard) cùng đọc bảng này.
 * Cố ý KHÔNG gồm `workspace.document.delete`: xóa tài liệu phải được cấp đích danh.
 */
export const TENANT_ACTION_IMPLIES: Readonly<Record<string, readonly string[]>> = {
  // Lịch biểu: xem mọi người gồm xem cấp dưới gồm xem lịch của mình; mọi quyền khác của Lịch biểu đều cần xem được.
  'core.calendar.view_all': ['core.calendar.view_team', 'core.calendar.read'],
  'core.calendar.view_team': ['core.calendar.read'],
  'core.calendar.create': ['core.calendar.read'],
  'core.calendar.room.book': ['core.calendar.read'],
  // Điều xe: đăng ký xe và khoá cũ `dispatch` (đã ngưng) chỉ gồm xem lịch; người duyệt, người điều chỉnh do Lịch biểu cấu hình (không phải quyền chung).
  // `settings` vẫn bao hàm `dispatch` để vai trò đang có không vỡ, nhưng `dispatch` không còn cấp quyền duyệt hay điều chỉnh xe.
  'core.calendar.fleet.request': ['core.calendar.read'],
  'core.calendar.fleet.dispatch': ['core.calendar.read'],
  'core.calendar.event.manage': ['core.calendar.read'],
  'core.calendar.settings': [
    'core.calendar.read',
    'core.calendar.fleet.dispatch',
    'core.calendar.fleet.request',
    'core.calendar.fleet.manage',
  ],
  'core.calendar.fleet.manage': ['core.calendar.read'],
  // Người dùng và Tổ chức: mọi quyền ghi đều cần xem được màn hình (menu và trang gác bằng quyền xem).
  'core.users.create': ['core.users.read'],
  'core.users.update': ['core.users.read', 'core.users.password.reset', 'core.users.status.manage'],
  'core.users.password.reset': ['core.users.read'],
  'core.users.status.manage': ['core.users.read'],
  'core.users.delete': ['core.users.read'],
  'core.organization.create': ['core.organization.read', 'core.organization.assign'],
  'core.organization.update': ['core.organization.read', 'core.organization.assign'],
  'core.organization.assign': ['core.organization.read'],
  'core.organization.delete': ['core.organization.read'],
  'inventory.document.reverse': ['inventory.read'],
  'inventory.material.delete': ['inventory.read'],
  'inventory.material.write': ['inventory.read'],
  'inventory.asset.write': ['inventory.read'],
  'inventory.cost.read': ['inventory.read'],
  // Sửa giá nhập, giá vốn gồm xem được chúng (người sửa phải thấy số mình sửa).
  'inventory.cost.write': ['inventory.read', 'inventory.cost.read'],
  // Quyền ghi và duyệt của Kho đều cần vào được Kho (Kho không có cổng `module.access`, guard hỏi `inventory.read`).
  'inventory.transaction.write': ['inventory.read'],
  'inventory.stocktake.create': ['inventory.read'],
  'inventory.stocktake.approve': ['inventory.read'],
  'inventory.document.approve': ['inventory.read'],
  'inventory.quality.write': ['inventory.read'],
  'inventory.manage': [
    'inventory.read',
    'inventory.material.write',
    'inventory.asset.write',
    'inventory.cost.read',
    'inventory.cost.write',
    'inventory.transaction.write',
    'inventory.stocktake.create',
    'inventory.stocktake.approve',
    'inventory.document.approve',
    'inventory.quality.write',
  ],
  'procedure.instance.read_all': ['procedure.access'],
  'procedure.instance.reverse': ['procedure.access'],
  'procedure.instance.delete': ['procedure.access'],
  'procedure.instance.read_sensitive': ['procedure.access'],
  'procedure.instance.create_on_behalf': ['procedure.access'],
  'maintenance.schedule.delete': ['maintenance.read'],
  'maintenance.occurrence.override': ['maintenance.read'],
  'maintenance.attachment.delete': ['maintenance.read'],
  'maintenance.occurrence.manage': ['maintenance.read'],
  'maintenance.manage': ['maintenance.read', 'maintenance.occurrence.manage'],
  'workspace.manage': [
    'workspace.read',
    'workspace.task.write',
    'workspace.document.write',
    'workspace.finance.read',
    'workspace.finance.write',
    'workspace.customer.write',
    'workspace.project.create',
    'workspace.report.export',
    'workspace.document.read',
  ],
  // Xem và thao tác mọi dự án (kể cả dự án mình không là thành viên): cần xem được module và ghi
  // công việc. Cố ý không gồm quyền tài liệu, `workspace.project.create` hay `workspace.manage`.
  'workspace.project.delete': ['workspace.read'],
  // Báo cáo riêng của tenant (Báo cáo Savina...) lấy mọi dự án, không bị thu hẹp theo vai trong dự án. Chỉ đọc: không cho sửa dự án.
  'workspace.report.all': ['workspace.read'],
  'workspace.work_item.reverse': ['workspace.read'],
  'workspace.work_item.delete': ['workspace.read'],
  'workspace.finance.read': ['workspace.read'],
  // Sửa tài chính dự án gồm xem. Các quyền ghi này đứng cùng `workspace.task.write` (guard vẫn đòi quyền ghi để gọi API
  // ghi), nên không kéo theo nó. Xoá khách hàng/hợp đồng (`workspace.customer.delete`) cố ý không do `workspace.manage`
  // kéo theo: cấp đích danh, như xoá tài liệu.
  'workspace.finance.write': ['workspace.read', 'workspace.finance.read'],
  'workspace.customer.write': ['workspace.read'],
  'workspace.report.export': ['workspace.read'],
  'workspace.customer.delete': ['workspace.read'],
  'workspace.project.create': ['workspace.read'],
  'workspace.document.read': ['workspace.read'],
  'workspace.document.write': ['workspace.read', 'workspace.document.read'],
  'workspace.document.delete': ['workspace.read', 'workspace.document.read'],
  'workspace.project.admin': ['workspace.read', 'workspace.task.write'],
  // Các quyền đảo, xoá, khoá sổ và xử lý phiếu nguồn phải được cấp riêng.
  // Cấu hình duyệt tiền tách riêng (gán quy trình duyệt, cho phép tự duyệt) nhưng người đang giữ quyền cấu hình cũ vẫn có.
  'finance.settings.manage': ['finance.settings.approval'],
  'finance.manage': FINANCE_PERMISSION_ACTIONS.map((a) => a.key as string).filter(
    (key) => key !== 'finance.manage',
  ),
  // Hệ dùng chung: ai ghi hay xoá tài liệu công ty cũng xem được kho. Như Workspace,
  // `shared.manage` không kéo theo quyền xoá hoặc chia sẻ.
  'shared.manage': ['shared.read', 'shared.document.write'],
  'shared.document.write': ['shared.read'],
  'shared.document.download': ['shared.read'],
  'shared.document.confidential': ['shared.read'],
  'shared.storage.configure': ['shared.read'],
  'shared.document.delete': ['shared.read'],
  'shared.folder.share': ['shared.read'],
  'shared.trash.purge': ['shared.read'],
  'shared.nas.delete': ['shared.read'],
  // Văn thư: mọi quyền đều cần vào được phân hệ. Quản trị gồm mọi việc của văn thư và cấu hình, nhưng không
  // biến người đó thành lãnh đạo nhận chỉ đạo: quyền chỉ đạo cấp đích danh.
  'correspondence.manage': [
    'correspondence.read',
    'correspondence.letter.read-all',
    'correspondence.letter.confidential',
    'correspondence.letter.register',
    'correspondence.outgoing.create',
    'correspondence.letter.publish',
    'correspondence.letter.archive',
    'correspondence.report.read',
    'correspondence.config',
    'correspondence.delegation.manage',
  ],
  'correspondence.letter.read-all': ['correspondence.read'],
  'correspondence.letter.confidential': ['correspondence.read', 'correspondence.letter.read-all'],
  'correspondence.letter.register': ['correspondence.read', 'correspondence.letter.read-all', 'correspondence.outgoing.create'],
  'correspondence.outgoing.create': ['correspondence.read'],
  'correspondence.letter.publish': ['correspondence.read', 'correspondence.letter.read-all'],
  'correspondence.letter.archive': ['correspondence.read', 'correspondence.letter.read-all'],
  'correspondence.letter.direct': ['correspondence.read'],
  'correspondence.letter.mention-confidential': ['correspondence.read'],
  'correspondence.letter.revoke': ['correspondence.read'],
  'correspondence.letter.delete': ['correspondence.read'],
  'correspondence.report.read': ['correspondence.read'],
  'correspondence.ledger.export': ['correspondence.read'],
  'correspondence.config': ['correspondence.read'],
  'correspondence.delegation.manage': ['correspondence.read'],
  // Mạng nội bộ: đăng bài hay kiểm duyệt cũng xem được bảng tin; kiểm duyệt gồm quyền đăng.
  'social.group.admin': ['social.read'],
  'social.manage': [
    'social.read',
    'social.post.write',
    'social.post.moderate',
    'social.directory.read',
    'social.topic.manage',
    'social.settings.manage',
  ],
  'social.topic.manage': ['social.read'],
  'social.settings.manage': ['social.read'],
  'social.directory.read': ['social.read'],
  'social.post.moderate': ['social.read', 'social.post.write'],
  'social.post.write': ['social.read'],
  // Bán hàng: mọi quyền nghiệp vụ đều cần xem được phân hệ. `crm.manage` là quản trị cấu hình,
  // cố ý không kéo theo quyền lập báo giá, đơn, hợp đồng hay thu tiền.
  // Tài liệu: quản trị bán hàng tải lên và mở khoá được; quyền xoá cấp đích danh (như Workspace, Hệ dùng chung).
  // Giá vốn, lợi nhuận, biên là thông tin nội bộ: chỉ quản trị bán hàng và người duyệt báo giá (cần thấy biên để duyệt) có sẵn;
  // người lập báo giá KHÔNG có (cấp riêng `crm.quote.cost.read`), nhưng vẫn lập, sửa, gửi duyệt và in báo giá bình thường.
  'crm.manage': ['crm.read', 'crm.read.all', 'crm.receivable.read', 'crm.document.internal.read', 'crm.document.write', 'crm.quote.cost.read'],
  'crm.read.all': ['crm.read'],
  'crm.opportunity.write': ['crm.read'],
  'crm.quote.delete': ['crm.read'],
  'crm.quote.write': ['crm.read'],
  // Người duyệt thấy giá vốn, biên để quyết định: giữ bao hàm để người đang giữ quyền duyệt không mất. Quyền duyệt chỉ cấp cho người được tin cậy.
  'crm.quote.approve': ['crm.read', 'crm.quote.cost.read'],
  'crm.quote.cost.read': ['crm.read'],
  'crm.order.cancel.returned': ['crm.read'],
  'crm.order.close': ['crm.read'],
  'crm.order.write': ['crm.read'],
  'crm.contract.write': ['crm.read'],
  'crm.receivable.read': ['crm.read'],
  'crm.receivable.write': ['crm.read', 'crm.receivable.read'],
  'crm.customer.credit.write': ['crm.read'],
  'crm.order.credit.approve': ['crm.read'],
  'crm.receivable.adjustment.approve': ['crm.read', 'crm.receivable.read'],
  'crm.warranty.write': ['crm.read'],
  'crm.report.read': ['crm.read'],
  'crm.document.internal.read': ['crm.read'],
  'crm.document.write': ['crm.read', 'crm.document.internal.read'],
  'crm.document.delete': ['crm.read'],
  'crm.approval_flow.read': ['crm.read'],
  'crm.approval_flow.write': ['crm.read', 'crm.approval_flow.read'],
  'crm.approval_flow.activate': ['crm.read', 'crm.approval_flow.read'],
  'crm.approval_flow.delete': ['crm.read', 'crm.approval_flow.read'],
  // Báo cáo: tạo, chia sẻ, xuất đều cần vào được phân hệ; quản lý gồm các quyền thao tác báo cáo nhưng KHÔNG gồm nguồn
  // dữ liệu (nguồn cấp riêng theo từng phân hệ gốc).
  'report.create': ['report.access'],
  'report.share': ['report.access'],
  'report.export': ['report.access'],
  'report.manage': ['report.access', 'report.create', 'report.share', 'report.export'],
  'mail.settings': ['mail.use'],
  // ERP Connect: quản lý hội thoại, quản lý nhóm đều cần xem được hộp thư khách; mời khách đứng riêng.
  // Quản lý hội thoại với khách gồm quản lý mẫu trả lời nhanh dùng chung (mẫu chung là việc của người quản lý hộp thư).
  'connect.inbox.manage': ['connect.inbox.view', 'connect.quick_reply.manage'],
  'connect.group.manage': ['connect.inbox.view'],
  'connect.customer.view_all': ['connect.inbox.view'],
  'connect.customer.message': ['connect.inbox.view'],
  'connect.inbox.shared': ['connect.inbox.view'],
  'connect.moderate': ['connect.inbox.view'],
  'report.source.hrm': ['report.access'],
  'report.source.workspace': ['report.access'],
  'report.source.finance': ['report.access'],
  'report.source.inventory': ['report.access'],
  'report.source.crm': ['report.access'],
  'report.source.maintenance': ['report.access'],
};

/** Người giữ `held` có `action` không, kể cả khi được bao hàm bởi một action quản lý. */
export function tenantActionHeld(
  held: readonly string[],
  action: string,
): boolean {
  if (held.includes(action)) return true;
  return Object.entries(TENANT_ACTION_IMPLIES).some(
    ([manager, implied]) => held.includes(manager) && implied.includes(action),
  );
}

/**
 * Các khoá mà việc giữ MỘT trong số đó là đủ để có `action`: chính nó và mọi action quản lý bao hàm nó.
 * Dùng khi phải kiểm thẳng trên bảng gán quyền thô (chưa bung `TENANT_ACTION_IMPLIES`), ví dụ trong giao dịch ghi.
 */
export function tenantActionAcceptors(action: string): string[] {
  return [
    action,
    ...Object.entries(TENANT_ACTION_IMPLIES)
      .filter(([, implied]) => implied.includes(action))
      .map(([manager]) => manager),
  ];
}

/**
 * Tiền tố action của từng module. Quyền của module = action có tiền tố đó, nên thêm action mới
 * vào TENANT_PERMISSION_ACTIONS là đủ, không phải sửa danh sách thứ hai.
 */
const MODULE_ACTION_PREFIX: Readonly<Record<string, string>> = {
  hrm: 'hrm',
  'procedure-engine': 'procedure',
  maintenance: 'maintenance',
  inventory: 'inventory',
  workspace: 'workspace',
  finance: 'finance',
  shared: 'shared',
  social: 'social',
  crm: 'crm',
  correspondence: 'correspondence',
};
/** Module nhận probe `module.access`: chỉ cần được vào module, không đòi action cụ thể. */
const MODULES_WITH_ADMISSION_PROBE = new Set([
  'assistant',
  'finance',
  'hrm',
  'procedure-engine',
  'social',
  'workspace',
]);

/** Các permission mà một module chấp nhận trong quyết định truy cập. */
export function tenantModulePermissions(moduleKey: string): string[] {
  const prefix = MODULE_ACTION_PREFIX[moduleKey];
  return [
    ...(MODULES_WITH_ADMISSION_PROBE.has(moduleKey) ? ['module.access'] : []),
    ...(prefix
      ? TENANT_PERMISSION_ACTIONS.map((a) => a.key as string).filter((key) =>
          key.startsWith(`${prefix}.`),
        )
      : []),
  ];
}

/**
 * Quyền vào module suy ra từ action: có bất kỳ action nào của module là vào được module đó.
 * Tenant có được dùng module hay không do gói (entitlement) quyết định, kiểm ở nơi khác.
 */
export function tenantModulesForActions(actions: readonly string[]): string[] {
  return Object.entries(MODULE_ACTION_PREFIX)
    .filter(([, prefix]) => actions.some((a) => a.startsWith(`${prefix}.`)))
    .map(([moduleKey]) => moduleKey);
}

/**
 * Quyền lương KHÔNG kéo theo xem bảng lương toàn công ty: cấu hình, chính sách và quyền xem theo đơn vị.
 * Mọi `hrm.payroll.*` khác vẫn kéo theo `hrm.payroll.read` như trước.
 */
const PAYROLL_ACTIONS_WITHOUT_FULL_READ: ReadonlySet<string> = new Set([
  'hrm.payroll.configure',
  'hrm.payroll.read.unit',
  'hrm.payroll.policy.read',
  'hrm.payroll.policy.manage',
]);

/** Management includes operational rights, never module admission. */
export function expandTenantActions(actions: readonly string[]): string[] {
  const effective = new Set(actions);
  for (const [manager, implied] of Object.entries(TENANT_ACTION_IMPLIES))
    if (effective.has(manager)) for (const key of implied) effective.add(key);
  if (effective.has('hrm.manage'))
    for (const item of HRM_PERMISSION_ACTIONS) effective.add(item.key);
  for (const action of [...effective]) {
    if (!action.startsWith('hrm.')) continue;
    effective.add('hrm.read');
    if (action.startsWith('hrm.self.')) effective.add('hrm.self.read');
    const reads: Record<string, string[]> = {
      'hrm.employee.read': ['hrm.employee.read.unit'],
      'hrm.employee.deactivate': ['hrm.employee.read', 'hrm.employee.read.unit'],
      'hrm.employee.export': ['hrm.employee.read.unit'],
      'hrm.contract.read': ['hrm.employee.read.unit'],
      'hrm.contract.manage': ['hrm.contract.read', 'hrm.employee.read', 'hrm.employee.read.unit'],
      'hrm.employee.manage': ['hrm.employee.read', 'hrm.employee.sensitive', 'hrm.insurance.read'],
      // Số sổ BHXH vốn nằm trong nhóm dữ liệu nhạy cảm: ai xem được dữ liệu nhạy cảm thì xem được thông tin bảo hiểm.
      'hrm.employee.sensitive': ['hrm.employee.read', 'hrm.insurance.read'],
      'hrm.employee.link-account': ['hrm.employee.read'],
      'hrm.custody.manage': ['hrm.employee.read'],
      'hrm.appointment.read': ['hrm.appointment.read.unit'],
      'hrm.appointment.manage': ['hrm.appointment.read', 'hrm.appointment.read.unit', 'hrm.employee.read'],
      'hrm.appointment.approve': ['hrm.appointment.read', 'hrm.appointment.read.unit', 'hrm.employee.read'],
      'hrm.secondment.manage': ['hrm.employee.read'],
      'hrm.shift.manage': ['hrm.shift.read'],
      'hrm.schedule.manage': ['hrm.schedule.read'],
      'hrm.schedule.bulk': ['hrm.schedule.manage', 'hrm.schedule.read'],
      'hrm.schedule.calendar': ['hrm.schedule.read'],
      'hrm.fleet.manage': ['hrm.fleet.read'],
      // Quyền duyệt chỉ cho xử lý đơn thuộc phạm vi của người duyệt; KHÔNG kéo theo quyền đọc toàn tenant
      // (hrm.request.read, hrm.attendance.read, hrm.leave.read): những quyền đó phải được cấp riêng.
      'hrm.request.approve.all': ['hrm.request.approve'],
      // Sửa đơn đã duyệt của mọi nhân viên (nhân sự, quản trị): phải xem được đơn để sửa. Người duyệt KHÔNG cần quyền này để sửa
      // đơn mình có thẩm quyền duyệt (quản lý trực tiếp, người duyệt song song, người đã duyệt); máy chủ kiểm tra theo cấu hình duyệt.
      'hrm.request.edit_approved': ['hrm.request.read'],
      'hrm.attendance.read': ['hrm.attendance.read.unit'],
      'hrm.attendance.export': ['hrm.attendance.read.unit'],
      'hrm.attendance.import': ['hrm.attendance.read'],
      'hrm.attendance.adjust': ['hrm.attendance.read'],
      'hrm.timesheet.read': ['hrm.timesheet.read.unit'],
      'hrm.leave.manage': ['hrm.leave.read'],
      'hrm.comp_off.convert': ['hrm.comp_off.view'],
      'hrm.comp_off.adjust': ['hrm.comp_off.view'],
      'hrm.overtime.classify': ['hrm.comp_off.view'],
      'hrm.policy.manage': ['hrm.policy.view'],
      'hrm.advance.disburse': ['hrm.advance.read'],
      'hrm.salary.read': ['hrm.salary.read.unit'],
      'hrm.salary.export': ['hrm.salary.read.unit'],
      'hrm.salary.manage': ['hrm.salary.read', 'hrm.salary.read.unit', 'hrm.insurance.read'],
      'hrm.career.read': ['hrm.career.read.unit'],
      'hrm.payroll.policy.manage': ['hrm.payroll.policy.read'],
      'hrm.payroll.configure': ['hrm.payroll.policy.read'],
      'hrm.dependent.manage': ['hrm.dependent.read'],
    };
    for (const read of reads[action] || []) effective.add(read);
    if (action.startsWith('hrm.timesheet.'))
      effective.add('hrm.timesheet.read');
    if (action === 'hrm.payroll.calculate') effective.add('hrm.timesheet.read');
    if (action.startsWith('hrm.payroll.') && !PAYROLL_ACTIONS_WITHOUT_FULL_READ.has(action))
      effective.add('hrm.payroll.read');
  }
  // Bậc hai: quyền suy ra ở vòng trên kéo theo quyền xem hẹp hơn (giữ hành vi cũ: ai xem được hồ sơ hoặc quyết định
  // nhân sự thì xem được quá trình công tác ở cùng phạm vi).
  if (effective.has('hrm.employee.read') || effective.has('hrm.appointment.read')) effective.add('hrm.career.read');
  if (effective.has('hrm.career.read') || effective.has('hrm.appointment.read.unit'))
    effective.add('hrm.career.read.unit');
  if (effective.has('hrm.payroll.read')) effective.add('hrm.payroll.read.unit');
  return [...effective];
}
