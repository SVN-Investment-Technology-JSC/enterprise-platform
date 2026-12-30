import {
  BUSINESS_PLAN_APPROVAL_REASON,
  BUSINESS_PLAN_DEVIATION_REASON,
  isQuoteFreeMaterialId,
  type BusinessPlanDeviationSettings,
  type BusinessPlanFigures,
  type BusinessPlanStatus,
  type QuoteApprovalReason,
  type QuoteApprovalSettings,
} from '@enterprise-platform/contracts-crm';
import { comparePlanFigures, type PlanDeviationResult } from './business-plan.js';
import { CrmValidationError } from './crm.error.js';

/**
 * Ngưỡng phê duyệt báo giá (PRC-04, PRC-05): hàm thuần, không DB.
 *
 * Báo giá cần duyệt khi có ít nhất một điều sau:
 * - chiết khấu của một dòng (hoặc bình quân cả báo giá) vượt hạn mức theo vai
 *   trò người gửi;
 * - biên lợi nhuận dưới mức tối thiểu;
 * - có dòng ghi đè giá hoặc chiết khấu;
 * - có dòng hàng tồn kho chưa có giá vốn ước tính (không tính được biên thật);
 * - có dòng tự do, khi cấu hình bật `requireApprovalForFreeLines`.
 *
 * Đúng bằng hạn mức thì không cần duyệt (TC-PRC-24, TC-PRC-26). So sánh trên số
 * nguyên đã nhân theo số chữ số thập phân của cột để tránh sai số nhị phân.
 */

export type QuoteRoleTier = 'staff' | 'teamLead' | 'manager';

export const QUOTE_ROLE_TIER_LABELS: Readonly<Record<QuoteRoleTier, string>> = {
  staff: 'nhân viên',
  teamLead: 'trưởng nhóm',
  manager: 'quản lý',
};

/**
 * Vai trò người lập để chọn hạn mức: thấy toàn bộ (`crm.read.all`, quản trị
 * tenant) là quản lý; có `crm.quote.approve` là trưởng nhóm; còn lại là nhân viên.
 */
export function quoteRoleTier(flags: {
  readonly isTenantAdmin: boolean;
  readonly canReadAll: boolean;
  readonly canApproveQuote: boolean;
}): QuoteRoleTier {
  if (flags.isTenantAdmin || flags.canReadAll) return 'manager';
  if (flags.canApproveQuote) return 'teamLead';
  return 'staff';
}

export interface ApprovalPolicyLine {
  readonly lineNo: number;
  /** Mã giả của dòng tự do (`QUOTE_FREE_LINE_ID_PREFIX`) thì dòng không có giá vốn, không tính biên. */
  readonly materialId?: string;
  readonly materialCode: string;
  readonly materialName?: string;
  readonly materialKind: string;
  readonly discountPercent: number;
  readonly overridden: boolean;
  readonly estUnitCost: number | null;
}

export interface ApprovalPolicyInput {
  readonly settings: QuoteApprovalSettings;
  readonly tier: QuoteRoleTier;
  readonly lines: readonly ApprovalPolicyLine[];
  /** Chiết khấu bình quân trên giá gốc của cả báo giá (%). */
  readonly totalDiscountPercent: number;
  /** Biên lợi nhuận cả báo giá (%); rỗng khi doanh thu bằng 0. */
  readonly marginPercent: number | null;
}

const PERCENT_SCALE = 10_000;
const MARGIN_SCALE = 100;
const scaled = (value: number, scale: number) => Math.round(value * scale);
const percentText = (value: number) => `${Number(value.toFixed(4)).toLocaleString('vi-VN', { maximumFractionDigits: 4 })}%`;

/** Lý do cần duyệt, theo thứ tự dòng; rỗng là duyệt thẳng. */
export function evaluateQuoteApproval(input: ApprovalPolicyInput): QuoteApprovalReason[] {
  const reasons: QuoteApprovalReason[] = [];
  const limit = input.settings.roleLimits[input.tier];
  const tierLabel = QUOTE_ROLE_TIER_LABELS[input.tier];
  const label = (line: ApprovalPolicyLine) => `Dòng ${line.lineNo} (${line.materialCode || line.materialName || 'dòng tự do'})`;

  for (const line of input.lines) {
    if (limit !== null && scaled(line.discountPercent, PERCENT_SCALE) > scaled(limit, PERCENT_SCALE)) {
      reasons.push({
        code: 'DISCOUNT_OVER_LIMIT',
        message: `${label(line)}: Chiết khấu vượt hạn mức vai trò ${tierLabel} (${percentText(line.discountPercent)} > ${percentText(limit)}).`,
      });
    }
    if (line.overridden) {
      reasons.push({ code: 'OVERRIDE', message: `${label(line)}: Có ghi đè giá hoặc chiết khấu.` });
    }
    if (line.materialKind !== 'SERVICE' && line.estUnitCost === null) {
      reasons.push({ code: 'COST_UNKNOWN', message: `${label(line)}: Kho chưa có giá vốn ước tính, không tính được biên lợi nhuận.` });
    }
  }
  const lineDiscountReason = reasons.some((reason) => reason.code === 'DISCOUNT_OVER_LIMIT');
  if (
    !lineDiscountReason &&
    limit !== null &&
    scaled(input.totalDiscountPercent, PERCENT_SCALE) > scaled(limit, PERCENT_SCALE)
  ) {
    reasons.push({
      code: 'TOTAL_DISCOUNT_OVER_LIMIT',
      message: `Chiết khấu bình quân cả báo giá vượt hạn mức vai trò ${tierLabel} (${percentText(input.totalDiscountPercent)} > ${percentText(limit)}).`,
    });
  }
  const freeLines = input.settings.requireApprovalForFreeLines ? input.lines.filter((line) => isQuoteFreeMaterialId(line.materialId)) : [];
  if (freeLines.length) {
    reasons.push({
      code: 'FREE_LINE',
      message: `Báo giá có dòng tự do (dòng ${freeLines.map((line) => line.lineNo).join(', ')}) nên phải duyệt.`,
    });
  }
  // Dòng tự do không có giá vốn nên không vào biên; báo giá chỉ toàn dòng tự do thì không có biên để so với mức tối thiểu.
  if (input.lines.some((line) => !isQuoteFreeMaterialId(line.materialId))) {
    if (input.marginPercent === null) {
      // Thiếu giá vốn đã có lý do COST_UNKNOWN riêng ở từng dòng; chỉ báo "doanh thu bằng 0" khi đúng là vậy.
      if (!reasons.some((reason) => reason.code === 'COST_UNKNOWN')) {
        reasons.push({ code: 'MARGIN_BELOW_MIN', message: 'Không xác định được biên lợi nhuận (doanh thu bằng 0).' });
      }
    } else if (scaled(input.marginPercent, MARGIN_SCALE) < scaled(input.settings.minMarginPercent, MARGIN_SCALE)) {
      reasons.push({
        code: 'MARGIN_BELOW_MIN',
        message: `Biên lợi nhuận dưới mức tối thiểu (${percentText(input.marginPercent)} < ${percentText(input.settings.minMarginPercent)}).`,
      });
    }
  }
  return reasons;
}

/** Kiểm và chuẩn hoá cấu hình ngưỡng duyệt người quản trị nhập. */
export function normalizeQuoteApprovalSettings(value: unknown): QuoteApprovalSettings {
  const source = (value ?? {}) as { roleLimits?: Record<string, unknown>; minMarginPercent?: unknown; requireApprovalForFreeLines?: unknown };
  const freeLines = source.requireApprovalForFreeLines ?? false;
  if (typeof freeLines !== 'boolean') {
    throw new CrmValidationError('INVALID_VALUE', 'Lựa chọn duyệt báo giá có dòng tự do không hợp lệ.');
  }
  const limit = (raw: unknown, label: string): number | null => {
    if (raw === null || raw === undefined || raw === '') return null;
    return percent(raw, `Hạn mức chiết khấu của ${label}`);
  };
  const limits = source.roleLimits ?? {};
  return {
    roleLimits: {
      staff: limit(limits['staff'], 'nhân viên'),
      teamLead: limit(limits['teamLead'], 'trưởng nhóm'),
      manager: limit(limits['manager'], 'quản lý'),
    },
    minMarginPercent: percent(source.minMarginPercent, 'Biên lợi nhuận tối thiểu'),
    requireApprovalForFreeLines: freeLines,
  };
}

function percent(raw: unknown, label: string): number {
  const number = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  if (typeof number !== 'number' || !Number.isFinite(number) || number < 0 || number > 100) {
    throw new CrmValidationError('INVALID_NUMBER', `${label} phải là số từ 0 đến 100.`);
  }
  if (Math.abs(Number(number.toFixed(2)) - number) > 1e-9) {
    throw new CrmValidationError('INVALID_NUMBER', `${label} tối đa 2 chữ số thập phân.`);
  }
  return number;
}

// ---------------------------------------------------------------------------
// Phương án kinh doanh (PAKD, GĐ D)
// ---------------------------------------------------------------------------

export interface PlanApprovalInput {
  /** PAKD gắn phiên bản đang gửi duyệt; rỗng khi chưa lập. */
  readonly plan: { readonly status: BusinessPlanStatus } | null;
  /** Số liệu hiện tại của phiên bản (có PAKD thì kèm chi phí PAKD, chưa có thì kế thừa chi phí của PAKD đã duyệt). */
  readonly current: Pick<BusinessPlanFigures, 'profit' | 'discountPercent'> | null;
  /** PAKD đã duyệt gần nhất của các phiên bản trước; rỗng khi báo giá chưa có PAKD đã duyệt. */
  readonly baseline: Pick<BusinessPlanFigures, 'profit' | 'discountPercent'> | null;
  readonly settings: BusinessPlanDeviationSettings;
}

export interface PlanDeviationEvaluation {
  readonly result: PlanDeviationResult | null;
  readonly reasons: QuoteApprovalReason[];
}

/**
 * Lý do cần duyệt do PAKD (P2D-04, P2D-05):
 *
 * - có PAKD đang soạn thì phải được duyệt cùng báo giá (`BUSINESS_PLAN`); PAKD đã duyệt thì không cần thêm;
 * - phiên bản mới so với PAKD đã duyệt gần nhất của báo giá: vượt ngưỡng cấu hình thì buộc trình lại
 *   (`PLAN_DEVIATION`). So với bản đã duyệt gần nhất chứ không phải bản liền trước, nên sửa nhỏ nhiều lần
 *   vẫn dồn lệch và bị chặn.
 *
 * PAKD đang chờ duyệt hay bị từ chối là lỗi 409 ở service, không phải lý do.
 */
export function evaluatePlanApproval(input: PlanApprovalInput): PlanDeviationEvaluation {
  const reasons: QuoteApprovalReason[] = [];
  if (input.plan?.status === 'DRAFT') {
    reasons.push({ code: BUSINESS_PLAN_APPROVAL_REASON, message: 'Báo giá có phương án kinh doanh kèm theo, cần được duyệt.' });
  }
  let result: PlanDeviationResult | null = null;
  if (input.baseline && input.current) {
    result = comparePlanFigures(input.settings.mode, input.baseline, input.current, input.settings.thresholdPercent);
    if (result.exceeded) {
      const threshold = percentText(input.settings.thresholdPercent);
      const amount = result.deviationPercent === null ? 'không còn lợi nhuận' : percentText(result.deviationPercent);
      reasons.push({
        code: BUSINESS_PLAN_DEVIATION_REASON,
        message:
          input.settings.mode === 'PROFIT'
            ? `Lợi nhuận giảm ${amount} so với phương án kinh doanh đã duyệt (vượt ngưỡng ${threshold}).`
            : `Chiết khấu tăng ${amount} (điểm phần trăm) so với phương án kinh doanh đã duyệt (vượt ngưỡng ${threshold}).`,
      });
    }
  }
  return { result, reasons };
}
