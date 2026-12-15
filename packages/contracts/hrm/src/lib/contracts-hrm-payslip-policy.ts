/**
 * Cài đặt phiếu lương, chốt lương và quyền xem lương theo thứ tự chức vụ (đối chiếu 1Office):
 * - chức vụ thấp hơn không xem, sửa lương của chức vụ cao hơn (bật/tắt; người được chỉ định được miễn);
 * - hạn mở lại (điều chỉnh) sau khi chốt;
 * - nhân viên trao đổi với HR trên phiếu lương trong N ngày từ khi phát hành;
 * - nhân viên chỉ xem phiếu của N tháng gần nhất;
 * - ẩn một số khoản trên phiếu lương;
 * - cảnh báo trước khi chốt (chỉ hiện để người chốt xác nhận, không chặn).
 */

/** Quy tắc cảnh báo khi chốt lương. */
export const HRM_FINALIZE_WARNING_CODES = ['NEGATIVE_NET', 'MISSING_BANK', 'PAY_WITHOUT_WORK', 'CHANGE_VS_PREVIOUS'] as const;
export type HrmFinalizeWarningCode = (typeof HRM_FINALIZE_WARNING_CODES)[number];

export const HRM_FINALIZE_WARNING_LABELS: Readonly<Record<HrmFinalizeWarningCode, string>> = {
  NEGATIVE_NET: 'Thực lĩnh âm',
  MISSING_BANK: 'Chưa có tài khoản ngân hàng',
  PAY_WITHOUT_WORK: 'Có lương nhưng không có công',
  CHANGE_VS_PREVIOUS: 'Thực lĩnh chênh nhiều so với tháng trước',
};

export interface HrmFinalizeWarningSettings {
  readonly negativeNet: boolean;
  readonly missingBank: boolean;
  readonly payWithoutWork: boolean;
  readonly changeVsPrevious: boolean;
  /** Ngưỡng chênh lệch thực lĩnh so với kỳ trước (%), 1..1000. */
  readonly changePercent: number;
}

export interface HrmPayslipPolicySettings {
  /** Chức vụ thấp hơn (thứ tự lớn hơn) không xem, sửa lương và phụ cấp của chức vụ cao hơn. */
  readonly salaryRankRestrict: boolean;
  /** Người dùng được miễn luật trên (xem, sửa lương mọi chức vụ trong phạm vi quyền của mình). */
  readonly salaryRankExemptUserIds: readonly string[];
  /** Số ngày sau khi chốt còn được mở điều chỉnh; null = không giới hạn. */
  readonly reopenWindowDays: number | null;
  /** Số ngày từ khi phát hành nhân viên còn gửi trao đổi; 0 = tắt trao đổi; null = không giới hạn. */
  readonly payslipFeedbackDays: number | null;
  /** Nhân viên chỉ xem phiếu của N tháng gần nhất; null = xem tất cả. */
  readonly payslipHistoryMonths: number | null;
  /** Mã khoản lương không hiện trên phiếu của nhân viên (vẫn tính vào tổng). */
  readonly payslipHiddenItemCodes: readonly string[];
  readonly finalizeWarnings: HrmFinalizeWarningSettings;
}

export type SaveHrmPayslipPolicySettingsPayload = HrmPayslipPolicySettings;

export const HRM_PAYSLIP_POLICY_DEFAULTS: HrmPayslipPolicySettings = {
  salaryRankRestrict: false,
  salaryRankExemptUserIds: [],
  reopenWindowDays: null,
  payslipFeedbackDays: 7,
  payslipHistoryMonths: null,
  payslipHiddenItemCodes: [],
  finalizeWarnings: {
    negativeNet: true,
    missingBank: true,
    payWithoutWork: true,
    changeVsPrevious: true,
    changePercent: 30,
  },
};

/** Thứ tự chức vụ (số nhỏ = cao). Chức danh chưa đặt thứ tự thì không giới hạn. */
export interface HrmPositionRank {
  readonly positionId: string;
  readonly positionName: string;
  readonly unitName: string | null;
  readonly rankOrder: number | null;
  /** Số người đang giữ chức danh. */
  readonly holderCount: number;
}

export interface SaveHrmPositionRanksPayload {
  readonly items: readonly { readonly positionId: string; readonly rankOrder: number | null }[];
}

// ---- Cảnh báo khi chốt ----

export interface HrmFinalizeWarningEmployee {
  readonly employeeId: string;
  readonly fullName: string;
  readonly employeeCode: string | null;
  /** Diễn giải ngắn, ví dụ "Thực lĩnh -1.200.000" hoặc "Tháng trước 10.000.000, tháng này 15.000.000 (+50%)". */
  readonly detail: string;
}

export interface HrmFinalizeWarning {
  readonly code: HrmFinalizeWarningCode;
  readonly label: string;
  readonly employees: readonly HrmFinalizeWarningEmployee[];
}

// ---- Trao đổi trên phiếu lương ----

/** OPEN: nhân viên vừa gửi, chờ HR trả lời. ANSWERED: HR đã trả lời tin cuối. */
export type HrmPayslipFeedbackStatus = 'OPEN' | 'ANSWERED';

export interface HrmPayslipFeedbackMessage {
  readonly id: string;
  readonly side: 'EMPLOYEE' | 'HR';
  readonly authorName: string;
  readonly body: string;
  readonly createdAt: string;
}

/** Tóm tắt trao đổi gắn vào mỗi phiếu ở `my-payslips`. */
export interface HrmPayslipFeedbackSummary {
  readonly status: HrmPayslipFeedbackStatus | null;
  readonly count: number;
  /** Hạn gửi trao đổi (ISO); null = không giới hạn. */
  readonly deadline: string | null;
  readonly canSend: boolean;
}

export interface HrmPayslipFeedbackThread extends HrmPayslipFeedbackSummary {
  readonly payslipId: string;
  readonly messages: readonly HrmPayslipFeedbackMessage[];
}

/** Một dòng ở danh sách trao đổi của HR. */
export interface HrmPayslipFeedbackItem {
  readonly payslipId: string;
  readonly employeeId: string;
  readonly fullName: string;
  readonly employeeCode: string | null;
  readonly departmentName: string | null;
  readonly periodCode: string;
  readonly netSalary: number | null;
  readonly status: HrmPayslipFeedbackStatus;
  readonly count: number;
  readonly lastMessage: string;
  readonly lastSide: 'EMPLOYEE' | 'HR';
  readonly updatedAt: string;
}
