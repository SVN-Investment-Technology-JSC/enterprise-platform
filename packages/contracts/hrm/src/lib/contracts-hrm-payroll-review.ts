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
/** Một lần bị trừ của khoản phạt theo bậc (đi muộn theo khung phút, quên chấm công). */
export interface HrmPayslipPenaltyEvent {
  /** Ngày công, YYYY-MM-DD. */
  readonly date: string;
  /** Số phút đi muộn; không có với quên chấm công. */
  readonly minutes?: number;
  /** Lần thứ mấy trong tháng (đi muộn: đếm riêng theo từng khung phút). */
  readonly occurrence: number;
  /** Số tiền bị trừ của lần này (VND). */
  readonly amount: number;
}

export interface HrmPayslipLine {
  readonly name: string;
  readonly type: string;
  readonly amount: number;
  readonly explanation: string;
  readonly change?: 'INCREASE' | 'DECREASE';
  readonly delta?: number;
  /**
   * Chỉ phiếu thường, chỉ khoản phạt theo bậc có ít nhất một lần bị trừ: từng lần bị trừ theo ngày (lấy từ snapshot lúc
   * tính lương). Khoản bị ẩn trên phiếu thì không có dòng nên cũng không có chi tiết.
   */
  readonly penaltyEvents?: readonly HrmPayslipPenaltyEvent[];
}

// ---- Màn "Bảng lương": danh sách kỳ theo tháng (GET payroll-overview) ----

/** Người thao tác trên bảng lương (tên lấy theo tài khoản; không tìm thấy thì `name` null). */
export interface HrmPayrollActor {
  readonly userId: string;
  readonly name: string | null;
}

/** Tóm tắt một lần tính của kỳ (số liệu theo phạm vi xem của người gọi). */
export interface HrmPayrollRunSummary {
  readonly id: string;
  readonly runNo: number;
  readonly runKind: HrmPayrollRunKind;
  readonly adjustsRunId: string | null;
  readonly status: string;
  readonly calculationVersion: string;
  readonly updatedAt: string;
  readonly calculatedAt: string | null;
  readonly calculatedBy: HrmPayrollActor | null;
  readonly submittedAt: string | null;
  readonly submittedBy: HrmPayrollActor | null;
  readonly approvedAt: string | null;
  readonly approvedBy: HrmPayrollActor | null;
  readonly rejectedBy: HrmPayrollActor | null;
  readonly rejectionReason: string | null;
  readonly reviewNotes: string | null;
  readonly finalizedAt: string | null;
  readonly finalizedBy: HrmPayrollActor | null;
  /** Số nhân viên có kết quả trong lần tính. */
  readonly employeeCount: number;
  readonly totalGross: number;
  readonly totalNet: number;
  /** Lần điều chỉnh đã chốt: tổng chênh lệch thực lĩnh so với bản chốt trước; còn lại null. */
  readonly totalNetDelta: number | null;
  /** Số nhân viên đã ghi nhận chi trả. */
  readonly paidCount: number;
  /** Số phiếu lương đã phát hành. */
  readonly payslipCount: number;
}

export interface HrmPayrollPeriodOverview {
  readonly id: string;
  readonly periodCode: string;
  /** Tháng của kỳ lương (tháng của ngày cuối kỳ), `YYYY-MM`. */
  readonly month: string;
  readonly fromDate: string;
  readonly toDate: string;
  readonly paymentDate: string;
  readonly status: string;
  readonly timesheetPeriodId: string | null;
  readonly updatedAt: string;
  /** Mới nhất trước. Người xem theo đơn vị chỉ thấy lần đã chốt. */
  readonly runs: readonly HrmPayrollRunSummary[];
}

export interface HrmPayrollOverview {
  /** company: `hrm.payroll.read`; unit: chỉ kỳ đã chốt, chỉ nhân viên thuộc cấp (`hrm.payroll.read.unit`). */
  readonly scope: 'company' | 'unit';
  readonly periods: readonly HrmPayrollPeriodOverview[];
}
