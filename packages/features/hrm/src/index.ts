export {
  default as HrmDashboardScreen,
  default as HrmDashboardPage,
} from './lib/screens/dashboard-screen';
export {
  default as EmployeesScreen,
  default as EmployeesManagementPage,
} from './lib/screens/employees-screen';
export {
  default as ShiftsScreen,
  default as ShiftsPage,
} from './lib/screens/shifts-screen';
export {
  default as RequestsScreen,
  default as RequestsPage,
} from './lib/screens/requests-screen';
export { HrmAssistantFormPage } from './lib/screens/assistant-form-screen';
export { HrmDesktopRequestsPage } from './lib/screens/desktop-requests-page';
export {
  default as ApprovalsScreen,
  default as ApprovalsPage,
} from './lib/screens/approvals-screen';
export {
  default as ProfileScreen,
  default as HrmProfilePage,
} from './lib/screens/profile-screen';

export { HrmShell } from './lib/hrm-shell';
export { default as OperationsScreen } from './lib/screens/operations-screen';
export { default as HrmPermissionsScreen } from './lib/screens/hrm-permissions-screen';
export { default as TimeSettingsScreen } from './lib/screens/time-settings-screen';
export { default as WorkScheduleScreen } from './lib/screens/work-schedule-screen';
export { default as TimesheetsScreen } from './lib/screens/timesheets-screen';
// Màn Bảng lương theo bước (tab Tiền lương → Bảng lương); giữ tên xuất cũ cho bên dùng gói.
export { default as PayrollScreen } from './lib/screens/payroll-runs-screen';
export { default as PayslipsScreen } from './lib/screens/payslips-screen';
export {
  default as PayrollSetupScreen,
  default as PayrollSettingsScreen,
} from './lib/screens/payroll-setup-screen';
export { default as SalaryOverviewScreen } from './lib/screens/salary-overview-screen';
export { default as MySalaryScreen } from './lib/screens/my-salary-screen';
export { default as LeaveSettingsScreen } from './lib/screens/leave-settings-screen';
export { default as RequestReasonsScreen } from './lib/screens/request-reasons-screen';
export { default as ApprovalConfigScreen } from './lib/screens/approval-config-screen';
export * from './lib/ui/toast';
export * from './lib/ui/badge';
export * from './lib/ui/button';
export * from './lib/ui/card';
export * from './lib/ui/dialog';
export * from './lib/ui/input';
export * from './lib/ui/hrm-quick-search';
export * from './lib/hrm-api';
export * from './lib/utils';

export { default as AdvancesScreen } from './lib/screens/advances-screen';

export { default as PersonnelDecisionsScreen } from './lib/screens/personnel-decisions-screen';
export { default as SecondmentsScreen } from './lib/screens/secondments-screen';
export * from './lib/hrm-personnel-decisions-api';
export * from './lib/personnel-decision-rules';
export { PersonnelDecisionDialog } from './lib/ui/personnel-decision-dialog';
export {
  CurrentManagerLine,
} from './lib/ui/current-manager-line';
export { default as MyTimesheetScreen } from './lib/screens/my-timesheet-screen';
export { default as AttendanceDataScreen } from './lib/screens/attendance-data-screen';
export { default as AttendanceMonitorScreen } from './lib/screens/attendance-monitor-screen';
export { default as LeaveBalancesScreen } from './lib/screens/leave-balances-screen';
export {
  MyWorkHub,
  MyProfileHub,
  PeopleHub,
  LeaveHub,
  TimekeepingHub,
  ReportsHub,
  PayrollHub,
  SettingsHub,
} from './lib/screens/hrm-hubs';
export { hubRedirectPath } from './lib/hrm-hub-tabs';
export { legacyPayrollSettingsPath } from './lib/hrm-navigation';

