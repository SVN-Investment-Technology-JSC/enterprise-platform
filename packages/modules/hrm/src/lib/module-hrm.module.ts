import { PostgresPoolRegistry } from '@enterprise-platform/adapter-database';
import { PlatformIdentityModule } from '@enterprise-platform/platform-identity';
import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { HrmAccessGuard } from './infrastructure/hrm-access.guard.js';
import { HrmInvalidInputInterceptor } from './infrastructure/hrm-invalid-input.interceptor.js';
import { HrmPayrollSodController } from './presentation/hrm-payroll-sod.controller.js';
import { HrmPayslipPolicyController } from './presentation/hrm-payslip-policy.controller.js';
import { HrmApprovalPolicyService } from './infrastructure/hrm-approval-policy.js';
import { HrmContextService } from './infrastructure/hrm-context.service.js';
import { HrmRequestProxyService } from './infrastructure/hrm-request-proxy.js';
import { HrmRequestProxyController } from './presentation/hrm-request-proxy.controller.js';
import { HrmAttendanceController } from './presentation/hrm-attendance.controller.js';
import { HrmAbsenceController } from './presentation/hrm-absence.controller.js';
import { HrmDashboardController } from './presentation/hrm-dashboard.controller.js';
import { HrmEmployeeController } from './presentation/hrm-employee.controller.js';
import { HrmLeaveController } from './presentation/hrm-leave.controller.js';
import { HrmAnnualLeavePolicyController } from './presentation/hrm-annual-leave-policy.controller.js';
import { HrmCompOffController } from './presentation/hrm-comp-off.controller.js';
import { HrmMyLeaveController } from './presentation/hrm-my-leave.controller.js';
import { HrmReportController } from './presentation/hrm-report.controller.js';
import { HrmRequestReasonController } from './presentation/hrm-request-reason.controller.js';
import { HrmRequestTypeController } from './presentation/hrm-request-type.controller.js';
import { HrmRequestTimeController } from './presentation/hrm-request-time.controller.js';
import { HrmFleetController } from './presentation/hrm-fleet.controller.js';
import { HrmTripAllowanceController } from './presentation/hrm-trip-allowance.controller.js';
import { HrmCustomRequestController } from './presentation/hrm-custom-request.controller.js';
import { HrmPayrollController } from './presentation/hrm-payroll.controller.js';
import { HrmPolicyController } from './presentation/hrm-policy.controller.js';
import { HrmRequestController } from './presentation/hrm-request.controller.js';
import { HrmSalaryController } from './presentation/hrm-salary.controller.js';
import { HrmSalaryProfileController } from './presentation/hrm-salary-profile.controller.js';
import { HrmShiftController } from './presentation/hrm-shift.controller.js';
import { HrmWorkScheduleController } from './presentation/hrm-work-schedule.controller.js';
import { HrmTimesheetController } from './presentation/hrm-timesheet.controller.js';
import { HrmAttendanceMonitorController } from './presentation/hrm-attendance-monitor.controller.js';
import { HrmReportSourcesController } from './presentation/hrm-report-sources.controller.js';
import { HrmTimesheetBoardController } from './presentation/hrm-timesheet-board.controller.js';
import { HrmTimeSettingsController } from './presentation/hrm-time-settings.controller.js';
import { HrmRequestQuotaSettingsController } from './presentation/hrm-request-quota-settings.controller.js';
import { HrmRequestTimeRulesSettingsController } from './presentation/hrm-request-time-rules-settings.controller.js';
import { HrmAutoAttendanceEmployeesController } from './presentation/hrm-auto-attendance-employees.controller.js';
import { HrmAutoAttendanceSettingsController } from './presentation/hrm-auto-attendance-settings.controller.js';
import { HrmTimesheetStandardController } from './presentation/hrm-timesheet-standard.controller.js';
import { HrmPayrollSettingsController } from './presentation/hrm-payroll-settings.controller.js';
import { HrmProfileCorrectionController } from './presentation/hrm-profile-correction.controller.js';
import { HrmAttachmentController } from './presentation/hrm-attachment.controller.js';
import { HrmProfileDocumentController } from './presentation/hrm-profile-document.controller.js';
import { HrmCapabilitiesController } from './presentation/hrm-capabilities.controller.js';
import { HrmApprovalPolicySettingsController } from './presentation/hrm-approval-policy-settings.controller.js';
import { HrmApprovalScopeController } from './presentation/hrm-approval-scope.controller.js';
import { HrmRequestCommentController } from './presentation/hrm-request-comment.controller.js';
import { HrmRequestPostApprovalController } from './presentation/hrm-request-post-approval.controller.js';
import { HrmRequestReviseController } from './presentation/hrm-request-revise.controller.js';
import { HrmApprovalRouteController } from './presentation/hrm-approval-route.controller.js';
import { HrmOperationsController } from './presentation/hrm-operations.controller.js';
import { HrmCustodyController } from './presentation/hrm-custody.controller.js';
import { HrmDependentController } from './presentation/hrm-dependent.controller.js';
import { HrmContractController } from './presentation/hrm-contract.controller.js';
import { HrmInternalController } from './presentation/hrm-internal.controller.js';
import { HrmPersonnelDecisionController } from './presentation/hrm-personnel-decision.controller.js';
import { HrmPayPolicyController } from './presentation/hrm-pay-policy.controller.js';
import { HrmPayrollInputController } from './presentation/hrm-payroll-inputs.controller.js';
import { HrmSecondmentController } from './presentation/hrm-secondment.controller.js';
import { HrmTaskApprovalController } from './presentation/hrm-task-approval.controller.js';
import { HrmTaskApprovalService } from './application/hrm-task-approval.service.js';
import { HrmLinkableController } from './presentation/linkable.controller.js';

import { HrmProcedureBridgeService } from './infrastructure/hrm-procedure-bridge.service.js';
import { OrgHrmBridgeConsumer } from './infrastructure/org-hrm-bridge.consumer.js';

@Module({
  imports: [PlatformIdentityModule],
  controllers: [
    HrmInternalController,
    HrmPersonnelDecisionController,
    HrmPayPolicyController,
    HrmPayrollInputController,
    HrmSecondmentController,
    HrmTaskApprovalController,
    HrmPayrollSodController,
    HrmPayslipPolicyController,
    HrmContractController,
    HrmCustodyController,
    HrmDependentController,
    HrmCapabilitiesController,
    HrmOperationsController,
    HrmApprovalPolicySettingsController,
    HrmApprovalScopeController,
    HrmRequestProxyController,
    HrmRequestCommentController,
    HrmRequestReviseController,
    HrmRequestPostApprovalController,
    HrmApprovalRouteController,
    HrmAttachmentController,
    HrmProfileDocumentController,
    HrmTimeSettingsController,
    HrmTimesheetStandardController,
    HrmAutoAttendanceSettingsController,
    HrmAutoAttendanceEmployeesController,
    HrmRequestQuotaSettingsController,
    HrmRequestTimeRulesSettingsController,
    HrmPayrollSettingsController,
    HrmProfileCorrectionController,
    HrmEmployeeController,
    HrmPolicyController,
    HrmShiftController,
    HrmWorkScheduleController,
    HrmAttendanceController,
    HrmAbsenceController,
    HrmLeaveController,
    HrmAnnualLeavePolicyController,
    HrmCompOffController,
    HrmMyLeaveController,
    HrmReportController,
    HrmRequestReasonController,
    HrmRequestTypeController,
    HrmRequestTimeController,
    HrmTripAllowanceController,
    HrmFleetController,
    HrmCustomRequestController,
    HrmRequestController,
    HrmTimesheetController,
    HrmTimesheetBoardController,
    HrmReportSourcesController,
    HrmAttendanceMonitorController,
    HrmSalaryController,
    HrmSalaryProfileController,
    HrmPayrollController,
    HrmDashboardController,
    HrmLinkableController,
  ],
  providers: [
    PostgresPoolRegistry,
    HrmContextService,
    HrmApprovalPolicyService,
    HrmTaskApprovalService,
    HrmRequestProxyService,
    { provide: APP_GUARD, useClass: HrmAccessGuard },
    { provide: APP_INTERCEPTOR, useClass: HrmInvalidInputInterceptor },
    HrmProcedureBridgeService,
    OrgHrmBridgeConsumer,
  ],
  exports: [HrmContextService, HrmApprovalPolicyService, HrmTaskApprovalService, HrmProcedureBridgeService, OrgHrmBridgeConsumer],
})
export class ModuleHrmModule {}
