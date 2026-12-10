/**
 * Kết nối chấm công với tính lương (GĐ4): nhóm tính lương của loại nghỉ, số nhập theo tháng (%KPI, số tiền thực tế)
 * và kiểm tra trước khi tính lương.
 */
import type { HrmPayItemCategory } from './contracts-hrm-pay-policy.js';

// ---- Nhóm tính lương của loại nghỉ ----

export const HRM_LEAVE_PAYROLL_CATEGORIES = ['ANNUAL', 'PAID_PERSONAL', 'UNPAID', 'SOCIAL_INSURANCE', 'COMP_OFF'] as const;
export type HrmLeavePayrollCategory = (typeof HRM_LEAVE_PAYROLL_CATEGORIES)[number];

export const HRM_LEAVE_PAYROLL_CATEGORY_LABELS: Readonly<Record<HrmLeavePayrollCategory, string>> = {
  ANNUAL: 'Nghỉ phép năm',
  PAID_PERSONAL: 'Nghỉ việc riêng có lương',
  UNPAID: 'Nghỉ không lương',
  SOCIAL_INSURANCE: 'Nghỉ chế độ BHXH',
  COMP_OFF: 'Nghỉ bù',
};

/** Nhãn của lựa chọn "để trống" (NULL): suy từ cờ phép năm / nghỉ bù / có lương. */
export const HRM_LEAVE_PAYROLL_CATEGORY_AUTO_LABEL = 'Tự động theo loại nghỉ';

// ---- Số nhập theo tháng ----

/** KPI: %KPI của tháng (luôn bắt buộc). ACTUAL: số tiền thực tế (bắt buộc khi chính sách đặt `required`). */
export type HrmPayrollVariableInputKind = 'KPI' | 'ACTUAL';

export interface HrmPayrollVariableInputItem {
  readonly payItemId: string;
  readonly payItemName: string;
  readonly category: HrmPayItemCategory;
  readonly kind: HrmPayrollVariableInputKind;
  /** Có ít nhất một nhân viên trong bảng bắt buộc nhập khoản này. */
  readonly required: boolean;
}

export interface HrmPayrollVariableInputCell {
  readonly payItemId: string;
  /** Khoản đang áp cho nhân viên trong tháng theo chính sách. false: còn số đã nhập nhưng khoản không còn áp (có thể xoá). */
  readonly applicable: boolean;
  readonly kind: HrmPayrollVariableInputKind | null;
  readonly required: boolean;
  readonly value: number | null;
  readonly note: string | null;
  readonly updatedAt: string | null;
}

export interface HrmPayrollVariableInputRow {
  readonly employeeId: string;
  readonly employeeCode: string;
  readonly employeeName: string;
  readonly departmentName: string | null;
  readonly cells: readonly HrmPayrollVariableInputCell[];
}

export interface HrmPayrollVariableInputSheet {
  readonly month: string;
  /** Tháng đã chốt lương: không sửa được (lý do trong `lockReason`). */
  readonly locked: boolean;
  readonly lockReason: string | null;
  readonly items: readonly HrmPayrollVariableInputItem[];
  readonly rows: readonly HrmPayrollVariableInputRow[];
}

export interface SaveHrmPayrollVariableInputsPayload {
  readonly month: string;
  /** `value: null` xoá số đã nhập. */
  readonly rows: readonly {
    readonly employeeId: string;
    readonly payItemId: string;
    readonly value: number | null;
    readonly note?: string | null;
  }[];
}

export interface HrmPayrollVariableInputsSaveResult {
  readonly month: string;
  readonly saved: number;
  readonly deleted: number;
  /** Số lần tính lương chưa chốt của tháng bị đưa về DRAFT (cần tính lại). */
  readonly invalidatedRuns: number;
}

/** Một số đã nhập của nhân viên (dùng trong hồ sơ lương nhân viên, theo năm). */
export interface HrmEmployeeVariableInput {
  readonly month: string;
  readonly payItemId: string;
  readonly payItemName: string;
  readonly category: HrmPayItemCategory;
  readonly value: number;
  readonly note: string | null;
  readonly updatedAt: string;
  /** Tháng đã chốt lương (số này đã dùng trong bảng lương chốt, không sửa được). */
  readonly locked: boolean;
}

/** Một ô của bảng "Thưởng và phát sinh theo tháng" trong hồ sơ lương nhân viên (tháng × khoản). */
export interface HrmEmployeeVariableInputCell {
  readonly payItemId: string;
  /** Khoản đang áp cho nhân viên trong tháng theo chính sách. false: chỉ còn số đã nhập (khoản không còn áp). */
  readonly applicable: boolean;
  readonly kind: HrmPayrollVariableInputKind;
  readonly required: boolean;
  readonly value: number | null;
  readonly note: string | null;
  readonly updatedAt: string | null;
}

export interface HrmEmployeeVariableInputMonth {
  readonly month: string;
  /** Tháng đã chốt lương: không sửa được (lý do trong `lockReason`). */
  readonly locked: boolean;
  readonly lockReason: string | null;
  readonly cells: readonly HrmEmployeeVariableInputCell[];
}

/**
 * GET employees/:id/variable-inputs/year?year=YYYY: số nhập theo tháng của một nhân viên trong năm, kèm khoản cần nhập theo
 * chính sách từng tháng và trạng thái khoá. Chỉ có các tháng có khoản cần nhập hoặc đã có số nhập.
 */
export interface HrmEmployeeVariableInputYear {
  readonly employeeId: string;
  readonly year: string;
  readonly items: readonly Pick<HrmPayrollVariableInputItem, 'payItemId' | 'payItemName' | 'category' | 'kind'>[];
  readonly months: readonly HrmEmployeeVariableInputMonth[];
}

// ---- Kiểm tra trước khi tính lương ----

export type HrmPayrollPrecheckSeverity = 'ERROR' | 'WARNING' | 'INFO';

export const HRM_PAYROLL_PRECHECK_CODES = [
  'TIMESHEET_NOT_LOCKED',
  'MISSING_SALARY_PROFILE',
  'MISSING_POLICY',
  'POLICY_CONFLICT',
  'POLICY_INVALID',
  'MISSING_KPI',
  'MISSING_REQUIRED_INPUT',
  'MISSING_SCHEDULE',
  'ABNORMAL_ZERO_DAYS',
  'MID_PERIOD_CHANGE',
  'MID_PERIOD_EMPLOYMENT',
  'MISSING_BANK_ACCOUNT',
  'PENDING_PERSONNEL_DECISION',
  'NET_SALARY_PROFILE',
  'EMPLOYEE_COUNT',
] as const;
export type HrmPayrollPrecheckCode = (typeof HRM_PAYROLL_PRECHECK_CODES)[number];

export interface HrmPayrollPrecheckIssue {
  readonly severity: HrmPayrollPrecheckSeverity;
  readonly code: HrmPayrollPrecheckCode;
  readonly employeeId: string | null;
  readonly employeeName: string | null;
  readonly message: string;
}

export interface HrmPayrollPrecheckResult {
  readonly periodId: string;
  readonly month: string;
  /** POLICY: tính theo chính sách lương chọn sẵn; FORMULA: công thức lương cũ (tenant chưa phân công chính sách nào). */
  readonly mode: 'POLICY' | 'FORMULA';
  readonly issues: readonly HrmPayrollPrecheckIssue[];
  readonly summary: {
    readonly employees: number;
    readonly errors: number;
    readonly warnings: number;
    readonly infos: number;
    /** Không có lỗi: bấm tính lương được. */
    readonly ready: boolean;
  };
}
