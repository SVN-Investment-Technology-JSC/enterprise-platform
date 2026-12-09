'use client';
import dynamic from 'next/dynamic';
import { useEffect, useState, type ComponentType } from 'react';
import { HrmTabHub, type HrmHubTab } from '../ui/hrm-tab-hub';
import { SettingsCenter } from '../ui/settings-center';
import { HRM_HUBS, type HrmHubPath } from '../hrm-hub-tabs';
import { compOffApi } from '../hrm-comp-off-api';
import { useHrmPermissions } from '../hrm-permissions';

/** Mỗi tab là một gói riêng, chỉ tải khi mở tab: vào trang nào chỉ biên dịch và tải đúng màn hình đó. */
function lazyScreen(loader: () => Promise<{ default: ComponentType }>): ComponentType {
  return dynamic(loader, {
    loading: () => (
      <div role="status" className="flex items-center gap-2 p-6 text-sm text-slate-500">
        <span className="inline-block size-4 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" />
        Đang tải…
      </div>
    ),
  });
}

const MyTimesheetScreen = lazyScreen(() => import('./my-timesheet-screen'));
const MyLeaveScreen = lazyScreen(() => import('./my-leave-screen'));
const ProfileScreen = lazyScreen(() => import('./profile-screen'));
const PayslipsScreen = lazyScreen(() => import('./payslips-screen'));
const EmployeesScreen = lazyScreen(() => import('./employees-screen'));
const CareerPathScreen = lazyScreen(() => import('./career-path-screen'));
const PersonnelDecisionsScreen = lazyScreen(() => import('./personnel-decisions-screen'));
const LeaveBalancesScreen = lazyScreen(() => import('./leave-balances-screen'));
const LeaveAdjustmentHistoryScreen = lazyScreen(() => import('./leave-adjustment-history-screen'));
const CompOffScreen = lazyScreen(() => import('./comp-off-screen'));
const WorkScheduleScreen = lazyScreen(() => import('./work-schedule-screen'));
const reportScreen = (pick: (m: typeof import('./reports-screens')) => ComponentType) =>
  lazyScreen(() => import('./reports-screens').then((m) => ({ default: pick(m) })));
const RequestsReportScreen = reportScreen((m) => m.RequestsReportScreen);
const LeaveUsageReportScreen = reportScreen((m) => m.LeaveUsageReportScreen);
const LeaveReportScreen = reportScreen((m) => m.LeaveReportScreen);
const OvertimeReportScreen = reportScreen((m) => m.OvertimeReportScreen);
const BusinessTripReportScreen = reportScreen((m) => m.BusinessTripReportScreen);
const TimesheetReportScreen = reportScreen((m) => m.TimesheetReportScreen);
const TimesheetsScreen = lazyScreen(() => import('./timesheets-screen'));
const AttendanceDataScreen = lazyScreen(() => import('./attendance-data-screen'));
const ShiftsScreen = lazyScreen(() => import('./shifts-screen'));
const TimesheetStandardScreen = lazyScreen(() => import('./timesheet-standard-screen'));
const AutoAttendanceScreen = lazyScreen(() => import('./auto-attendance-screen'));
const TimeSettingsScreen = lazyScreen(() => import('./time-settings-screen'));
const PayrollScreen = lazyScreen(() => import('./payroll-screen'));
const SalaryOverviewScreen = lazyScreen(() => import('./salary-overview-screen'));
const AdvancesScreen = lazyScreen(() => import('./advances-screen'));
const PayPoliciesScreen = lazyScreen(() => import('./pay-policies-screen'));
const PayrollSetupScreen = lazyScreen(() => import('./payroll-setup-screen'));
const MySalaryScreen = lazyScreen(() => import('./my-salary-screen'));
const LeaveSettingsScreen = lazyScreen(() => import('./leave-settings-screen'));
const OvertimeCompSettingsScreen = lazyScreen(() => import('./overtime-comp-settings-screen'));
const RequestReasonsScreen = lazyScreen(() => import('./request-reasons-screen'));
const RequestQuotaScreen = lazyScreen(() => import('./request-quota-screen'));
const RequestTimeRulesScreen = lazyScreen(() => import('./request-time-rules-screen'));
const RequestProxyScreen = lazyScreen(() => import('./request-proxy-screen'));
const ApprovalConfigScreen = lazyScreen(() => import('./approval-config-screen'));
const OperationsScreen = lazyScreen(() => import('./operations-screen'));
const HrmPermissionsScreen = lazyScreen(() => import('./hrm-permissions-screen'));

/** Gắn màn hình vào từng tab; nhãn và quyền lấy từ `HRM_HUBS`. */
const SCREENS: Record<HrmHubPath, Record<string, ComponentType>> = {
  '/my-work': { timesheet: MyTimesheetScreen, leave: MyLeaveScreen },
  '/profile': { profile: ProfileScreen, salary: MySalaryScreen, payslips: PayslipsScreen, career: CareerPathScreen },
  '/employees': {
    employees: EmployeesScreen,
    decisions: PersonnelDecisionsScreen,
  },
  '/leave': { balances: LeaveBalancesScreen, adjustments: LeaveAdjustmentHistoryScreen, 'comp-off': CompOffScreen },
  '/timekeeping': {
    timesheets: TimesheetsScreen,
    data: AttendanceDataScreen,
  },
  '/reports': {
    requests: RequestsReportScreen,
    'leave-usage': LeaveUsageReportScreen,
    leave: LeaveReportScreen,
    overtime: OvertimeReportScreen,
    'business-trips': BusinessTripReportScreen,
    timesheet: TimesheetReportScreen,
  },
  '/payroll': {
    runs: PayrollRunsTab,
    salaries: SalaryOverviewScreen,
    policies: PayPoliciesScreen,
    advances: AdvancesScreen,
    setup: PayrollSetupScreen,
  },
  '/settings': {
    leave: LeaveSettingsScreen,
    'overtime-comp': OvertimeCompSettingsScreen,
    time: TimeSettingsScreen,
    schedules: WorkScheduleScreen,
    shifts: ShiftsScreen,
    'standard-work': TimesheetStandardScreen,
    'auto-attendance': AutoAttendanceScreen,
    'request-reasons': RequestReasonsScreen,
    'request-quota': RequestQuotaScreen,
    'request-time-rules': RequestTimeRulesScreen,
    'request-proxy': RequestProxyScreen,
    approval: ApprovalConfigScreen,
    operations: OperationsScreen,
    permissions: HrmPermissionsScreen,
  },
};

/**
 * Tab Bảng lương. Màn bảng lương hiện đọc dữ liệu toàn công ty (`hrm.payroll.read`); người chỉ có quyền xem theo đơn vị
 * (`hrm.payroll.read.unit`) được thông báo thay vì thấy lỗi từ máy chủ, cho tới khi quy trình bảng lương mới hỗ trợ phạm vi đơn vị.
 */
function PayrollRunsTab() {
  const { can } = useHrmPermissions();
  if (can('hrm.payroll.read')) return <PayrollScreen />;
  return (
    <div role="status" className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
      Bảng lương theo đơn vị sẽ có trong bản cập nhật quy trình bảng lương. Hiện bạn xem được các mục khác của Tiền lương.
    </div>
  );
}

function tabsOf(path: HrmHubPath): HrmHubTab[] {
  return HRM_HUBS[path].map((tab) => ({ ...tab, Screen: SCREENS[path][tab.id] }));
}

/** Công của tôi: bảng công tháng của chính mình (chấm công thực hiện trên ứng dụng di động) và phép năm, quỹ nghỉ bù của mình. */
export const MyWorkHub = () => <HrmTabHub tabs={tabsOf('/my-work')} />;
/** Hồ sơ và phiếu lương của tôi. */
export const MyProfileHub = () => <HrmTabHub tabs={tabsOf('/profile')} tabsInHeader />;
/** Nhân sự: hồ sơ nhân viên và mọi thứ gắn với nhân viên. */
export const PeopleHub = () => <HrmTabHub tabs={tabsOf('/employees')} />;
/** Phép năm: quỹ phép của nhân viên, chính sách phép năm và lý do nghỉ. */
export function LeaveHub() {
  const { can } = useHrmPermissions();
  const canCompOff = can('hrm.comp_off.view');
  const [fundOff, setFundOff] = useState(false);
  useEffect(() => {
    if (!canCompOff) return;
    let active = true;
    compOffApi
      .status()
      .then((s) => active && setFundOff(!s.fundEnabled))
      .catch(() => active && setFundOff(false));
    return () => {
      active = false;
    };
  }, [canCompOff]);
  return (
    <HrmTabHub
      tabs={tabsOf('/leave')}
      inactive={fundOff ? { 'comp-off': 'Quỹ nghỉ bù đang tắt trong cấu hình Làm thêm và nghỉ bù' } : undefined}
    />
  );
}
/** Bảng công: bảng công tháng của nhân viên và dữ liệu chấm công. Phân ca và danh mục ca nằm trong Cấu hình. */
export const TimekeepingHub = () => <HrmTabHub tabs={tabsOf('/timekeeping')} tabsInHeader />;
/** Báo cáo: đơn từ, nghỉ phép đã dùng, làm thêm giờ, công tác, bảng chấm công; xuất Excel theo phạm vi và cột tự chọn. */
export const ReportsHub = () => <HrmTabHub tabs={tabsOf('/reports')} tabsInHeader />;
/** Tiền lương: bảng lương, mức lương nhân viên, chính sách lương, tạm ứng và thiết lập lương ở một chỗ. */
export const PayrollHub = () => <HrmTabHub tabs={tabsOf('/payroll')} tabsInHeader />;
/** Trung tâm cấu hình: thanh bên theo nhóm chức năng và trang tổng quan. */
export const SettingsHub = () => <SettingsCenter screens={SCREENS['/settings']} />;
