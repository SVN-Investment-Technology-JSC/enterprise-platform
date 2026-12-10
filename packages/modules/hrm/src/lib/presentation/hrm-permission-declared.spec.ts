import 'reflect-metadata';
import { readdirSync } from 'node:fs';
import { METHOD_METADATA } from '@nestjs/common/constants';
import {
  HRM_PUBLIC_ROUTE,
  HRM_REQUIRED_PERMISSION,
  hrmAccessGuardMode,
} from '../infrastructure/hrm-access.guard';

jest.mock('../infrastructure/hrm-context.service.js', () => ({ HrmContextService: class {} }));
jest.mock('../infrastructure/hrm-procedure-bridge.service.js', () => ({ HrmProcedureBridgeService: class {} }));
jest.mock('@enterprise-platform/platform-identity', () => ({ PlatformIdentityService: class {} }));
jest.mock('jose', () => ({ createRemoteJWKSet: jest.fn(), jwtVerify: jest.fn() }));

/**
 * Quét metadata của mọi route HRM: mỗi route phải có `@RequirePermission` (ở route hoặc cả controller) hoặc
 * `@HrmPublicRoute()`, nếu không phải nằm trong danh sách "đã biết chưa khai báo" bên dưới. Danh sách này là đường cơ sở
 * (hiện 214 route, kiểm quyền thật trong thân handler qua `HrmContextService`): route MỚI thêm mà quên khai báo sẽ làm spec
 * đỏ; route cũ được khai báo xong thì phải gỡ khỏi danh sách (spec cũng đỏ nếu để sót). Khi đủ khai báo mới được cân nhắc
 * `HRM_ACCESS_GUARD_MODE=enforce` (khi đó mọi route chưa khai báo trả 403 `HRM_PERMISSION_NOT_DECLARED`).
 */
const KNOWN_UNDECLARED: Readonly<Record<string, readonly string[]>> = {
  HrmApprovalPolicySettingsController: [
    'get',
    'put',
  ],
  HrmAttachmentController: [
    'complete',
    'create',
    'download',
    'remove',
  ],
  HrmAttendanceController: [
    'adjustEvents',
    'approveCorrection',
    'attendanceData',
    'cancelCorrection',
    'checkIn',
    'checkOut',
    'createCorrection',
    'getAttendance',
    'ingestAttendance',
    'listAttendance',
    'listCorrections',
    'listEvents',
    'myAttendance',
    'myTimeContext',
    'rejectCorrection',
    'submitCorrection',
  ],
  HrmAutoAttendanceEmployeesController: [
    'list',
    'remove',
    'save',
  ],
  HrmAutoAttendanceSettingsController: [
    'get',
    'save',
  ],
  HrmCustomRequestController: [
    'approve',
    'create',
    'list',
    'reject',
  ],
  HrmDashboardController: [
    'getDashboardOverview',
    'getEmployeeOverview',
  ],
  HrmDependentController: [
    'create',
    'end',
    'list',
    'update',
  ],
  HrmEmployeeController: [
    'createEmployee',
    'createEmployeeContract',
    'createEmployeeDependent',
    'createEmployeeProfile',
    'createMyDependent',
    'createPositionProfile',
    'deactivateEmployee',
    'deleteEmployeeDependent',
    'deleteMyDependent',
    'deletePositionProfile',
    'employeeOptions',
    'getCareerEvents',
    'getCareerHistory',
    'getEmployeeContracts',
    'getEmployeeDependents',
    'getEmployeeProfile',
    'getMyCareerEvents',
    'getMyCareerHistory',
    'getMyDependents',
    'getMyProfile',
    'getPayeeByUser',
    'getPositionProfile',
    'initializeEmployeesBulk',
    'linkAccount',
    'listCorePeople',
    'listEmployees',
    'listPositions',
    'listUnlinkedAccounts',
    'refreshFromCore',
    'updateEmployeeDependent',
    'updateEmployeeProfile',
    'updateMyDependent',
    'updateMyProfile',
    'updatePositionProfile',
  ],
  HrmFleetController: [
    'availability',
    'bookings',
    'createDriver',
    'createVehicle',
    'drivers',
    'removeDriver',
    'removeVehicle',
    'updateDriver',
    'updateVehicle',
    'vehicles',
  ],
  HrmLeaveController: [
    'adjustLeaveBalance',
    'amendLeaveRequest',
    'approveLeaveRequest',
    'cancelLeaveRequest',
    'carryover',
    'createAccrualSchedule',
    'createLeaveRequest',
    'createLeaveType',
    'deactivateAccrualSchedule',
    'deleteAccrualSchedule',
    'deleteLeaveType',
    'employeeLeaveAtDate',
    'expire',
    'getEmployeeLeaveBalances',
    'getEmployeeLeaveTransactions',
    'importLeaveAdjustments',
    'leaveDayPreview',
    'listAccrualSchedules',
    'listAllLeaveBalances',
    'listAllLeaveTransactions',
    'listLeaveRequests',
    'listLeaveTypes',
    'listSettlements',
    'mergeLeaveType',
    'previewEntitlements',
    'previewSettlement',
    'reconcileBalances',
    'rejectLeaveRequest',
    'reverseLeaveAdjustment',
    'runAccrual',
    'scheduleLeaveSettlement',
    'similarLeaveTypes',
    'updateAccrualSchedule',
    'updateLeaveType',
    'versionAccrualSchedule',
    'waiveLeaveSettlement',
  ],
  HrmOperationsController: [
    'audit',
    'calendar',
    'configure',
    'createDraft',
    'definitionAttributes',
    'definitions',
    'deleteDraft',
    'fieldCatalog',
    'fieldMappings',
    'get',
    'leaveYearEndChecklist',
    'listDrafts',
    'notifications',
    'readNotification',
    'requestApprovalCounts',
    'requestDirectApprovals',
    'requestDirectApprovers',
    'requestReversals',
    'requestWorkflowApprovers',
    'requestWorkflows',
    'retry',
    'reverseRequest',
    'run',
    'saveFieldMappings',
    'subtypeCatalog',
    'updateDraft',
    'withdraw',
    'withdrawApproval',
    'workflowRule',
  ],
  HrmProfileCorrectionController: [
    'approve',
    'create',
    'list',
    'reject',
  ],
  HrmProfileDocumentController: [
    'apply',
    'list',
  ],
  HrmRequestController: [
    'approveBusinessTrip',
    'approveOtRequest',
    'approveShiftChange',
    'cancelBusinessTrip',
    'createBusinessTripRequest',
    'createOtRequest',
    'createShiftChangeRequest',
    'getBindingDefinition',
    'getProcedureProgress',
    'listBusinessTripRequests',
    'listOtRequests',
    'listShiftChanges',
    'peerConfirmShiftChange',
    'rejectBusinessTrip',
    'rejectOtRequest',
    'rejectShiftChange',
    'workItems',
  ],
  HrmRequestQuotaSettingsController: [
    'get',
    'mine',
    'save',
  ],
  HrmRequestReasonController: [
    'create',
    'createDefaults',
    'list',
    'remove',
    'update',
  ],
  HrmRequestTimeController: [
    'timePreview',
  ],
  HrmRequestTypeController: [
    'create',
    'list',
    'listForManage',
    'remove',
    'update',
  ],
  HrmShiftController: [
    'createShift',
    'deleteShift',
    'getShift',
    'listShifts',
    'updateShift',
  ],
  HrmTimeSettingsController: [
    'calendar',
    'confirmHolidayDraft',
    'deactivateSite',
    'deleteCalendar',
    'deleteSite',
    'get',
    'holidayDraft',
    'policy',
    'site',
    'updateLocation',
    'updateSite',
    'updateSiteAssignments',
  ],
  HrmTimesheetController: [
    'adjustTimesheet',
    'calculatePeriod',
    'createPeriod',
    'deletePeriod',
    'exportPeriod',
    'getPeriod',
    'getTimesheet',
    'listPeriods',
    'listTimesheets',
    'myTimesheet',
    'updatePeriod',
  ],
  HrmTimesheetStandardController: [
    'issue',
    'list',
    'remove',
  ],
};

/**
 * Controller do phiên lương/quyết định nhân sự phụ trách: không ràng buộc ở spec này để hai nhánh không xung đột
 * (gồm các route lương chưa khai báo đang có). Khi nhánh đó gộp xong thì bỏ khỏi danh sách và khai báo đủ.
 */
const OWNED_BY_PAYROLL_WORK = new Set([
  'HrmSalaryController',
  'HrmPayrollController',
  'HrmPayrollSettingsController',
  'HrmTripAllowanceController',
  'HrmPayrollSodController',
  'HrmPersonnelDecisionController',
  'HrmSecondmentController',
]);

function scanRoutes() {
  const declared: string[] = [];
  const undeclared: string[] = [];
  for (const file of readdirSync(__dirname).filter((f) => f.endsWith('.controller.ts'))) {
    const exports = require(`./${file}`) as Record<string, { name: string; prototype?: object }>;
    for (const controller of Object.values(exports)) {
      // Guard chỉ áp cho controller có tên bắt đầu bằng "Hrm".
      if (typeof controller !== 'function' || !controller.prototype || !controller.name.startsWith('Hrm')) continue;
      if (OWNED_BY_PAYROLL_WORK.has(controller.name)) continue;
      for (const key of Object.getOwnPropertyNames(controller.prototype)) {
        const handler = Object.getOwnPropertyDescriptor(controller.prototype, key)?.value;
        if (typeof handler !== 'function' || Reflect.getMetadata(METHOD_METADATA, handler) === undefined) continue;
        const targets = [handler, controller];
        const ok = targets.some(
          (t) => Reflect.getMetadata(HRM_PUBLIC_ROUTE, t) || Reflect.getMetadata(HRM_REQUIRED_PERMISSION, t),
        );
        (ok ? declared : undeclared).push(`${controller.name}.${key}`);
      }
    }
  }
  return { declared, undeclared };
}

describe('khai báo quyền của route HRM (HrmAccessGuard)', () => {
  const known = new Set(Object.entries(KNOWN_UNDECLARED).flatMap(([c, methods]) => methods.map((m) => `${c}.${m}`)));

  it('route mới phải có @RequirePermission hoặc @HrmPublicRoute (hoặc bị ghi rõ vào danh sách đã biết)', () => {
    const fresh = scanRoutes().undeclared.filter((route) => !known.has(route));
    expect(fresh).toEqual([]);
  });

  it('danh sách "đã biết chưa khai báo" không chứa route đã được khai báo hay đã bị xoá (phải gỡ khỏi danh sách)', () => {
    const undeclared = new Set(scanRoutes().undeclared);
    expect([...known].filter((route) => !undeclared.has(route))).toEqual([]);
  });

  it('quét được route (spec không rỗng)', () => {
    const { declared } = scanRoutes();
    expect(declared.length).toBeGreaterThan(100);
    expect(declared).toContain('HrmTaskApprovalController.getPendingTasks');
    expect(declared).toContain('HrmContractController.update');
  });

  it('guard mặc định ở chế độ audit; chỉ bật enforce khi đặt đúng biến môi trường', () => {
    expect(hrmAccessGuardMode({})).toBe('audit');
    expect(hrmAccessGuardMode({ HRM_ACCESS_GUARD_MODE: 'audit' })).toBe('audit');
    expect(hrmAccessGuardMode({ HRM_ACCESS_GUARD_MODE: 'ENFORCE' })).toBe('enforce');
  });
});
