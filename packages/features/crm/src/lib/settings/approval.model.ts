import { APPROVAL_MODE_LABELS, type ApprovalBinding, type QuoteApprovalSettings } from '@enterprise-platform/contracts-crm';
import { formatPercent } from '../pricing/pricing.model';

/**
 * Hàm thuần cho thẻ "Duyệt báo giá": bậc hạn mức chiết khấu theo vai trò người lập và các bước của luồng duyệt báo giá
 * để hiện trực quan. Không gọi API; luật thật nằm ở server (`evaluateQuoteApproval`).
 */

export type RoleTier = keyof QuoteApprovalSettings['roleLimits'];

export const ROLE_TIER_LABELS: Readonly<Record<RoleTier, string>> = {
  staff: 'Nhân viên',
  teamLead: 'Trưởng nhóm',
  manager: 'Quản lý',
};

/** Ai thuộc vai trò nào (khớp `quoteRoleTier` ở server). */
export const ROLE_TIER_HINTS: Readonly<Record<RoleTier, string>> = {
  staff: 'Người lập báo giá thông thường',
  teamLead: 'Người có quyền duyệt báo giá',
  manager: 'Người xem toàn bộ dữ liệu CRM, quản trị tenant',
};

export interface RoleLimitStep {
  readonly tier: RoleTier;
  readonly role: string;
  /** "Đến 5%" hoặc "Không giới hạn". */
  readonly value: string;
  readonly note: string;
}

/** Ba bậc hạn mức: vai trò nào tự quyết chiết khấu tới đâu, vượt thì báo giá phải trình duyệt. */
export function roleLimitLadder(limits: QuoteApprovalSettings['roleLimits']): RoleLimitStep[] {
  return (['staff', 'teamLead', 'manager'] as const).map((tier) => {
    const limit = limits[tier];
    return {
      tier,
      role: ROLE_TIER_LABELS[tier],
      value: limit === null ? 'Không giới hạn' : `Đến ${formatPercent(limit)}`,
      note:
        limit === null
          ? 'Chiết khấu bao nhiêu cũng không cần duyệt vì lý do chiết khấu.'
          : `Chiết khấu dòng hoặc bình quân vượt ${formatPercent(limit)} thì phải trình duyệt.`,
    };
  });
}

/** Cảnh báo (không chặn lưu) khi bậc trên có hạn mức thấp hơn bậc dưới: thường là nhập nhầm. */
export function roleLimitWarnings(limits: QuoteApprovalSettings['roleLimits']): string[] {
  const warnings: string[] = [];
  const order: readonly RoleTier[] = ['staff', 'teamLead', 'manager'];
  for (let index = 1; index < order.length; index += 1) {
    const lower = limits[order[index - 1]];
    const upper = limits[order[index]];
    if (lower === null && upper !== null) {
      warnings.push(`${ROLE_TIER_LABELS[order[index]]} có hạn mức nhưng ${ROLE_TIER_LABELS[order[index - 1]].toLowerCase()} không giới hạn.`);
    } else if (lower !== null && upper !== null && upper < lower) {
      warnings.push(`Hạn mức ${ROLE_TIER_LABELS[order[index]].toLowerCase()} (${formatPercent(upper)}) thấp hơn ${ROLE_TIER_LABELS[order[index - 1]].toLowerCase()} (${formatPercent(lower)}).`);
    }
  }
  return warnings;
}

export interface ApprovalFlowStep {
  readonly id: string;
  readonly label: string;
  readonly sub: string;
}

/** Các bước của một báo giá cần duyệt, theo ngưỡng và cách duyệt đang lưu. */
export function quoteApprovalFlow(settings: QuoteApprovalSettings | undefined, binding: ApprovalBinding | undefined): ApprovalFlowStep[] {
  const checks = settings
    ? `Chiết khấu vượt hạn mức vai trò, biên lợi nhuận dưới ${formatPercent(settings.minMarginPercent)}, ghi đè giá, thiếu giá vốn`
    : 'Chiết khấu vượt hạn mức vai trò, biên lợi nhuận thấp, ghi đè giá, thiếu giá vốn';
  const approver = !binding
    ? 'Theo cách duyệt đã chọn'
    : binding.mode === 'PROCEDURE'
      ? `Quy trình: ${binding.procedureDefinitionName ?? 'đã gắn'}`
      : `${APPROVAL_MODE_LABELS.DIRECT}, người có quyền duyệt`;
  return [
    { id: 'submit', label: 'Người lập trình duyệt', sub: 'Báo giá chạm một trong các ngưỡng' },
    { id: 'check', label: 'Hệ thống kiểm ngưỡng', sub: checks },
    { id: 'approve', label: 'Duyệt báo giá', sub: approver },
    { id: 'send', label: 'Gửi khách hàng', sub: 'Sau khi báo giá được duyệt' },
  ];
}
