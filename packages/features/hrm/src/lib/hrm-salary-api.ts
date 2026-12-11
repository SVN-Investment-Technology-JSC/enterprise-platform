import type {
  CancelEmployeeSalaryProfileResult,
  HrmEmployeePayrollHistory,
  HrmEmployeeSalaryProfile,
  HrmEmployeeVariableInputYear,
  HrmMySalary,
  HrmPayrollVariableInputsSaveResult,
  HrmSalaryOverviewMeta,
  HrmSalaryColumnConfig,
  HrmSalaryColumnDef,
  HrmSalaryFormulaTestResult,
  HrmSalaryOverviewRow,
  HrmSalaryTableAllowanceResult,
  HrmSalaryTableMeta,
  HrmSalaryTableRow,
  SaveHrmPayrollVariableInputsPayload,
} from '@enterprise-platform/contracts-hrm';
import { hrmFetch } from './hrm-api';
import type { SalaryProfilePayload } from './hrm-salary-format';

/** Gọi API mức lương theo thời gian (màn Tiền lương, drawer nhân viên, Mức lương của tôi). */

export interface SalaryOverviewParams {
  readonly search?: string;
  readonly unitId?: string;
  readonly includeInactive?: boolean;
  readonly sort?: string;
  readonly direction?: 'asc' | 'desc';
  readonly page?: number;
  readonly pageSize?: number;
}

export function salaryOverviewPath(params: SalaryOverviewParams): string {
  const query = new URLSearchParams();
  if (params.search?.trim()) query.set('search', params.search.trim());
  if (params.unitId) query.set('unitId', params.unitId);
  if (params.includeInactive) query.set('includeInactive', '1');
  if (params.sort) query.set('sort', params.sort);
  if (params.direction) query.set('direction', params.direction);
  query.set('page', String(params.page ?? 1));
  query.set('pageSize', String(params.pageSize ?? 30));
  return `/salary-overview?${query.toString()}`;
}

export const salaryApi = {
  overview: (params: SalaryOverviewParams) =>
    hrmFetch<{ data: HrmSalaryOverviewRow[]; meta: HrmSalaryOverviewMeta }>(salaryOverviewPath(params)),
  /** Bảng Mức lương nhân viên: mọi nhân viên trong phạm vi quyền, kèm phụ cấp, cột tính và mẫu cột. */
  table: () => hrmFetch<{ data: HrmSalaryTableRow[]; meta: HrmSalaryTableMeta }>('/salary-table'),
  /** Nhập phụ cấp theo nhân viên từ ngày `effectiveFrom` (`amount: null` bỏ phần nhập riêng). */
  saveAllowances: (effectiveFrom: string, changes: { employeeId: string; payItemId: string; amount: number | null }[]) =>
    hrmFetch<{ data: HrmSalaryTableAllowanceResult[] }>('/salary-table/allowances', {
      method: 'PUT',
      body: JSON.stringify({ effectiveFrom, changes }),
    }),
  saveColumns: (columns: readonly HrmSalaryColumnDef[]) =>
    hrmFetch<{ data: HrmSalaryColumnConfig }>('/salary-table/columns', { method: 'PUT', body: JSON.stringify({ columns }) }),
  testFormula: (formula: string, variables: Record<string, number>) =>
    hrmFetch<{ data: HrmSalaryFormulaTestResult }>('/salary-table/columns/test', {
      method: 'POST',
      body: JSON.stringify({ formula, variables }),
    }),
  mine: () => hrmFetch<{ data: HrmMySalary }>('/my-salary'),
  profiles: (employeeId: string) =>
    hrmFetch<{ data: HrmEmployeeSalaryProfile[] }>(`/employees/${employeeId}/salary-profiles`),
  create: (employeeId: string, body: SalaryProfilePayload) =>
    hrmFetch<{ data: HrmEmployeeSalaryProfile }>(`/employees/${employeeId}/salary-profiles`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  payrollHistory: (employeeId: string) =>
    hrmFetch<{ data: HrmEmployeePayrollHistory }>(`/employees/${employeeId}/payroll-history`),
  /** Thưởng và phát sinh theo tháng của một nhân viên trong năm (khoản cần nhập theo chính sách, số đã nhập, tháng khoá). */
  variableInputYear: (employeeId: string, year: string) =>
    hrmFetch<{ data: HrmEmployeeVariableInputYear }>(
      `/employees/${employeeId}/variable-inputs/year?year=${encodeURIComponent(year)}`,
    ),
  /** Lưu số nhập của một tháng (cần hrm.payroll.input); `value: null` xoá. Tháng đã chốt: 409. */
  saveVariableInputs: (body: SaveHrmPayrollVariableInputsPayload) =>
    hrmFetch<{ data: HrmPayrollVariableInputsSaveResult }>('/payroll-variable-inputs', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  cancel: (profileId: string, reason: string) =>
    hrmFetch<{ data: CancelEmployeeSalaryProfileResult }>(`/salary-profiles/${profileId}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
};

/** Hồ sơ chưa huỷ áp dụng vào ngày `today`; null khi không có. */
export function currentSalaryProfile<
  P extends Pick<HrmEmployeeSalaryProfile, 'status' | 'effectiveFrom' | 'effectiveTo'>,
>(rows: readonly P[], today: string): P | null {
  return (
    rows
      .filter((r) => r.status !== 'CANCELLED' && r.effectiveFrom <= today && (!r.effectiveTo || r.effectiveTo >= today))
      .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0] ?? null
  );
}

/** Lần thay đổi mới nhất chưa huỷ: chỉ lần này được huỷ. */
export function latestSalaryProfile<P extends Pick<HrmEmployeeSalaryProfile, 'status' | 'effectiveFrom'>>(
  rows: readonly P[],
): P | null {
  return (
    rows.filter((r) => r.status !== 'CANCELLED').sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0] ??
    null
  );
}

/** Hôm nay theo giờ máy (YYYY-MM-DD). */
export function localToday(now: Date = new Date()): string {
  return now.toLocaleDateString('en-CA');
}
