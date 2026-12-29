import {
  QUOTE_REOPENABLE_STATUSES,
  QUOTE_REVISABLE_STATUSES,
  QUOTE_STATUS_TRANSITIONS,
  type CrmCapabilities,
  type QuoteDetail,
  type QuoteLine,
  type QuoteStatus,
} from '@enterprise-platform/contracts-crm';

/**
 * Logic thuần của màn báo giá: nút nào hiện theo trạng thái phiên bản và quyền.
 * Server kiểm lại mọi thao tác; ở đây chỉ để không hiện nút chắc chắn bị từ chối.
 */

export const QUOTE_STATUS_TONE: Readonly<Record<QuoteStatus, 'neutral' | 'info' | 'success' | 'warning' | 'danger'>> = {
  DRAFT: 'neutral',
  PENDING: 'warning',
  REJECTED: 'danger',
  APPROVED: 'info',
  SENT: 'info',
  ACCEPTED: 'success',
  DECLINED: 'danger',
  EXPIRED: 'neutral',
  SUPERSEDED: 'neutral',
};

export type QuoteUiAction = 'edit' | 'revise' | 'submit' | 'approve' | 'reject' | 'send' | 'accept' | 'decline' | 'reopen';

/** Thao tác hiện được cho phiên bản đang xem. */
/**
 * Hiện nút Xoá báo giá: chỉ có một phiên bản, đang Nháp hoặc Chờ duyệt; người phụ trách (có quyền lập báo giá) hoặc
 * quản trị bán hàng. Máy chủ kiểm lại.
 */
export function canDeleteQuote(
  detail: Pick<QuoteDetail, 'ownerUserId' | 'versions'> & { version: Pick<QuoteDetail['version'], 'status'> },
  capabilities: CrmCapabilities,
  currentUserId?: string,
): boolean {
  if (detail.versions.length !== 1 || !['DRAFT', 'PENDING'].includes(detail.version.status)) return false;
  if (capabilities.isTenantAdmin) return true;
  if (capabilities.canDeleteQuote !== true) return false;
  if (capabilities.canManage) return true;
  return capabilities.canWriteQuote && !!currentUserId && detail.ownerUserId === currentUserId;
}

export function quoteActions(
  detail: Pick<QuoteDetail, 'currentVersion' | 'procedure'> & Partial<Pick<QuoteDetail, 'convertedAt' | 'external'>> & { version: Pick<QuoteDetail['version'], 'versionNo' | 'status' | 'submittedBy'> },
  capabilities: CrmCapabilities,
  currentUserId?: string,
): QuoteUiAction[] {
  const { status, versionNo } = detail.version;
  if (versionNo !== detail.currentVersion) return [];
  const write = capabilities.isTenantAdmin || capabilities.canWriteQuote;
  const approve = capabilities.isTenantAdmin || capabilities.canApproveQuote;
  const next = QUOTE_STATUS_TRANSITIONS[status];
  const actions: QuoteUiAction[] = [];
  if (write && status === 'DRAFT') actions.push('edit', 'submit');
  if (write && QUOTE_REVISABLE_STATUSES.includes(status)) actions.push('revise');
  const link = detail.procedure;
  const viaProcedure = !!link && link.status !== 'CLOSED' && !(link.status === 'FAILED' && !link.instanceId);
  const self = !!currentUserId && detail.version.submittedBy === currentUserId;
  if (approve && status === 'PENDING' && !viaProcedure && !self) actions.push('approve', 'reject');
  if (write && next.includes('SENT')) actions.push('send');
  if (write && next.includes('ACCEPTED')) actions.push('accept', 'decline');
  // Đã chuyển hợp đồng hoặc phiếu Testinghub đã chốt thì máy chủ từ chối nên không hiện.
  const confirmed = detail.external?.externalStatus === 'confirmed';
  if (write && QUOTE_REOPENABLE_STATUSES.includes(status) && !detail.convertedAt && !confirmed) actions.push('reopen');
  return actions;
}

/** Số có dấu cho cột chênh lệch: `+1.000` hoặc `-500`. */
export function signed(value: number, format: (value: number) => string): string {
  if (value === 0) return format(0);
  return `${value > 0 ? '+' : '-'}${format(Math.abs(value))}`;
}

/** Trạng thái báo giá còn đang mở (chưa kết thúc), để báo hạn hiệu lực đã qua. */
const OPEN_STATUSES: readonly QuoteStatus[] = ['DRAFT', 'PENDING', 'APPROVED', 'SENT'];

/** Báo giá còn mở mà hạn hiệu lực (`YYYY-MM-DD`) đã qua ngày `today`: tô đỏ ngày ở danh sách. */
export function isQuoteExpired(quote: { readonly status: QuoteStatus; readonly validUntil: string | null }, today: string): boolean {
  return Boolean(quote.validUntil && OPEN_STATUSES.includes(quote.status) && quote.validUntil < today);
}

/** Dòng hàng hoá chưa có giá vốn trong Kho (dịch vụ không cần giá vốn kho): biên của dòng chưa xác định. */
export function isLineCostMissing(line: Pick<QuoteLine, 'estUnitCost' | 'materialKind'>): boolean {
  return line.estUnitCost === null && line.materialKind !== 'SERVICE';
}

/** Số dòng hàng hoá chưa có giá vốn; > 0 thì lợi nhuận và biên cả báo giá chỉ là phần đã biết, không phải 100%. */
export function countMissingCostLines(lines: readonly Pick<QuoteLine, 'estUnitCost' | 'materialKind'>[]): number {
  return lines.filter(isLineCostMissing).length;
}

/** Các dòng theo thứ tự `ids`, số dòng đánh lại từ 1 (hiện tạm trong lúc chờ lưu); dòng không có trong `ids` giữ ở cuối. */
export function linesInOrder(lines: readonly QuoteLine[], ids: readonly string[]): QuoteLine[] {
  const at = new Map(ids.map((id, index) => [id, index]));
  return [...lines]
    .sort((a, b) => (at.get(a.id) ?? ids.length) - (at.get(b.id) ?? ids.length))
    .map((line, index) => ({ ...line, lineNo: index + 1 }));
}
