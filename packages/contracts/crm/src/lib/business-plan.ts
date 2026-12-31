/**
 * Phương án kinh doanh (PAKD, GĐ D): gắn một phiên bản báo giá, gồm các dòng chi phí và số liệu tính từ báo giá.
 *
 * Doanh thu = thành tiền sau chiết khấu cộng phí vận chuyển thu khách; giá vốn = giá vốn ước tính của hàng cộng
 * chi phí vận chuyển bên bán chịu (đều lấy từ phiên bản báo giá); lợi nhuận = doanh thu trừ giá vốn trừ tổng
 * chi phí của PAKD. Tiền là VND, làm tròn đến đồng theo từng dòng, kiểu xa số 0.
 */

/** Mã loại chi phí; danh sách do công ty cấu hình (`BusinessPlanProcessSettings.costKinds`). */
export type BusinessPlanCostKind = string;
/** Chữ hoa, số, gạch dưới, 2 đến 20 ký tự, bắt đầu bằng chữ; không đổi sau khi tạo. */
export const BUSINESS_PLAN_COST_KIND_CODE = /^[A-Z][A-Z0-9_]{1,19}$/;

/**
 * Cách tính một loại chi phí. Mọi loại đều trừ vào lợi nhuận; `DISCOUNT` còn cộng vào tỷ lệ chiết khấu, `EXTERNAL` cộng vào
 * "Chi phí đối ngoại" (điều kiện riêng ở Quy trình duyệt). Không đổi sau khi tạo loại để số liệu cũ không lệch.
 */
export const BUSINESS_PLAN_COST_TREATMENTS = ['COST', 'DISCOUNT', 'EXTERNAL'] as const;
export type BusinessPlanCostTreatment = (typeof BUSINESS_PLAN_COST_TREATMENTS)[number];
export const BUSINESS_PLAN_COST_TREATMENT_LABELS: Readonly<Record<BusinessPlanCostTreatment, string>> = {
  COST: 'Chi phí thường',
  DISCOUNT: 'Chiết khấu, giảm giá cho khách',
  EXTERNAL: 'Chi phí đối ngoại',
};

export interface BusinessPlanCostKindDef {
  readonly code: BusinessPlanCostKind;
  readonly label: string;
  readonly treatment: BusinessPlanCostTreatment;
  /** Tắt thì không chọn được cho dòng mới; dòng cũ vẫn hiện tên. */
  readonly active: boolean;
}

/** Danh sách khi công ty chưa cấu hình. */
export const DEFAULT_BUSINESS_PLAN_COST_KINDS: readonly BusinessPlanCostKindDef[] = [
  { code: 'DISCOUNT', label: 'Chiết khấu', treatment: 'DISCOUNT', active: true },
  { code: 'PRICE_REDUCTION', label: 'Giảm giá', treatment: 'DISCOUNT', active: true },
  { code: 'SUBCONTRACT', label: 'Thầu phụ', treatment: 'COST', active: true },
  { code: 'OTHER', label: 'Chi phí khác', treatment: 'COST', active: true },
];

export function businessPlanCostKindLabel(kinds: readonly BusinessPlanCostKindDef[], code: BusinessPlanCostKind): string {
  return (
    kinds.find((kind) => kind.code === code)?.label ?? DEFAULT_BUSINESS_PLAN_COST_KINDS.find((kind) => kind.code === code)?.label ?? code
  );
}

export const BUSINESS_PLAN_STATUSES = ['DRAFT', 'PENDING', 'APPROVED', 'REJECTED'] as const;
export type BusinessPlanStatus = (typeof BUSINESS_PLAN_STATUSES)[number];

export const BUSINESS_PLAN_STATUS_LABELS: Readonly<Record<BusinessPlanStatus, string>> = {
  DRAFT: 'Đang soạn',
  PENDING: 'Chờ duyệt',
  APPROVED: 'Đã duyệt',
  REJECTED: 'Từ chối duyệt',
};

/** Số dòng chi phí tối đa của một PAKD. */
export const BUSINESS_PLAN_LINES_MAX = 50;
/** Số tiền tối đa của một dòng chi phí (VND). */
export const BUSINESS_PLAN_AMOUNT_MAX = 1e13;

export interface BusinessPlanCostLine {
  readonly id: string;
  readonly lineNo: number;
  readonly kind: BusinessPlanCostKind;
  readonly description: string | null;
  readonly amount: number;
}

/** Số liệu của PAKD; tiền VND, tỷ lệ là phần trăm. */
export interface BusinessPlanFigures {
  /** Tổng tiền hàng theo giá gốc, trước chiết khấu (mẫu số của tỷ lệ chiết khấu). */
  readonly grossAmount: number;
  readonly revenue: number;
  readonly goodsCost: number;
  /** Chiết khấu của báo giá cộng các dòng chiết khấu, giảm giá của PAKD. */
  readonly discountAmount: number;
  /** Tổng các dòng chi phí của PAKD. */
  readonly extraCostTotal: number;
  readonly totalCost: number;
  readonly profit: number;
  /** Tỷ suất lợi nhuận trên doanh thu (%); rỗng khi doanh thu bằng 0. */
  readonly marginPercent: number | null;
  /** Tỷ lệ chiết khấu trên giá gốc (%). */
  readonly discountPercent: number;
}

/** Số liệu khi người xem không có quyền xem giá vốn, lợi nhuận: chỉ còn doanh thu và tiền hàng. */
export interface BusinessPlanVisibleFigures {
  readonly grossAmount: number;
  readonly revenue: number;
  readonly discountAmount: number;
  readonly discountPercent: number;
}

export interface BusinessPlanRound {
  readonly roundNo: number;
  readonly quoteVersionNo: number;
  readonly via: 'STANDALONE' | 'QUOTE';
  readonly submittedAt: string;
  readonly submittedBy: string;
  readonly decidedAt: string | null;
  readonly decidedBy: string | null;
  readonly decision: 'APPROVED' | 'REJECTED' | null;
  readonly reason: string | null;
  /** Số liệu lúc trình; rỗng khi người xem không có quyền xem giá vốn. */
  readonly figures: BusinessPlanFigures | null;
}

/** So lệch với PAKD đã duyệt gần nhất của báo giá (phiên bản trước). */
export interface BusinessPlanDeviation {
  readonly baselinePlanId: string;
  readonly baselineVersionNo: number;
  readonly mode: BusinessPlanDeviationMode;
  readonly thresholdPercent: number;
  /** Mức lệch bất lợi (%): lợi nhuận giảm bao nhiêu phần trăm, hoặc chiết khấu tăng bao nhiêu điểm phần trăm. */
  readonly deviationPercent: number | null;
  readonly exceeded: boolean;
}

export interface BusinessPlanDetail {
  readonly id: string;
  readonly quoteId: string;
  readonly quoteVersionId: string;
  readonly quoteVersionNo: number;
  readonly status: BusinessPlanStatus;
  /** Số lần sửa, gửi lại khi lưu để chống ghi đè đồng thời. */
  readonly version: number;
  readonly note: string | null;
  /** Người xem có quyền xem giá vốn, lợi nhuận; khi `false`, `figures` rỗng và `lines` rỗng. */
  readonly costVisible: boolean;
  readonly figures: BusinessPlanFigures | null;
  readonly visibleFigures: BusinessPlanVisibleFigures;
  readonly lines: readonly BusinessPlanCostLine[];
  readonly currentRoundNo: number | null;
  readonly submittedAt: string | null;
  readonly submittedBy: string | null;
  readonly decidedAt: string | null;
  readonly decidedBy: string | null;
  readonly decisionReason: string | null;
  /** Mọi vòng duyệt của báo giá (qua các phiên bản), cũ trước. */
  readonly rounds: readonly BusinessPlanRound[];
  /** Sửa được: PAKD đang soạn hoặc bị từ chối, và phiên bản báo giá còn Nháp. */
  readonly editable: boolean;
  /** Lập lại được: PAKD đã duyệt và phiên bản báo giá còn Nháp (đưa về đang soạn để sửa rồi trình lại). */
  readonly reopenable?: boolean;
  /** So với PAKD đã duyệt gần nhất của phiên bản trước; rỗng khi chưa có hoặc không có quyền xem giá vốn. */
  readonly deviation: BusinessPlanDeviation | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BusinessPlanCostLineInput {
  readonly kind: BusinessPlanCostKind;
  readonly description?: string | null;
  readonly amount: number;
}

/** Tạo hoặc sửa PAKD: `version` bắt buộc khi sửa, bỏ khi tạo. */
export interface SaveBusinessPlanRequest {
  readonly version?: number;
  readonly note?: string | null;
  readonly lines?: readonly BusinessPlanCostLineInput[];
  /** Khi tạo: chép dòng chi phí từ PAKD của phiên bản này (cùng báo giá). */
  readonly copyFromVersionNo?: number | null;
}

export interface BusinessPlanVersionRequest {
  readonly version: number;
}

export interface BusinessPlanDecisionRequest extends BusinessPlanVersionRequest {
  readonly reason?: string | null;
}

/** Lập lại PAKD đã duyệt khi báo giá còn Nháp; phải ghi lý do. */
export type BusinessPlanReopenRequest = BusinessPlanDecisionRequest;

// ---------------------------------------------------------------------------
// Quy định của công ty về PAKD (Cấu hình → Quy trình bán hàng)
// ---------------------------------------------------------------------------

/**
 * `OFF`: công ty không dùng PAKD (báo giá đi thẳng trình duyệt); `OPTIONAL`: lập khi cần, đi cùng báo giá (mặc định, như trước);
 * `REQUIRED`: phải có PAKD đã duyệt rồi mới trình duyệt được báo giá.
 */
export const BUSINESS_PLAN_MODES = ['OFF', 'OPTIONAL', 'REQUIRED'] as const;
export type BusinessPlanMode = (typeof BUSINESS_PLAN_MODES)[number];
export const BUSINESS_PLAN_MODE_LABELS: Readonly<Record<BusinessPlanMode, string>> = {
  OFF: 'Không dùng',
  OPTIONAL: 'Tuỳ chọn',
  REQUIRED: 'Bắt buộc duyệt trước báo giá',
};

export interface BusinessPlanProcessSettings {
  readonly mode: BusinessPlanMode;
  /** Chỉ khi `REQUIRED`: áp cho các loại báo giá này; rỗng là mọi loại. */
  readonly requiredQuoteTypeIds: readonly string[];
  /** Chỉ khi `REQUIRED`: áp từ giá trị chưa VAT này trở lên; rỗng là mọi giá trị. */
  readonly requiredMinAmount: number | null;
  /** Tỷ suất lợi nhuận tối thiểu của PAKD (%), để báo "Đảm bảo / Không đảm bảo" và làm điều kiện duyệt; rỗng là không xét. */
  readonly minMarginPercent: number | null;
  readonly costKinds: readonly BusinessPlanCostKindDef[];
}

export const DEFAULT_BUSINESS_PLAN_PROCESS_SETTINGS: BusinessPlanProcessSettings = {
  mode: 'OPTIONAL',
  requiredQuoteTypeIds: [],
  requiredMinAmount: null,
  minMarginPercent: null,
  costKinds: DEFAULT_BUSINESS_PLAN_COST_KINDS,
};

export const BUSINESS_PLAN_COST_KINDS_MAX = 30;

/** Quy định PAKD áp cho một phiên bản báo giá (kèm chi tiết báo giá). */
export interface QuoteBusinessPlanGate {
  readonly mode: BusinessPlanMode;
  /** Phiên bản này phải có PAKD đã duyệt mới trình duyệt được. */
  readonly required: boolean;
  /** Vì sao chưa trình duyệt được báo giá (câu cho người dùng, không kèm số giá vốn); rỗng là không vướng. */
  readonly blocker: string | null;
  /** PAKD trình riêng của phiên bản đang duyệt theo luồng nào; rỗng là duyệt trực tiếp trong Kinh doanh. */
  readonly flowName: string | null;
  /** Phiên bản báo giá có PAKD đã duyệt đang áp dụng: chính phiên bản này, không thì phiên bản trước gần nhất; rỗng là chưa có. */
  readonly approvedVersionNo: number | null;
}

// ---------------------------------------------------------------------------
// Cấu hình so lệch (Cài đặt CRM)
// ---------------------------------------------------------------------------

export const BUSINESS_PLAN_DEVIATION_MODES = ['PROFIT', 'DISCOUNT'] as const;
export type BusinessPlanDeviationMode = (typeof BUSINESS_PLAN_DEVIATION_MODES)[number];

export const BUSINESS_PLAN_DEVIATION_MODE_LABELS: Readonly<Record<BusinessPlanDeviationMode, string>> = {
  PROFIT: 'Theo lợi nhuận',
  DISCOUNT: 'Theo chiết khấu',
};

/**
 * Khi sửa báo giá đã có PAKD đã duyệt (phiên bản mới), so với PAKD đã duyệt gần nhất:
 * `PROFIT`: lợi nhuận giảm quá `thresholdPercent` phần trăm; `DISCOUNT`: tỷ lệ chiết khấu tăng quá
 * `thresholdPercent` điểm phần trăm. Vượt (lớn hơn, không phải bằng) thì buộc trình duyệt lại.
 */
export interface BusinessPlanDeviationSettings {
  readonly mode: BusinessPlanDeviationMode;
  readonly thresholdPercent: number;
}

/** Tenant chưa cấu hình: so theo lợi nhuận, ngưỡng 5% (quyết định P2-D15). */
export const DEFAULT_BUSINESS_PLAN_DEVIATION_SETTINGS: BusinessPlanDeviationSettings = {
  mode: 'PROFIT',
  thresholdPercent: 5,
};

/** Mã lý do cần duyệt của PAKD trong `QuoteApprovalReason`. */
export const BUSINESS_PLAN_APPROVAL_REASON = 'BUSINESS_PLAN';
export const BUSINESS_PLAN_DEVIATION_REASON = 'PLAN_DEVIATION';
