/**
 * Phụ lục hợp đồng lao động theo chuẩn 1Office, thao tác gọn: phụ lục mang NỘI DUNG THAY ĐỔI có cấu trúc (lương / phụ cấp,
 * vị trí, thời hạn / loại hợp đồng, điều khoản khác) thay vì một ô ghi chú.
 *
 * Vòng đời: nháp (DRAFT) → đã ký (ACTIVE) → huỷ (CANCELLED). Khi ký:
 *   - Lương / phụ cấp: tạo mức lương mới và phụ cấp riêng của nhân viên từ ngày hiệu lực của phụ lục (máy tính lương đọc từ
 *     đó, lịch sử trước ngày đó giữ nguyên). Phụ lục do quyết định nhân sự sinh ra không ghi lại lương vì quyết định đã áp.
 *   - Thời hạn / loại hợp đồng: ngày hết hạn (và loại) của hợp đồng gốc đổi theo phụ lục; cảnh báo hết hạn dùng ngày mới.
 *   - Vị trí, điều khoản khác: ghi nhận trên phụ lục (đổi chức danh trên sơ đồ tổ chức đi qua quyết định nhân sự).
 * Huỷ phụ lục đã ký trả cơ sở lương, phụ cấp và thời hạn về như trước khi ký.
 */

export const HRM_AMENDMENT_CHANGE_KINDS = ['SALARY', 'POSITION', 'TERM', 'OTHER'] as const;
export type HrmAmendmentChangeKind = (typeof HRM_AMENDMENT_CHANGE_KINDS)[number];
export const HRM_AMENDMENT_CHANGE_LABELS: Readonly<Record<HrmAmendmentChangeKind, string>> = {
  SALARY: 'Lương, phụ cấp',
  POSITION: 'Vị trí, nơi làm việc',
  TERM: 'Thời hạn, loại hợp đồng',
  OTHER: 'Điều khoản khác',
};

/** Loại hợp đồng gốc (không gồm phụ lục). */
export const HRM_CONTRACT_TYPES = ['PROBATION', 'DEFINITE', 'INDEFINITE'] as const;
export const HRM_CONTRACT_TYPE_LABELS: Readonly<Record<string, string>> = {
  PROBATION: 'Thử việc',
  DEFINITE: 'Xác định thời hạn',
  INDEFINITE: 'Không xác định thời hạn',
  AMENDMENT: 'Phụ lục',
};

export const HRM_CONTRACT_STATUS_LABELS: Readonly<Record<string, string>> = {
  DRAFT: 'Nháp',
  ACTIVE: 'Đang hiệu lực',
  EXPIRED: 'Hết hạn',
  TERMINATED: 'Đã chấm dứt',
  CANCELLED: 'Đã huỷ',
};
/** Nhãn trạng thái của riêng phụ lục (ACTIVE = đã ký). */
export const HRM_AMENDMENT_STATUS_LABELS: Readonly<Record<string, string>> = {
  DRAFT: 'Nháp',
  ACTIVE: 'Đã ký',
  EXPIRED: 'Hết hạn',
  TERMINATED: 'Đã kết thúc',
  CANCELLED: 'Đã huỷ',
};

/** Một khoản phụ cấp đổi theo phụ lục. `toAmount` null = bỏ khoản. Số tiền null khi người xem không được xem lương. */
export interface HrmAmendmentAllowanceChange {
  readonly payItemId: string;
  readonly payItemName?: string | null;
  /** Mức hàng tháng lúc lập phụ lục (null: chưa có khoản này). */
  readonly fromAmount?: number | null;
  readonly toAmount: number | null;
}

export interface HrmAmendmentSalaryChange {
  /** Mức lương đang áp lúc lập phụ lục. */
  readonly fromBaseSalary?: number | null;
  /** Mức lương mới; null = giữ nguyên lương (chỉ đổi phụ cấp). */
  readonly baseSalary: number | null;
  readonly allowances: readonly HrmAmendmentAllowanceChange[];
}

export interface HrmAmendmentPositionChange {
  readonly positionName?: string | null;
  readonly unitName?: string | null;
  readonly workplace?: string | null;
  readonly workForm?: string | null;
  readonly workingHours?: string | null;
}

export interface HrmAmendmentTermChange {
  /** Ngày hết hạn của hợp đồng trước phụ lục. */
  readonly fromEffectiveTo?: string | null;
  /** Ngày hết hạn mới; null = không thời hạn. */
  readonly effectiveTo: string | null;
  readonly fromContractType?: string | null;
  /** Loại hợp đồng mới (đổi loại, ví dụ thử việc → xác định thời hạn); null/vắng = giữ loại. */
  readonly contractType?: string | null;
}

/** Nội dung thay đổi của phụ lục; chỉ các phần có trong `kinds` mang ý nghĩa. */
export interface HrmContractAmendmentChanges {
  readonly kinds: readonly HrmAmendmentChangeKind[];
  readonly salary?: HrmAmendmentSalaryChange | null;
  readonly position?: HrmAmendmentPositionChange | null;
  readonly term?: HrmAmendmentTermChange | null;
  readonly otherTerms?: string | null;
  /** Phụ lục do quyết định nhân sự sinh ra: lương / phụ cấp do chính quyết định áp, phụ lục chỉ ghi nhận. */
  readonly salaryAppliedByDecision?: boolean;
}

/** Thân `POST contracts/:id/amendments`. Bỏ trống `contractCode` để hệ thống cấp `<số HĐ>/PL01`, `/PL02`... */
export interface CreateContractAmendmentRequest {
  readonly expectedUpdatedAt: string;
  readonly contractCode?: string | null;
  readonly signDate?: string | null;
  readonly effectiveFrom: string;
  /** DRAFT: lưu nháp. ACTIVE (mặc định): ký luôn, áp dụng thay đổi. */
  readonly status?: 'DRAFT' | 'ACTIVE';
  readonly kinds: readonly HrmAmendmentChangeKind[];
  readonly salary?: {
    readonly baseSalary?: number | null;
    readonly allowances?: readonly { readonly payItemId: string; readonly amount: number | null }[];
  } | null;
  readonly position?: HrmAmendmentPositionChange | null;
  readonly term?: { readonly effectiveTo: string | null; readonly contractType?: string | null } | null;
  readonly otherTerms?: string | null;
  /** Lý do lập phụ lục (tuỳ chọn khi đã chọn nội dung thay đổi). */
  readonly reason?: string | null;
  readonly fileUrl?: string | null;
}

/** Thân `PATCH contracts/:id` cho phụ lục nháp: gửi phần muốn đổi. */
export type UpdateContractAmendmentRequest = Partial<Omit<CreateContractAmendmentRequest, 'status' | 'expectedUpdatedAt'>> & {
  readonly expectedUpdatedAt: string;
};

/** Thân `POST contracts/:id/cancel` (chỉ phụ lục). */
export interface CancelContractAmendmentRequest {
  readonly expectedUpdatedAt: string;
  readonly reason: string;
}

/** `GET contracts/:id/amendment-context`: điền sẵn form lập phụ lục. Phần tiền null khi người xem không được xem lương. */
export interface HrmContractAmendmentContext {
  readonly contractId: string;
  readonly suggestedCode: string;
  readonly contractType: string;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
  readonly seesSalary: boolean;
  readonly canSetSalary: boolean;
  readonly baseSalary: number | null;
  readonly allowances: readonly { readonly payItemId: string; readonly name: string; readonly amount: number | null }[];
  readonly allowanceItems: readonly { readonly id: string; readonly name: string }[];
}

/** Quyết định nhân sự tự sinh phụ lục khi áp dụng: DRAFT = phụ lục nháp để HR ký sau, SIGNED = ký luôn. */
export const HRM_DECISION_AMENDMENT_MODES = ['DRAFT', 'SIGNED'] as const;
export type HrmDecisionAmendmentMode = (typeof HRM_DECISION_AMENDMENT_MODES)[number];

const PL_SUFFIX = /\/PL(\d+)$/i;

/**
 * Số phụ lục kế tiếp của hợp đồng: `<số HĐ>/PL01`, `/PL02`... theo số lớn nhất đã dùng (kể cả phụ lục đã huỷ, để không cấp
 * lại số đã ký). `existing`: số của mọi phụ lục cùng hợp đồng gốc.
 */
export function nextAmendmentCode(parentCode: string, existing: readonly string[]): string {
  const base = parentCode.trim();
  let max = 0;
  for (const code of existing) {
    const trimmed = code.trim();
    if (!trimmed.toLowerCase().startsWith(`${base.toLowerCase()}/pl`)) continue;
    const match = PL_SUFFIX.exec(trimmed);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `${base}/PL${String(max + 1).padStart(2, '0')}`;
}
