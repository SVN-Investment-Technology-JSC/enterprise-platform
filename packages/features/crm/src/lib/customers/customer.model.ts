import type { CustomerContact, CustomerTimelineEntry } from '@enterprise-platform/contracts-crm';

export interface TimelineHandlers {
  readonly onOpenOpportunity: (id: string) => void;
  readonly onOpenQuote?: (id: string) => void;
  readonly onOpenContract?: (id: string) => void;
  readonly onOpenOrder?: (id: string) => void;
  readonly onOpenWarranty?: (id: string) => void;
}

/**
 * Bấm một mục dòng thời gian thì mở chứng từ nào: hợp đồng, đơn, ca bảo hành, báo giá theo loại mục (khi trang có
 * cách mở), còn lại mở dự án bán hàng nếu mục gắn dự án. Không mở được thì `null` (tiêu đề là chữ thường).
 */
export function timelineTarget(entry: CustomerTimelineEntry, handlers: TimelineHandlers): (() => void) | null {
  const { onOpenContract, onOpenOrder, onOpenWarranty, onOpenQuote, onOpenOpportunity } = handlers;
  if (entry.kind === 'contract' && onOpenContract) return () => onOpenContract(entry.contractId);
  if (entry.kind === 'order' && onOpenOrder) return () => onOpenOrder(entry.orderId);
  if (entry.kind === 'warranty' && onOpenWarranty) return () => onOpenWarranty(entry.caseId);
  if (entry.kind === 'quote' && onOpenQuote) return () => onOpenQuote(entry.quoteId);
  if ('opportunityId' in entry && entry.opportunityId) {
    const opportunityId = entry.opportunityId as string;
    return () => onOpenOpportunity(opportunityId);
  }
  return null;
}

/** Người liên hệ chính; khách chưa đặt ai thì lấy người đầu danh sách. */
export function primaryContactOf(contacts: readonly CustomerContact[]): CustomerContact | undefined {
  return contacts.find((contact) => contact.isPrimary) ?? contacts[0];
}

/** Số nhập từ ô số (chuỗi chuẩn `1500000` hoặc rỗng) thành số gửi API; rỗng là `null`. */
export function numberOrNull(value: string): number | null {
  const text = value.trim();
  if (!text) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}
