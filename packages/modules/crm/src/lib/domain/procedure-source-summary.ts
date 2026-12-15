import { contractDeepLink, quoteDeepLink, salesOrderDeepLink } from '@enterprise-platform/contracts-crm';
import { formatVnd } from './receivables.js';

/**
 * Thông tin nguồn CRM gửi kèm hồ sơ Quy trình (plan mục 17.2, D3-31): tiêu đề, các dòng nhãn - giá trị, đường dẫn về
 * báo giá. Cùng hình dạng với `ProcedureSourceSummary` của contracts Quy trình (JSON gửi qua API nội bộ).
 */
export interface CrmSourceSummaryItem {
  readonly label: string;
  readonly value: string;
  /**
   * `'cost'`: dòng có giá vốn, lợi nhuận, biên. Quy trình chỉ hiện dòng này cho người có quyền xem giá vốn
   * (`crm.quote.cost.read`); người khác thấy hồ sơ như bình thường nhưng không có dòng này.
   */
  readonly restricted?: 'cost';
}

/** Lý do cần duyệt gửi kèm: `cost` là lý do có số giá vốn, biên (cùng nhóm với `restricted: 'cost'`). */
export type SourceReason = string | { readonly message: string; readonly cost?: boolean };

export interface CrmSourceSummary {
  readonly title?: string;
  readonly items: readonly CrmSourceSummaryItem[];
  readonly url?: string;
  readonly urlLabel?: string;
}

/** Giới hạn phía Quy trình (`PROCEDURE_SOURCE_SUMMARY_LIMITS`): vượt thì Quy trình trả 400, nên CRM cắt trước khi gửi. */
export const SOURCE_SUMMARY_LIMITS = {
  items: 30,
  label: 100,
  value: 1000,
  title: 200,
  url: 500,
  urlLabel: 100,
} as const;

export const QUOTE_SOURCE_URL_LABEL = 'Mở báo giá trong Bán hàng';

/** Số liệu PAKD hiện trên thông tin nguồn. */
export interface SourcePlanFigures {
  readonly revenue: number;
  readonly goodsCost: number;
  readonly totalCost: number;
  readonly profit: number;
  readonly marginPercent: number | null;
}

export interface QuoteSourceInput {
  readonly quoteId: string;
  readonly code: string;
  readonly versionNo: number;
  readonly customerName: string;
  readonly opportunityName: string | null;
  readonly ownerName: string | null;
  readonly organizationName: string | null;
  readonly totalAmount: number;
  readonly discountAmount: number;
  readonly discountPercent: number;
  readonly estCost: number;
  readonly marginPercent: number | null;
  readonly reasons: readonly SourceReason[];
  /** PAKD của phiên bản (nếu có). */
  readonly plan: SourcePlanFigures | null;
}

export interface BusinessPlanSourceInput {
  readonly quoteId: string;
  readonly code: string;
  readonly versionNo: number;
  readonly customerName: string;
  readonly ownerName: string | null;
  readonly figures: SourcePlanFigures;
  /** Lý do lệch ngưỡng so với PAKD đã duyệt gần nhất. */
  readonly reasons: readonly SourceReason[];
}

/** `1.234.567 đ`. */
export const moneyText = (value: number): string => `${formatVnd(value)} đ`;

/** `12,5%`; rỗng thì "Chưa tính được". */
export function percentText(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return 'Chưa tính được';
  return `${new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 }).format(value)}%`;
}

const cut = (value: string, max: number): string => {
  const text = value.trim().normalize('NFC');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

/** Dòng lý do: mỗi lý do một dòng; quá số dòng còn lại thì dòng cuối gộp phần còn lại. */
function reasonItems(reasons: readonly SourceReason[], room: number): CrmSourceSummaryItem[] {
  const clean = reasons
    .map((reason) => (typeof reason === 'string' ? { message: reason.trim(), cost: false } : { message: reason.message.trim(), cost: reason.cost === true }))
    .filter((reason) => reason.message);
  const item = (reason: { message: string; cost: boolean }): CrmSourceSummaryItem => ({
    label: 'Lý do cần duyệt',
    value: reason.message,
    ...(reason.cost ? { restricted: 'cost' as const } : {}),
  });
  if (room <= 0 || !clean.length) return [];
  if (clean.length <= room) return clean.map(item);
  const kept = clean.slice(0, room - 1).map(item);
  return [...kept, { label: 'Lý do cần duyệt', value: `Và ${clean.length - kept.length} lý do khác (xem trên báo giá).` }];
}

const costItem = (label: string, value: string): CrmSourceSummaryItem => ({ label, value, restricted: 'cost' });

const planItems = (prefix: string, plan: SourcePlanFigures): CrmSourceSummaryItem[] => [
  { label: `${prefix}Doanh thu`, value: moneyText(plan.revenue) },
  costItem(`${prefix}Giá vốn`, moneyText(plan.goodsCost)),
  costItem(`${prefix}Tổng chi phí`, moneyText(plan.totalCost)),
  costItem(`${prefix}Lợi nhuận`, moneyText(plan.profit)),
  costItem(`${prefix}Biên lợi nhuận`, percentText(plan.marginPercent)),
];

/** Thông tin nguồn của hồ sơ duyệt báo giá (`crm_quote`). */
export function quoteSourceSummary(input: QuoteSourceInput): CrmSourceSummary {
  const head: CrmSourceSummaryItem[] = [
    { label: 'Khách hàng', value: input.customerName },
    ...(input.opportunityName ? [{ label: 'Dự án', value: input.opportunityName }] : []),
    ...(input.ownerName ? [{ label: 'Người phụ trách', value: input.ownerName }] : []),
    ...(input.organizationName ? [{ label: 'Tổ chức báo giá', value: input.organizationName }] : []),
    { label: 'Tổng tiền', value: moneyText(input.totalAmount) },
    { label: 'Chiết khấu', value: `${moneyText(input.discountAmount)} (${percentText(input.discountPercent)})` },
    costItem('Giá vốn ước tính', moneyText(input.estCost)),
    costItem('Biên lợi nhuận ước tính', percentText(input.marginPercent)),
  ];
  const tail = input.plan ? planItems('PAKD - ', input.plan) : [];
  const room = SOURCE_SUMMARY_LIMITS.items - head.length - tail.length;
  return sanitizeSourceSummary({
    title: `Báo giá ${input.code} v${input.versionNo}`,
    items: [...head, ...reasonItems(input.reasons, room), ...tail],
    url: quoteDeepLink(input.quoteId),
    urlLabel: QUOTE_SOURCE_URL_LABEL,
  });
}

/** Thông tin nguồn của hồ sơ duyệt PAKD trình riêng (`crm_business_plan`). */
export function businessPlanSourceSummary(input: BusinessPlanSourceInput): CrmSourceSummary {
  const head: CrmSourceSummaryItem[] = [
    { label: 'Khách hàng', value: input.customerName },
    ...(input.ownerName ? [{ label: 'Người phụ trách', value: input.ownerName }] : []),
    ...planItems('', input.figures),
  ];
  const room = SOURCE_SUMMARY_LIMITS.items - head.length;
  return sanitizeSourceSummary({
    title: `PAKD báo giá ${input.code} v${input.versionNo}`,
    items: [...head, ...reasonItems(input.reasons, room)],
    url: quoteDeepLink(input.quoteId),
    urlLabel: QUOTE_SOURCE_URL_LABEL,
  });
}

/** Đường dẫn nội bộ an toàn như phía Quy trình (`isInternalPath`). */
function internalPath(value: string): boolean {
  if (!value.startsWith('/') || value.startsWith('//')) return false;
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code < 0x20 || code === 0x7f || char === '\\') return false;
  }
  return !/^\/[a-z][a-z0-9+.-]*:\/\//i.test(value);
}

/**
 * Đưa thông tin nguồn về trong giới hạn của Quy trình thay vì để Quy trình từ chối (400 làm hỏng cả lần tạo hồ sơ):
 * cắt chữ quá dài, bỏ dòng thừa và dòng rỗng, bỏ link không phải đường dẫn nội bộ.
 */
export function sanitizeSourceSummary(summary: CrmSourceSummary): CrmSourceSummary {
  const L = SOURCE_SUMMARY_LIMITS;
  const items = summary.items
    .map((item) => ({ label: cut(item.label ?? '', L.label), value: cut(item.value ?? '', L.value), ...(item.restricted === 'cost' ? { restricted: 'cost' as const } : {}) }))
    .filter((item) => item.label)
    .slice(0, L.items);
  const title = cut(summary.title ?? '', L.title);
  const url = (summary.url ?? '').trim();
  const urlOk = !!url && url.length <= L.url && internalPath(url);
  const urlLabel = cut(summary.urlLabel ?? '', L.urlLabel);
  return {
    ...(title ? { title } : {}),
    items,
    ...(urlOk ? { url } : {}),
    ...(urlOk && urlLabel ? { urlLabel } : {}),
  };
}

/** Thông tin nguồn của hồ sơ duyệt hợp đồng bán, đơn bán (`crm_contract_approval`, `crm_order_approval`). */
export function objectApprovalSourceSummary(input: {
  readonly kind: 'CONTRACT' | 'ORDER';
  readonly objectId: string;
  readonly code: string;
  readonly customerName: string;
  readonly ownerName: string | null;
  readonly totalAmount: number;
  readonly extra?: readonly CrmSourceSummaryItem[];
}): CrmSourceSummary {
  const contract = input.kind === 'CONTRACT';
  return sanitizeSourceSummary({
    title: `${contract ? 'Hợp đồng' : 'Đơn bán'} ${input.code}`,
    items: [
      { label: 'Khách hàng', value: input.customerName },
      ...(input.ownerName ? [{ label: 'Người phụ trách', value: input.ownerName }] : []),
      { label: contract ? 'Giá trị hợp đồng' : 'Giá trị đơn', value: moneyText(input.totalAmount) },
      ...(input.extra ?? []),
    ],
    url: contract ? contractDeepLink(input.objectId) : salesOrderDeepLink(input.objectId),
    urlLabel: contract ? 'Mở hợp đồng trong Bán hàng' : 'Mở đơn bán trong Bán hàng',
  });
}
