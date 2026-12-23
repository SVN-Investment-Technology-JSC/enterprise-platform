/**
 * Các mục con (trang, tab) của từng phân hệ, để ô "Tìm nhanh" của Tenant Portal tìm và nhảy thẳng tới đó, không chỉ tới trang
 * chủ phân hệ.
 *
 * Mỗi phân hệ là một ứng dụng web riêng nên Portal không đọc được menu của nó lúc chạy; danh sách nằm ở đây, khoá theo `key`
 * trong danh mục phân hệ. Khi thêm hay đổi tên một mục menu của phân hệ thì sửa ở đây cùng lúc. Với HRM, Tài chính và Kinh
 * doanh, bản kiểm thử ở chính gói đó (`module-sections.*.spec`) so với menu thật để lệch là báo đỏ.
 *
 * - `path` nối vào `launchUrl` của phân hệ: `#id` cho phân hệ điều hướng bằng hash, `/đường-dẫn[?view=…]` cho phân hệ điều hướng
 *   bằng đường dẫn; `/` là trang chủ của phân hệ.
 * - `anyOf`: chỉ hiện cho người có BẤT KỲ quyền nào trong danh sách (cùng luật với menu của phân hệ). Không khai thì mọi người
 *   vào được phân hệ đều thấy; phân hệ tự chặn khi mở nếu người đó thiếu quyền chi tiết (vai trò theo từng thao tác).
 * - Mục chỉ hiện với một số người dùng theo trạng thái cấu hình của phân hệ (Kho NAS, Dung lượng, Theo dõi đôn đốc...) không
 *   đưa vào đây vì Portal không biết người đó có thấy hay không.
 */
export interface ModuleSection {
  readonly label: string;
  /** Nhóm hay trang cha trong menu phân hệ, hiện mờ bên phải và cũng được dùng để tìm. */
  readonly hint?: string;
  readonly path: string;
  readonly anyOf?: readonly string[];
}

const hash = (id: string, label: string, hint?: string): ModuleSection => ({ label, hint, path: `#${id}` });

export const MODULE_SECTIONS: Readonly<Record<string, readonly ModuleSection[]>> = {
  workspace: [
    hash('my-work', 'Công việc của tôi', 'Công việc'),
    hash('tasks', 'Công việc khác', 'Công việc'),
    hash('projects', 'Dự án', 'Công việc'),
    hash('documents', 'Tài liệu', 'Công việc'),
    hash('reports', 'Báo cáo', 'Công việc'),
    hash('customers', 'Khách hàng', 'Công việc'),
    hash('settings', 'Cài đặt'),
  ],
  hrm: [
    { label: 'Bàn làm việc', hint: 'Tổng quan', path: '/', anyOf: ['hrm.self.read', 'hrm.dashboard.read'] },
    { label: 'Giám sát chấm công', hint: 'Tổng quan', path: '/attendance-monitor', anyOf: ['hrm.attendance.read', 'hrm.timesheet.read', 'hrm.request.approve', 'hrm.attendance.read.unit'] },
    { label: 'Đơn từ cần xử lý', hint: 'Tổng quan', path: '/approvals', anyOf: ['hrm.request.approve', 'hrm.request.approve.all', 'hrm.request.read', 'hrm.request.manage', 'hrm.advance.read'] },
    { label: 'Công của tôi', hint: 'Cá nhân', path: '/my-work', anyOf: ['hrm.self.read', 'hrm.self.leave'] },
    { label: 'Bảng công', hint: 'Công của tôi', path: '/my-work?view=timesheet', anyOf: ['hrm.self.read'] },
    { label: 'Phép của tôi', hint: 'Công của tôi', path: '/my-work?view=leave', anyOf: ['hrm.self.leave'] },
    { label: 'Đơn từ của tôi', hint: 'Cá nhân', path: '/requests', anyOf: ['hrm.self.read'] },
    { label: 'Hồ sơ và lương', hint: 'Cá nhân', path: '/profile', anyOf: ['hrm.self.read', 'hrm.self.salary', 'hrm.self.payslip'] },
    { label: 'Hồ sơ', hint: 'Hồ sơ và lương', path: '/profile?view=profile', anyOf: ['hrm.self.read'] },
    { label: 'Mức lương', hint: 'Hồ sơ và lương', path: '/profile?view=salary', anyOf: ['hrm.self.salary'] },
    { label: 'Phiếu lương', hint: 'Hồ sơ và lương', path: '/profile?view=payslips', anyOf: ['hrm.self.payslip'] },
    { label: 'Lộ trình thăng tiến', hint: 'Hồ sơ và lương', path: '/profile?view=career', anyOf: ['hrm.self.read'] },
    { label: 'Nhân sự', hint: 'Quản lý', path: '/employees', anyOf: ['hrm.employee.read', 'hrm.appointment.read', 'hrm.appointment.read.unit', 'hrm.salary.read', 'hrm.salary.read.unit', 'hrm.salary.manage'] },
    { label: 'Nhân viên', hint: 'Nhân sự', path: '/employees?view=employees', anyOf: ['hrm.employee.read'] },
    { label: 'Quyết định nhân sự', hint: 'Nhân sự', path: '/employees?view=decisions', anyOf: ['hrm.appointment.read', 'hrm.appointment.read.unit'] },
    { label: 'Mức lương', hint: 'Nhân sự', path: '/employees?view=salaries', anyOf: ['hrm.salary.read', 'hrm.salary.read.unit', 'hrm.salary.manage'] },
    { label: 'Điều động', hint: 'Quản lý', path: '/secondments', anyOf: ['hrm.secondment.manage'] },
    { label: 'Bảng công', hint: 'Quản lý', path: '/timekeeping', anyOf: ['hrm.timesheet.read', 'hrm.attendance.read'] },
    { label: 'Bảng công tháng', hint: 'Bảng công', path: '/timekeeping?view=timesheets', anyOf: ['hrm.timesheet.read'] },
    { label: 'Dữ liệu chấm công', hint: 'Bảng công', path: '/timekeeping?view=data', anyOf: ['hrm.attendance.read'] },
    { label: 'Phép năm', hint: 'Quản lý', path: '/leave', anyOf: ['hrm.leave.read', 'hrm.comp_off.view'] },
    { label: 'Quỹ phép năm', hint: 'Phép năm', path: '/leave?view=balances', anyOf: ['hrm.leave.read'] },
    { label: 'Quỹ nghỉ bù', hint: 'Phép năm', path: '/leave?view=comp-off', anyOf: ['hrm.comp_off.view'] },
    { label: 'Lịch sử điều chỉnh phép', hint: 'Phép năm', path: '/leave?view=adjustments', anyOf: ['hrm.leave.read', 'hrm.comp_off.view'] },
    { label: 'Tiền lương', hint: 'Quản lý', path: '/payroll', anyOf: ['hrm.payroll.read', 'hrm.payroll.read.unit', 'hrm.payroll.calculate', 'hrm.payroll.input', 'hrm.payroll.submit', 'hrm.payroll.approve', 'hrm.payroll.finalize', 'hrm.payroll.publish', 'hrm.payroll.pay', 'hrm.payroll.export', 'hrm.advance.read', 'hrm.advance.disburse', 'hrm.payroll.configure', 'hrm.payroll.policy.read', 'hrm.payroll.policy.manage', 'hrm.payroll.payslip.reply'] },
    { label: 'Bảng lương', hint: 'Tiền lương', path: '/payroll?view=runs', anyOf: ['hrm.payroll.read', 'hrm.payroll.read.unit', 'hrm.payroll.calculate', 'hrm.payroll.input', 'hrm.payroll.submit', 'hrm.payroll.approve', 'hrm.payroll.finalize', 'hrm.payroll.publish', 'hrm.payroll.pay', 'hrm.payroll.export'] },
    { label: 'Chính sách lương', hint: 'Tiền lương', path: '/payroll?view=policies', anyOf: ['hrm.payroll.policy.read', 'hrm.payroll.policy.manage'] },
    { label: 'Tạm ứng', hint: 'Tiền lương', path: '/payroll?view=advances', anyOf: ['hrm.advance.read', 'hrm.advance.disburse'] },
    { label: 'Trao đổi phiếu lương', hint: 'Tiền lương', path: '/payroll?view=payslip-feedback', anyOf: ['hrm.payroll.payslip.reply'] },
    { label: 'Thiết lập lương', hint: 'Tiền lương', path: '/payroll?view=setup', anyOf: ['hrm.payroll.configure'] },
    { label: 'Báo cáo', hint: 'Quản lý', path: '/reports', anyOf: ['hrm.report.view'] },
    { label: 'Tổng hợp đơn từ', hint: 'Báo cáo', path: '/reports?view=requests', anyOf: ['hrm.report.view'] },
    { label: 'Nghỉ phép đã sử dụng', hint: 'Báo cáo', path: '/reports?view=leave-usage', anyOf: ['hrm.report.view'] },
    { label: 'Đơn nghỉ phép', hint: 'Báo cáo', path: '/reports?view=leave', anyOf: ['hrm.report.view'] },
    { label: 'Làm thêm giờ', hint: 'Báo cáo', path: '/reports?view=overtime', anyOf: ['hrm.report.view'] },
    { label: 'Công tác', hint: 'Báo cáo', path: '/reports?view=business-trips', anyOf: ['hrm.report.view'] },
    { label: 'Bảng chấm công', hint: 'Báo cáo', path: '/reports?view=timesheet', anyOf: ['hrm.report.view'] },
    { label: 'Cấu hình', hint: 'Hệ thống', path: '/settings', anyOf: ['hrm.leave.manage', 'hrm.policy.view', 'hrm.policy.manage', 'hrm.time.configure', 'hrm.schedule.read', 'hrm.shift.read', 'hrm.shift.manage', 'hrm.request.proxy.configure', 'hrm.automation.manage', 'hrm.integration.manage', 'hrm.audit.read', 'hrm.manage'] },
    { label: 'Chính sách phép năm', hint: 'Cấu hình', path: '/settings?view=leave', anyOf: ['hrm.leave.manage'] },
    { label: 'Làm thêm và nghỉ bù', hint: 'Cấu hình', path: '/settings?view=overtime-comp', anyOf: ['hrm.policy.view', 'hrm.policy.manage'] },
    { label: 'Chấm công', hint: 'Cấu hình', path: '/settings?view=time', anyOf: ['hrm.time.configure'] },
    { label: 'Phân ca', hint: 'Cấu hình', path: '/settings?view=schedules', anyOf: ['hrm.schedule.read'] },
    { label: 'Danh mục ca', hint: 'Cấu hình', path: '/settings?view=shifts', anyOf: ['hrm.shift.read', 'hrm.shift.manage'] },
    { label: 'Công chuẩn', hint: 'Cấu hình', path: '/settings?view=standard-work', anyOf: ['hrm.time.configure'] },
    { label: 'Chấm công tự động', hint: 'Cấu hình', path: '/settings?view=auto-attendance', anyOf: ['hrm.time.configure'] },
    { label: 'Loại đơn và lý do', hint: 'Cấu hình', path: '/settings?view=request-reasons', anyOf: ['hrm.leave.manage'] },
    { label: 'Hạn mức đơn', hint: 'Cấu hình', path: '/settings?view=request-quota', anyOf: ['hrm.leave.manage'] },
    { label: 'Quy tắc thời gian đơn', hint: 'Cấu hình', path: '/settings?view=request-time-rules', anyOf: ['hrm.leave.manage'] },
    { label: 'Tạo đơn hộ', hint: 'Cấu hình', path: '/settings?view=request-proxy', anyOf: ['hrm.request.proxy.configure'] },
    { label: 'Duyệt đơn', hint: 'Cấu hình', path: '/settings?view=approval', anyOf: ['hrm.automation.manage'] },
    { label: 'Vận hành và tích hợp', hint: 'Cấu hình', path: '/settings?view=operations', anyOf: ['hrm.automation.manage', 'hrm.integration.manage', 'hrm.audit.read'] },
    { label: 'Quyền và vai trò', hint: 'Cấu hình', path: '/settings?view=permissions', anyOf: ['hrm.manage'] },
  ],
  finance: [
    { label: 'Dashboard', path: '/' },
    { label: 'Phiếu thu', path: '/receipts' },
    { label: 'Phiếu chi', path: '/payments' },
    { label: 'Chuyển tiền', path: '/transfers' },
    { label: 'Tài khoản', path: '/accounts' },
    { label: 'Báo cáo', path: '/reports' },
    { label: 'Tùy chỉnh', path: '/settings' },
  ],
  crm: [
    hash('customers', 'Khách hàng', 'Quản lý khách hàng'),
    hash('leads', 'Lead', 'Quản lý khách hàng'),
    hash('activities', 'Hoạt động chăm sóc', 'Quản lý khách hàng'),
    hash('overview', 'Tổng quan', 'Bán hàng'),
    hash('tasks', 'Việc cần xử lý', 'Bán hàng'),
    hash('opportunities', 'Dự án bán hàng', 'Bán hàng'),
    hash('quotes', 'Báo giá', 'Bán hàng'),
    hash('contracts', 'Hợp đồng', 'Giao dịch'),
    hash('orders', 'Đơn bán', 'Giao dịch'),
    hash('receivables', 'Công nợ', 'Giao dịch'),
    hash('warranty', 'Bảo hành', 'Sau bán'),
    hash('reports', 'Báo cáo', 'Sau bán'),
    hash('settings', 'Cấu hình', 'Quản trị'),
  ],
  correspondence: [
    hash('overview', 'Tổng quan', 'Văn thư'),
    hash('mine', 'Cần tôi xử lý', 'Văn thư'),
    hash('incoming', 'Công văn đến', 'Sổ công văn'),
    hash('outgoing', 'Công văn đi', 'Sổ công văn'),
    hash('archive', 'Kho lưu trữ', 'Sổ công văn'),
    hash('settings', 'Cấu hình'),
  ],
  inventory: [
    hash('dashboard', 'Tổng quan'),
    hash('stock', 'Kho hàng', 'Vận hành'),
    hash('assets', 'Cây tài sản', 'Vận hành'),
    hash('custody', 'Tài sản', 'Vận hành'),
    hash('reports', 'Báo cáo kho', 'Báo cáo'),
    hash('settings', 'Cài đặt', 'Quản trị'),
  ],
  maintenance: [
    hash('dashboard', 'Tổng quan'),
    hash('matrix', 'Ma trận bảo trì', 'Vận hành'),
    hash('schedules', 'Lịch bảo trì', 'Vận hành'),
    hash('occurrences', 'Phiếu phát sinh', 'Vận hành'),
    hash('history', 'Lịch sử', 'Vận hành'),
    hash('settings', 'Cài đặt', 'Quản trị'),
  ],
  'procedure-engine': [
    hash('workspace', 'Hồ sơ xử lý', 'Người dùng'),
    hash('raci', 'Ma trận RCSI', 'Thiết kế'),
    hash('settings', 'Cài đặt', 'Quản trị'),
  ],
  // Khách hàng (SVN Connect), ứng dụng lõi mở /customers (một màn: Của tôi / Chờ nhận / Tất cả / Đã xong): `?view=` chọn tab hoặc mở hộp thoại (xem `CustomerInbox`).
  connect: [
    { label: 'Khách của tôi', hint: 'Khách hàng', path: '/', anyOf: ['connect.inbox.view'] },
    { label: 'Khách chờ nhận', hint: 'Khách hàng · QR công ty, link chung', path: '/?view=waiting', anyOf: ['connect.inbox.shared', 'connect.inbox.manage', 'connect.customer.view_all'] },
    { label: 'Mời khách', hint: 'Nhập SĐT → link/QR 1 lần, gửi qua Zalo; khách vào hiện trong Chat', path: '/?view=invite', anyOf: ['connect.invite.manage'] },
    { label: 'Cài đặt Khách hàng', hint: 'QR công ty, tin chào tự động, thời hạn thu hồi tin, dự án nhận việc, từ khoá gợi ý, khách mời đồng nghiệp, khách tạo nhóm, sự kiện nhóm', path: '/?view=settings', anyOf: ['tenant.manage'] },
    { label: 'Mẫu trả lời nhanh', hint: 'Khách hàng · gõ / trong khung chat để chèn mẫu', path: '/?view=quick-replies', anyOf: ['connect.inbox.view', 'connect.invite.manage'] },
    { label: 'Tin nhắn đã lưu', hint: 'Khách hàng · tin đã lưu khi nhấn giữ tin nhắn', path: '/?view=saved', anyOf: ['connect.inbox.view', 'connect.invite.manage'] },
    // Connect ↔ CRM (W4): thông báo chương trình khuyến mãi tới khách đã gắn CRM (thẻ 🎁 ở kênh chính + thông báo đẩy).
    { label: 'Thông báo khuyến mãi', hint: 'Khách hàng · gửi chương trình khuyến mãi cho khách đã gắn CRM', path: '/?view=promotions', anyOf: ['connect.promotion.send'] },
    { label: 'Liên kết từ chat', hint: 'Khách hàng · công việc, dự án, hợp đồng, hoá đơn, sự cố, hỗ trợ tạo từ tin nhắn', path: '/?view=links', anyOf: ['connect.work.create'] },
  ],
  shared: [
    hash('library', 'Tài liệu công ty', 'Tài liệu'),
    // Mục Google Drive của tôi chỉ hiện với công ty đã bật tính năng; công ty tắt thì mở ra trang Tài liệu công ty.
    hash('google-drive', 'Google Drive của tôi', 'Tài liệu · Google Drive'),
    hash('google-drive/add', 'Thêm lối tắt Drive', 'Google Drive của tôi'),
    hash('google-drive/connect', 'Kết nối Google Drive', 'Google Drive của tôi'),
  ],
  social: [
    { label: 'Bảng tin', path: '/' },
    { label: 'Tường công ty', path: '/wall' },
    { label: 'Thông báo công ty', hint: 'Tường công ty', path: '/wall/announcements' },
    { label: 'Nhóm', path: '/groups' },
    { label: 'Đã lưu', path: '/saved' },
    { label: 'Bài hẹn giờ', path: '/scheduled' },
    { label: 'Sinh nhật', path: '/birthday' },
    { label: 'Danh bạ', hint: 'Thông tin liên hệ, số điện thoại nhân viên', path: '/directory' },
  ],
};

/** Các mục con của một phân hệ (rỗng nếu chưa khai báo). */
export function moduleSectionsOf(moduleKey: string): readonly ModuleSection[] {
  return MODULE_SECTIONS[moduleKey] ?? [];
}

/** Đường mở của một mục: nối `path` vào `launchUrl` của phân hệ (`/` là trang chủ phân hệ). */
export function moduleSectionUrl(launchUrl: string, section: Pick<ModuleSection, 'path'>): string {
  return section.path === '/' ? launchUrl : `${launchUrl}${section.path}`;
}

/** Mục này người dùng có thấy không: không đòi quyền thì thấy; đòi thì cần bất kỳ quyền nào trong danh sách. */
export function moduleSectionAllowed(
  section: Pick<ModuleSection, 'anyOf'>,
  held: readonly string[],
  canManage = false,
): boolean {
  if (!section.anyOf || section.anyOf.length === 0) return true;
  return canManage || section.anyOf.some((action) => held.includes(action));
}
