import type { HrmAction } from '@enterprise-platform/contracts-identity';

export interface HrmHubTabMeta {
  /** Giá trị của `?view=` trên URL. Tab đầu tiên được phép là tab mặc định. */
  id: string;
  label: string;
  /** Có BẤT KỲ quyền nào trong danh sách thì thấy tab. */
  permissions: readonly HrmAction[];
}

/**
 * Các trang gộp nhiều chức năng thành tab. Đây là nguồn duy nhất cho nhãn và quyền của từng tab:
 * `hrmPagePermissions` lấy hợp quyền của các tab, `hrm-hubs.tsx` gắn màn hình vào đúng `id`.
 */
export const HRM_HUBS = {
  '/my-work': [
    { id: 'timesheet', label: 'Bảng công', permissions: ['hrm.self.read'] },
    { id: 'leave', label: 'Phép của tôi', permissions: ['hrm.self.leave'] },
  ],
  '/profile': [
    { id: 'profile', label: 'Hồ sơ', permissions: ['hrm.self.read'] },
    { id: 'salary', label: 'Mức lương', permissions: ['hrm.self.salary'] },
    { id: 'payslips', label: 'Phiếu lương', permissions: ['hrm.self.payslip'] },
    { id: 'career', label: 'Lộ trình thăng tiến', permissions: ['hrm.self.read'] },
  ],
  '/employees': [
    { id: 'employees', label: 'Nhân viên', permissions: ['hrm.employee.read'] },
    { id: 'decisions', label: 'Quyết định nhân sự', permissions: ['hrm.appointment.read', 'hrm.appointment.read.unit'] },
  ],
  '/leave': [
    { id: 'balances', label: 'Quỹ phép năm', permissions: ['hrm.leave.read'] },
    { id: 'comp-off', label: 'Quỹ nghỉ bù', permissions: ['hrm.comp_off.view'] },
    { id: 'adjustments', label: 'Lịch sử điều chỉnh', permissions: ['hrm.leave.read', 'hrm.comp_off.view'] },
  ],
  '/timekeeping': [
    { id: 'timesheets', label: 'Bảng công', permissions: ['hrm.timesheet.read'] },
    { id: 'data', label: 'Dữ liệu chấm công', permissions: ['hrm.attendance.read'] },
  ],
  '/reports': [
    { id: 'requests', label: 'Tổng hợp đơn từ', permissions: ['hrm.report.view'] },
    { id: 'leave-usage', label: 'Nghỉ phép đã sử dụng', permissions: ['hrm.report.view'] },
    { id: 'leave', label: 'Đơn nghỉ phép', permissions: ['hrm.report.view'] },
    { id: 'overtime', label: 'Làm thêm giờ', permissions: ['hrm.report.view'] },
    { id: 'business-trips', label: 'Công tác', permissions: ['hrm.report.view'] },
    { id: 'timesheet', label: 'Bảng chấm công', permissions: ['hrm.report.view'] },
  ],
  /**
   * Tiền lương: mọi thứ về lương ở một chỗ. Bảng lương (kỳ, tính, chốt, phát hành, chi trả), mức lương từng nhân viên theo thời
   * gian, tạm ứng và phần thiết lập một lần (ngạch bậc, công tác phí, hệ số tăng ca, tách nhiệm vụ, công thức nâng cao).
   */
  '/payroll': [
    {
      id: 'runs',
      label: 'Bảng lương',
      permissions: [
        'hrm.payroll.read',
        'hrm.payroll.read.unit',
        'hrm.payroll.calculate',
        'hrm.payroll.input',
        'hrm.payroll.submit',
        'hrm.payroll.approve',
        'hrm.payroll.finalize',
        'hrm.payroll.publish',
        'hrm.payroll.pay',
        'hrm.payroll.export',
      ],
    },
    { id: 'salaries', label: 'Mức lương nhân viên', permissions: ['hrm.salary.read', 'hrm.salary.read.unit', 'hrm.salary.manage'] },
    { id: 'policies', label: 'Chính sách lương', permissions: ['hrm.payroll.policy.read', 'hrm.payroll.policy.manage'] },
    { id: 'advances', label: 'Tạm ứng', permissions: ['hrm.advance.read', 'hrm.advance.disburse'] },
    // hrm.salary.read: chỉ thấy mục "Ngạch bậc lương" ở chế độ xem (các mục khác vẫn theo quyền riêng của mục).
    { id: 'setup', label: 'Thiết lập', permissions: ['hrm.payroll.configure', 'hrm.salary.manage', 'hrm.salary.read'] },
  ],

  '/settings': [
    { id: 'leave', label: 'Chính sách phép năm', permissions: ['hrm.leave.manage'] },
    { id: 'overtime-comp', label: 'Làm thêm và nghỉ bù', permissions: ['hrm.policy.view', 'hrm.policy.manage'] },
    { id: 'time', label: 'Chấm công', permissions: ['hrm.time.configure'] },
    { id: 'schedules', label: 'Phân ca', permissions: ['hrm.schedule.read'] },
    { id: 'shifts', label: 'Danh mục ca', permissions: ['hrm.shift.read', 'hrm.shift.manage'] },
    { id: 'standard-work', label: 'Công chuẩn', permissions: ['hrm.time.configure'] },
    { id: 'auto-attendance', label: 'Chấm công tự động', permissions: ['hrm.time.configure'] },
    { id: 'request-reasons', label: 'Loại đơn và lý do', permissions: ['hrm.leave.manage'] },
    { id: 'request-quota', label: 'Hạn mức đơn', permissions: ['hrm.leave.manage'] },
    { id: 'request-time-rules', label: 'Quy tắc thời gian đơn', permissions: ['hrm.leave.manage'] },
    { id: 'request-proxy', label: 'Tạo đơn hộ', permissions: ['hrm.request.proxy.configure'] },
    { id: 'approval', label: 'Duyệt đơn', permissions: ['hrm.automation.manage'] },
    {
      id: 'operations',
      label: 'Vận hành và tích hợp',
      permissions: ['hrm.automation.manage', 'hrm.integration.manage', 'hrm.audit.read'],
    },
    { id: 'permissions', label: 'Quyền và vai trò', permissions: ['hrm.manage'] },
  ],
} as const satisfies Record<string, readonly HrmHubTabMeta[]>;

export type HrmHubPath = keyof typeof HRM_HUBS;

/** Quyền hiện trang chứa các tab = hợp quyền của các tab. */
export function hubPagePermissions(path: HrmHubPath): HrmAction[] {
  const tabs: readonly HrmHubTabMeta[] = HRM_HUBS[path];
  return [...new Set(tabs.flatMap((tab) => tab.permissions))];
}

/** Tab đang mở: `view` hợp lệ và được phép, nếu không thì tab đầu tiên được phép. */
export function resolveHubTab<T extends { id: string }>(
  tabs: readonly T[],
  view: string | null,
): T | undefined {
  return tabs.find((tab) => tab.id === view) ?? tabs[0];
}

/**
 * Đích chuyển hướng của trang cũ đã gộp thành tab: giữ tham số truy vấn của liên kết cũ (ví dụ `selected` trong
 * liên kết thông báo `/payslips?selected=<id>`), tham số đã có trong đích (`view`) được ưu tiên.
 */
export function hubRedirectPath(
  target: string,
  query: Readonly<Record<string, string | readonly string[] | undefined>>,
): string {
  const at = target.indexOf('?');
  const path = at < 0 ? target : target.slice(0, at);
  const params = new URLSearchParams(at < 0 ? '' : target.slice(at + 1));
  const fixed = new Set(params.keys());
  for (const [key, value] of Object.entries(query)) {
    if (fixed.has(key) || value === undefined) continue;
    for (const item of typeof value === 'string' ? [value] : value) params.append(key, item);
  }
  const search = params.toString();
  return search ? `${path}?${search}` : path;
}
