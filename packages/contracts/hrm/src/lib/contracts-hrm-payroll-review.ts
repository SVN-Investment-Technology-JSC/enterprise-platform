// Bảng lương: gửi duyệt, duyệt/từ chối, chốt, lần điều chỉnh sau chốt và phiếu lương của nhân viên (GĐ5, GĐ6).

/** REGULAR: lần tính thường của kỳ; ADJUSTMENT: lần điều chỉnh sau khi kỳ đã chốt (chỉ chi/thu phần chênh lệch). */
export type HrmPayrollRunKind = 'REGULAR' | 'ADJUSTMENT';

/** Nhãn tiếng Việt của trạng thái lần tính lương. */
export const HRM_PAYROLL_RUN_STATUS_LABELS: Readonly<Record<string, string>> = {
  DRAFT: 'Nháp',
  CALCULATING: 'Đang tính',
  CALCULATED: 'Đã tính',
  IN_REVIEW: 'Chờ duyệt',
  APPROVED: 'Đã duyệt',
  REJECTED: 'Bị từ chối',
  FINALIZED: 'Đã chốt',
  CANCELLED: 'Đã hủy',
};

export const HRM_PAYROLL_RUN_KIND_LABELS: Readonly<Record<HrmPayrollRunKind, string>> = {
  REGULAR: 'Bảng lương',
  ADJUSTMENT: 'Điều chỉnh sau chốt',
};

/** POST payroll-runs/:id/submit (hrm.payroll.submit): CALCULATED -> IN_REVIEW. */
export interface SubmitPayrollRunRequest {
  readonly note?: string;
  /** Tuỳ chọn: chống ghi đè khi bản ghi đã đổi (updatedAt của lần tính vừa tải). */
  readonly expectedUpdatedAt?: string;
}

/** POST payroll-runs/:id/approve (hrm.payroll.approve): IN_REVIEW -> APPROVED. */
export interface ApprovePayrollRunRequest {
  readonly note?: string;
  readonly expectedUpdatedAt?: string;
}

/** POST payroll-runs/:id/reject (hrm.payroll.approve): IN_REVIEW -> REJECTED, bắt buộc lý do. */
export interface RejectPayrollRunRequest {
  readonly reason: string;
  readonly expectedUpdatedAt?: string;
}

/** POST payroll-runs/:id/adjustment-runs (hrm.payroll.reopen): mở lần điều chỉnh cho bản đã chốt mới nhất của kỳ. */
export interface CreatePayrollAdjustmentRunRequest {
  readonly reason: string;
}

/** GET/PUT payroll-sod-settings. */
export interface HrmPayrollSodSettings {
  /** Người chốt phải khác người tính. */
  readonly separateCalcFinalize: boolean;
  /** Người phát hành phiếu/ghi nhận chi trả phải khác người chốt. */
  readonly separateFinalizePublish: boolean;
  /** Bắt buộc duyệt trước khi chốt (chỉ chốt từ APPROVED). Tắt: chốt được từ CALCULATED như trước. */
  readonly requireReview: boolean;
  /** Người duyệt phải khác người tính. */
  readonly separateCalcApprove: boolean;
  readonly enforced: boolean;
}

export interface UpdatePayrollSodSettingsRequest {
  readonly separateCalcFinalize: boolean;
  readonly separateFinalizePublish: boolean;
  /** Bỏ trống thì giữ giá trị hiện tại. */
  readonly requireReview?: boolean;
  readonly separateCalcApprove?: boolean;
}

/** Chênh lệch một khoản giữa lần điều chỉnh và bản chốt trước. */
export interface HrmPayrollAdjustmentItemDelta {
  readonly itemCode: string;
  readonly itemType: string;
  readonly description: string;
  readonly before: number;
  readonly after: number;
  readonly delta: number;
}

/** payroll_employee_totals.adjustment_delta của lần điều chỉnh (dương = chi thêm, âm = thu lại). */
export interface HrmPayrollAdjustmentDelta {
  readonly baseRunId: string;
  readonly grossSalary: number;
  readonly totalAllowance: number;
  readonly totalOtPay: number;
  readonly totalStatutoryDeductions: number;
  readonly personalIncomeTax: number;
  readonly advanceDeductions: number;
  readonly otherDeductions: number;
  readonly totalDeductions: number;
  readonly netSalary: number;
  readonly items: readonly HrmPayrollAdjustmentItemDelta[];
}

export type HrmPayslipKind = 'REGULAR' | 'ADJUSTMENT';

/**
 * Một dòng của phiếu lương cho nhân viên. `amount` luôn không âm; khoản trừ có `type` chứa "DEDUCT".
 * Phiếu điều chỉnh: `change` cho biết tăng hay giảm so với phiếu trước, `delta` là số có dấu.
 */
export interface HrmPayslipLine {
  readonly name: string;
  readonly type: string;
  readonly amount: number;
  readonly explanation: string;
  readonly change?: 'INCREASE' | 'DECREASE';
  readonly delta?: number;
}
