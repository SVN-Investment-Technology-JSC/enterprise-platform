import type {
  HrmFinalizeWarning,
  HrmPayrollEligibleTimesheet,
  HrmPayrollItem,
  HrmPayrollOverview,
  HrmPayrollPeriod,
  HrmPayrollPrecheckResult,
  HrmPayrollRun,
  HrmPayrollSodSettings,
  HrmPayrollVariableInputSheet,
  HrmPayrollVariableInputsSaveResult,
  SaveHrmPayrollVariableInputsPayload,
} from '@enterprise-platform/contracts-hrm';
import { hrmFetch } from './hrm-api';

/** Kết quả lương của một nhân viên trong lần tính (GET payroll-runs/:id/totals, cột theo DB). */
export interface PayrollRunTotal {
  readonly id: string;
  readonly employee_id: string;
  readonly full_name: string;
  readonly employee_code?: string;
  readonly department_name?: string | null;
  readonly gross_salary: string | number;
  readonly total_allowance?: string | number;
  readonly total_ot_pay?: string | number;
  readonly total_statutory_deductions: string | number;
  readonly personal_income_tax: string | number;
  readonly advance_deductions: string | number;
  readonly other_deductions: string | number;
  readonly net_salary: string | number;
  readonly payment_status: string;
  readonly payment_reference?: string | null;
  readonly adjustment_delta?: { netSalary?: number } | null;
}

const send = <T>(path: string, method: string, body?: unknown) =>
  hrmFetch<{ data: T }>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => r.data);
const get = <T>(path: string) => hrmFetch<{ data: T }>(path).then((r) => r.data);

/** Gọi API của màn "Bảng lương" (tab Tiền lương → Bảng lương). */
export const payrollRunsApi = {
  overview: () => get<HrmPayrollOverview>('/payroll-overview'),
  eligibleTimesheets: () => get<HrmPayrollEligibleTimesheet[]>('/payroll-periods/eligible-timesheets'),
  createPeriod: (body: { periodCode: string; fromDate: string; toDate: string; paymentDate: string; timesheetPeriodId: string }) =>
    send<HrmPayrollPeriod>('/payroll-periods', 'POST', body),
  createRun: (periodId: string) => send<HrmPayrollRun>(`/payroll-periods/${periodId}/runs`, 'POST'),
  precheck: (periodId: string) => get<HrmPayrollPrecheckResult>(`/payroll-periods/${periodId}/precheck`),
  inputSheet: (month: string) => get<HrmPayrollVariableInputSheet>(`/payroll-variable-inputs?month=${encodeURIComponent(month)}`),
  saveInputs: (body: SaveHrmPayrollVariableInputsPayload) =>
    send<HrmPayrollVariableInputsSaveResult>('/payroll-variable-inputs', 'PUT', body),
  sodSettings: () => get<HrmPayrollSodSettings>('/payroll-sod-settings'),
  totals: (runId: string) => get<PayrollRunTotal[]>(`/payroll-runs/${runId}/totals`),
  items: (runId: string) => get<HrmPayrollItem[]>(`/payroll-runs/${runId}/items`),
  calculate: (runId: string) => send<HrmPayrollRun>(`/payroll-runs/${runId}/calculate`, 'POST'),
  submit: (runId: string, expectedUpdatedAt?: string) =>
    send<HrmPayrollRun>(`/payroll-runs/${runId}/submit`, 'POST', { expectedUpdatedAt }),
  approve: (runId: string, expectedUpdatedAt?: string) =>
    send<HrmPayrollRun>(`/payroll-runs/${runId}/approve`, 'POST', { expectedUpdatedAt }),
  reject: (runId: string, reason: string, expectedUpdatedAt?: string) =>
    send<HrmPayrollRun>(`/payroll-runs/${runId}/reject`, 'POST', { reason, expectedUpdatedAt }),
  finalize: (runId: string) => send<HrmPayrollRun>(`/payroll-runs/${runId}/finalize`, 'POST'),
  /** Cảnh báo trước khi chốt theo cài đặt (chỉ để người chốt xác nhận, không chặn). */
  finalizeWarnings: (runId: string) =>
    hrmFetch<{ data: HrmFinalizeWarning[] }>(`/payroll-runs/${runId}/finalize-warnings`).then((r) => r.data),
  publish: (runId: string) => send<unknown>(`/payroll-runs/${runId}/payslips/generate`, 'POST'),
  openAdjustment: (runId: string, reason: string) =>
    send<HrmPayrollRun>(`/payroll-runs/${runId}/adjustment-runs`, 'POST', { reason }),
  cancel: (runId: string, reason: string, expectedUpdatedAt: string) =>
    send<HrmPayrollRun>(`/payroll-runs/${runId}/cancel`, 'POST', { reason, expectedUpdatedAt }),
  recordPayment: (totalId: string, reference: string) =>
    send<unknown>(`/payroll-totals/${totalId}/record-payment`, 'POST', { reference }),
  addAdjustment: (
    runId: string,
    body: { employeeId: string; itemCode: string; itemType: 'EARNING' | 'OTHER_DEDUCTION'; amount: number; reason: string; operationId: string },
  ) => send<HrmPayrollItem>(`/payroll-runs/${runId}/adjustments`, 'POST', body),
  updateAdjustment: (itemId: string, body: { amount: number; reason: string; expectedUpdatedAt: string }) =>
    send<HrmPayrollItem>(`/payroll-adjustments/${itemId}`, 'PATCH', body),
  deleteAdjustment: (itemId: string, body: { reason: string; expectedUpdatedAt: string }) =>
    send<unknown>(`/payroll-adjustments/${itemId}`, 'DELETE', body),
};
