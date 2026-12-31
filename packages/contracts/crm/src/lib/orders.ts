import type { ObjectApprovalInfo } from './approval-flow.js';
/**
 * Đơn bán, kế hoạch giao nhiều đợt, chuyển báo giá thành hợp đồng và đơn (GĐ4).
 *
 * Máy trạng thái đơn theo mục 5.4 kế hoạch. Xác nhận đơn giữ hàng ở Kho (tất
 * cả hoặc không, Q4); mỗi đợt giao tạo một yêu cầu xuất nháp ở Kho; Kho ghi sổ
 * thì phát `inventory.stock.issued` và Bán hàng cập nhật số đã giao, serial,
 * giá vốn thực tế.
 */
import type { CrmHistoryEntry, CrmReservationStatus } from './contracts.js';
import type { AppliedDiscountPolicy, PriceSource, PricingStatus } from './pricing.js';
import type { QuoteShipping } from './quotes.js';
import type { OrderCreditRequest, OrderReceivableBalance } from './receivables.js';

export const SALES_ORDER_SOURCES = ['QUOTE', 'CONTRACT', 'DIRECT'] as const;
export type SalesOrderSource = (typeof SALES_ORDER_SOURCES)[number];

export const SALES_ORDER_SOURCE_LABELS: Readonly<Record<SalesOrderSource, string>> = {
  QUOTE: 'Từ báo giá',
  CONTRACT: 'Từ hợp đồng',
  DIRECT: 'Trực tiếp',
};

export const SALES_ORDER_STATUSES = [
  'DRAFT',
  'CREDIT_PENDING',
  'CONFIRMED',
  'DELIVERING',
  'PARTIAL',
  'DELIVERED',
  'DONE',
  'CANCELLED',
] as const;
export type SalesOrderStatus = (typeof SALES_ORDER_STATUSES)[number];

export const SALES_ORDER_STATUS_LABELS: Readonly<Record<SalesOrderStatus, string>> = {
  DRAFT: 'Nháp',
  CREDIT_PENDING: 'Chờ duyệt hạn mức',
  CONFIRMED: 'Đã xác nhận',
  // Đã yêu cầu xuất kho, Kho chưa ghi sổ (đơn đã có phần giao thì hiện "Đang giao", xem `salesOrderStatusLabel`).
  DELIVERING: 'Chờ kho xuất',
  PARTIAL: 'Đã giao một phần',
  DELIVERED: 'Đã giao đủ',
  DONE: 'Hoàn tất',
  CANCELLED: 'Huỷ',
};

/**
 * Nhãn trạng thái đơn theo tiến độ: Đang giao (DELIVERING) khi chưa có gì được xuất là "Chờ kho xuất", đã có phần
 * giao (yêu cầu xuất thêm sau khi giao một phần) là "Đang giao". Trạng thái khác theo `SALES_ORDER_STATUS_LABELS`.
 */
export function salesOrderStatusLabel(status: SalesOrderStatus, anyDelivered?: boolean | null): string {
  if (status === 'DELIVERING' && anyDelivered) return 'Đang giao';
  return SALES_ORDER_STATUS_LABELS[status];
}

/**
 * Bảng chuyển trạng thái (mục 5.4). Đang giao, Đã giao một phần, Đã giao đủ do
 * kết quả xuất kho của Kho quyết định; Hoàn tất khi đã giao đủ và còn phải thu
 * bằng 0 (Q8) hoặc đóng tay có lý do.
 */
export const SALES_ORDER_STATUS_TRANSITIONS: Readonly<Record<SalesOrderStatus, readonly SalesOrderStatus[]>> = {
  DRAFT: ['CONFIRMED', 'CREDIT_PENDING', 'CANCELLED'],
  CREDIT_PENDING: ['CONFIRMED', 'DRAFT', 'CANCELLED'],
  CONFIRMED: ['DELIVERING', 'CANCELLED'],
  DELIVERING: ['PARTIAL', 'DELIVERED', 'CANCELLED'],
  PARTIAL: ['DELIVERING', 'DELIVERED', 'CANCELLED'],
  // Đã giao đủ vẫn huỷ được: hàng đã xuất được nhập trả (quản lý kinh doanh xác nhận), dịch vụ đã giao giữ công nợ.
  DELIVERED: ['DONE', 'CANCELLED'],
  DONE: [],
  CANCELLED: [],
};

export const DELIVERY_STATUSES = ['PLANNED', 'REQUESTED', 'ISSUED', 'CANCELLED', 'REVERSED'] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export const DELIVERY_STATUS_LABELS: Readonly<Record<DeliveryStatus, string>> = {
  PLANNED: 'Kế hoạch',
  REQUESTED: 'Chờ kho xuất',
  ISSUED: 'Đã xuất kho',
  CANCELLED: 'Đã huỷ',
  REVERSED: 'Đã đảo',
};

/** Nhãn của đợt Kế hoạch mà yêu cầu xuất gần nhất bị huỷ (Kho huỷ chứng từ, hoặc người bán rút yêu cầu). */
export const DELIVERY_ISSUE_CANCELLED_LABEL = 'Kho đã huỷ';

/**
 * Nhập trả hàng của đợt đã xuất kho khi đơn bị huỷ: Bán hàng yêu cầu Kho lập phiếu nhập trả nháp theo chứng từ xuất
 * của đợt (REQUESTED), thủ kho ghi sổ (POSTED) hoặc huỷ phiếu (CANCELLED).
 */
export const DELIVERY_RETURN_STATUSES = ['REQUESTED', 'POSTED', 'CANCELLED'] as const;
export type DeliveryReturnStatus = (typeof DELIVERY_RETURN_STATUSES)[number];

export const DELIVERY_RETURN_STATUS_LABELS: Readonly<Record<DeliveryReturnStatus, string>> = {
  REQUESTED: 'Chờ nhập trả',
  POSTED: 'Đã nhập trả',
  CANCELLED: 'Kho huỷ phiếu nhập trả',
};

/** Đợt đã nhập trả một phần (còn hàng chưa trả): nhãn khi đợt còn Đã xuất kho mà phiếu nhập trả gần nhất đã ghi sổ. */
export const DELIVERY_PARTLY_RETURNED_LABEL = 'Đã nhập trả một phần';

/**
 * Nhãn trạng thái của đợt có tính phần nhập trả: đợt trả hết (REVERSED sau nhập trả) là "Đã nhập trả", đợt còn Đã xuất
 * kho mà đang chờ nhập trả, đã trả một phần hay Kho huỷ phiếu thì theo trạng thái nhập trả; còn lại theo
 * `DELIVERY_STATUS_LABELS`. Không xét nhãn "Kho đã huỷ" của đợt Kế hoạch (giao diện tự thêm).
 */
export function deliveryReturnLabel(delivery: Pick<DeliveryPlan, 'status' | 'returnStatus'>): string | null {
  if (!delivery.returnStatus) return null;
  if (delivery.status === 'REVERSED' && delivery.returnStatus === 'POSTED') return DELIVERY_RETURN_STATUS_LABELS.POSTED;
  if (delivery.status !== 'ISSUED' && delivery.status !== 'CANCELLED') return null;
  if (delivery.returnStatus === 'POSTED') return DELIVERY_PARTLY_RETURNED_LABEL;
  return DELIVERY_RETURN_STATUS_LABELS[delivery.returnStatus];
}

/** Số hàng kho còn ở phía khách của đợt (đã giao trừ đã nhập trả); dịch vụ không tính. */
export function deliveryReturnableQuantity(delivery: Pick<DeliveryPlan, 'lines'>): number {
  const total = delivery.lines.reduce((sum, line) => (line.materialKind === 'SERVICE' ? sum : sum + line.deliveredQuantity), 0);
  return Math.round(total * 1000) / 1000;
}

/**
 * Đợt cần nhập trả khi huỷ đơn: đợt Đã xuất kho có chứng từ xuất, còn hàng kho ở phía khách, chưa có yêu cầu nhập trả
 * đang chờ (đợt Kho xuất cho đơn hoặc đợt đã huỷ thì đã tự yêu cầu nhập trả). Dùng chung cho kiểm tra ở API (cần quản lý
 * kinh doanh, cần xác nhận) và hộp thoại huỷ đơn.
 */
export function deliveriesToReturn<T extends Pick<DeliveryPlan, 'status' | 'issueDocumentId' | 'returnStatus' | 'lines'>>(
  order: { readonly deliveries: readonly T[] },
): T[] {
  return order.deliveries.filter(
    (delivery) =>
      delivery.status === 'ISSUED' && !!delivery.issueDocumentId && delivery.returnStatus !== 'REQUESTED' && deliveryReturnableQuantity(delivery) > 0,
  );
}

/**
 * Yêu cầu nhập trả lại được cho một đợt (`POST v1/orders/:id/deliveries/:deliveryId/request-return`): đơn đã huỷ, đợt
 * như `deliveriesToReturn` (còn hàng sau lần nhập trả một phần, hoặc Kho đã huỷ phiếu nhập trả).
 */
export function canRequestDeliveryReturn(
  order: Pick<SalesOrderDetail, 'status'>,
  delivery: Pick<DeliveryPlan, 'status' | 'issueDocumentId' | 'returnStatus' | 'lines'>,
): boolean {
  return order.status === 'CANCELLED' && deliveriesToReturn({ deliveries: [delivery] }).length > 0;
}

/** Nguồn phần giữ hàng của dòng đơn: giữ riêng cho đơn, hay dùng phần hợp đồng đã giữ. */
export const RESERVATION_SOURCES = ['ORDER', 'CONTRACT'] as const;
export type ReservationSource = (typeof RESERVATION_SOURCES)[number];

/** Số dòng tối đa của một đơn. */
export const SALES_ORDER_LINES_MAX = 200;
/** Số đợt giao tối đa của một đơn. */
export const DELIVERY_PLANS_MAX = 50;
/** Hạn giữ hàng mặc định tính từ lúc xác nhận (Q12), khi chưa cấu hình `reservation.holdDays`. */
export const DEFAULT_RESERVATION_HOLD_DAYS = 7;
/** Đơn có ngày giao dự kiến: giữ tới ngày đó cộng chừng này ngày (Q12). */
export const RESERVATION_AFTER_DELIVERY_DAYS = 2;
/** Đợt giao mặc định khi chuyển báo giá: sau hôm nay chừng này ngày. */
export const DEFAULT_DELIVERY_LEAD_DAYS = 7;

/** Sự kiện outbox (skill `erp-events`). */
export const CRM_DELIVERY_LATE = 'crm.delivery.late';
export const CRM_ORDER_RESERVATION_LOST = 'crm.order.reservation-lost';
/** Kho đã ghi sổ xuất một đợt giao (đợt sang Đã xuất kho): báo người phụ trách đơn. */
export const CRM_DELIVERY_ISSUED = 'crm.delivery.issued';
/** Yêu cầu xuất của đợt bị Kho huỷ (thủ kho huỷ chứng từ nháp): đợt về Kế hoạch, báo người phụ trách đơn. */
export const CRM_DELIVERY_ISSUE_CANCELLED = 'crm.delivery.issue-cancelled';

/** Đã yêu cầu Kho nhập trả hàng của một đợt (Kho đã lập phiếu nhập trả nháp): báo người phụ trách đơn. */
export const CRM_DELIVERY_RETURN_REQUESTED = 'crm.delivery.return-requested';
/**
 * Cùng lúc với `crm.delivery.return-requested`: báo thủ kho (người có quyền ghi phiếu Kho) có phiếu nhập trả nháp cần
 * ghi sổ khi hàng về; link mở màn Kho (thủ kho có thể không có quyền Bán hàng). Payload như `CrmDeliveryReturnPayload`,
 * `deepLink` trỏ sang Kho.
 */
export const CRM_DELIVERY_RETURN_PENDING_WAREHOUSE = 'crm.delivery.return-pending-warehouse';
/** Link màn yêu cầu từ đơn bán của Kho (phiếu nhập trả từ đơn bán đã huỷ nằm ở đây). */
export const INVENTORY_SALES_REQUESTS_DEEP_LINK = '/modules/inventory#issue-requests';
/** Kho đã ghi sổ phiếu nhập trả của một đợt: số đã giao giảm, công nợ ghi bút đảo; báo người phụ trách đơn. */
export const CRM_DELIVERY_RETURNED = 'crm.delivery.returned';
/** Thủ kho huỷ phiếu nhập trả nháp của một đợt: hàng vẫn ở phía khách, công nợ giữ nguyên; báo người phụ trách đơn. */
export const CRM_DELIVERY_RETURN_CANCELLED = 'crm.delivery.return-cancelled';

/** Chung của ba sự kiện nhập trả (`crm.delivery.return-requested`, `.returned`, `.return-cancelled`). */
export interface CrmDeliveryReturnPayload {
  readonly orderId: string;
  readonly orderCode: string;
  readonly deliveryId: string;
  readonly deliveryCode: string;
  /** Chứng từ xuất gốc của đợt. */
  readonly issueDocumentId: string | null;
  readonly issueDocumentCode: string | null;
  /** Phiếu nhập trả ở Kho. */
  readonly returnDocumentId: string;
  readonly returnDocumentCode: string | null;
  /** Số lượng hàng kho trên phiếu (đã ghi sổ với `.returned`). */
  readonly quantity: number | null;
  readonly ownerUserId: string;
  /** Người yêu cầu (Bán hàng) hoặc thủ kho ghi sổ, huỷ; null khi hệ thống. */
  readonly actorUserId: string | null;
  readonly recipientUserIds: readonly string[];
  readonly summary: string;
  readonly deepLink: string;
}

/** `crm.delivery.issued`. `attention`: Kho xuất cho đơn hoặc đợt đã huỷ, không ghi công nợ, cần xử lý tay. */
export interface CrmDeliveryIssuedPayload {
  readonly orderId: string;
  readonly orderCode: string;
  readonly deliveryId: string;
  readonly deliveryCode: string;
  readonly documentId: string;
  readonly documentCode: string | null;
  readonly attention: boolean;
  readonly ownerUserId: string;
  /** Người dùng Kho ghi sổ; null khi hệ thống. */
  readonly actorUserId: string | null;
  readonly recipientUserIds: readonly string[];
  readonly title: string;
  readonly summary: string;
  readonly deepLink: string;
}

/** `crm.delivery.issue-cancelled`. */
export interface CrmDeliveryIssueCancelledPayload {
  readonly orderId: string;
  readonly orderCode: string;
  readonly deliveryId: string;
  readonly deliveryCode: string;
  readonly documentId: string;
  readonly documentCode: string | null;
  readonly ownerUserId: string;
  /** Thủ kho huỷ; null khi đối soát tự phát hiện. */
  readonly actorUserId: string | null;
  readonly recipientUserIds: readonly string[];
  readonly summary: string;
  readonly deepLink: string;
}

export interface CrmDeliveryLatePayload {
  readonly orderId: string;
  readonly orderCode: string;
  readonly deliveryId: string;
  readonly deliveryCode: string;
  readonly plannedDate: string;
  readonly ownerUserId: string;
  readonly actorUserId: null;
  readonly recipientUserIds: readonly string[];
  readonly summary: string;
  readonly deepLink: string;
}

/** Kho báo phần giữ hàng đã hết hạn khi đơn hoặc hợp đồng còn mở: báo người phụ trách. */
export interface CrmReservationLostPayload {
  readonly orderId: string | null;
  readonly contractId: string | null;
  readonly code: string;
  readonly reservationCode: string;
  readonly actorUserId: null;
  readonly recipientUserIds: readonly string[];
  readonly summary: string;
  readonly deepLink: string;
}

/** Đường dẫn mở chứng từ kho trên màn Kho (chỉ hiện cho người vào được Kho). */
export function inventoryDocumentDeepLink(documentId: string): string {
  return `/modules/inventory#stock/movements/${encodeURIComponent(documentId)}`;
}

/** Đường dẫn mở đơn bán trên giao diện (thông báo, dòng thời gian). */
export function salesOrderDeepLink(orderId: string): string {
  return `/modules/crm#orders/${encodeURIComponent(orderId)}`;
}

// ---------------------------------------------------------------------------
// Dữ liệu đơn bán
// ---------------------------------------------------------------------------

export interface SalesOrderLine {
  readonly id: string;
  readonly lineNo: number;
  readonly materialId: string;
  readonly materialCode: string;
  readonly materialName: string;
  readonly unit: string;
  /** STOCK hoặc SERVICE; dịch vụ không giữ hàng, không xuất kho. */
  readonly materialKind: string;
  readonly category: string | null;
  readonly quantity: number;
  readonly listPrice: number;
  readonly priceSource: PriceSource;
  readonly priceReferenceCode: string | null;
  readonly appliedPolicies: readonly AppliedDiscountPolicy[];
  readonly discountPercent: number;
  readonly overridden: boolean;
  readonly overrideUnitPrice: number | null;
  readonly overrideDiscountPercent: number | null;
  /** Thuế suất sửa tay của dòng (%); rỗng là theo bảng giá hoặc hợp đồng. */
  readonly overrideVatRate: number | null;
  readonly unitPrice: number;
  readonly grossAmount: number;
  readonly discountAmount: number;
  readonly vatRate: number;
  readonly lineAmount: number;
  readonly vatAmount: number;
  readonly lineTotal: number;
  /** Giá vốn bình quân lúc lập (ước tính). */
  readonly estUnitCost: number | null;
  /**
   * Kho giữ hàng của dòng (D3-37); rỗng là theo kho mặc định của đơn. Dịch vụ không dùng.
   */
  readonly warehouseCode?: string | null;

  /** Số còn đang giữ ở Kho (đã trừ phần đã xuất). */
  readonly reservedQuantity: number;
  /** Tổng số đã đưa vào các đợt giao còn hiệu lực. */
  readonly plannedQuantity: number;
  readonly deliveredQuantity: number;
  /** Giá vốn thực tế từ chứng từ xuất đã ghi sổ. */
  readonly actualCost: number;
  readonly serials: readonly string[];
  /** Id giữ hàng ở Kho; yêu cầu xuất gửi kèm để trừ vào phần đã giữ. */
  readonly reservationId: string | null;
  readonly reservationCode: string | null;
  readonly reservationStatus: CrmReservationStatus | null;
  readonly reservationSource: ReservationSource | null;
  /**
   * Mặt hàng đã bị xoá khỏi Kho (chỉ tính khi đọc đơn, chỉ có khi `true`): dòng không giữ hàng, không xuất kho được.
   * Kho không trả lời thì không đánh dấu.
   */
  readonly materialMissing?: boolean;
  /** Kèm `materialMissing`: mã vẫn còn ở Kho nhưng là bản ghi khác (mặt hàng được tạo lại với id mới). */
  readonly materialCodeInKho?: boolean;
}

export interface DeliveryLine {
  readonly id: string;
  readonly orderLineId: string;
  readonly lineNo: number;
  readonly materialId: string;
  readonly materialCode: string;
  readonly materialName: string;
  readonly unit: string;
  readonly materialKind: string;
  readonly plannedQuantity: number;
  readonly deliveredQuantity: number;
  readonly actualCost: number;
  readonly serials: readonly string[];
}

export interface DeliveryPlan {
  readonly id: string;
  readonly code: string;
  readonly seq: number;
  readonly plannedDate: string;
  readonly warehouseCode: string | null;
  readonly address: string | null;
  readonly note: string | null;
  readonly status: DeliveryStatus;
  readonly issueDocumentId: string | null;
  readonly issueDocumentCode: string | null;
  readonly requestedAt: string | null;
  readonly issuedAt: string | null;
  /** Quá ngày dự kiến mà chưa xuất kho (ORD-06). */
  readonly late: boolean;
  /** Lần gần nhất yêu cầu xuất của đợt bị huỷ (đợt đã về Kế hoạch); chưa từng thì rỗng. */
  readonly lastIssueCancel?: DeliveryIssueCancel | null;
  /** Nhập trả hàng của đợt (đơn huỷ sau khi đã xuất); chưa từng yêu cầu thì rỗng. */
  readonly returnStatus?: DeliveryReturnStatus | null;
  /** Phiếu nhập trả của lần yêu cầu gần nhất ở Kho (rỗng khi Kho chưa lập xong). */
  readonly returnDocumentId?: string | null;
  readonly returnDocumentCode?: string | null;
  readonly returnRequestedAt?: string | null;
  readonly lines: readonly DeliveryLine[];
}

export interface DeliveryIssueCancel {
  readonly at: string;
  readonly documentCode: string | null;
  /** `INVENTORY`: thủ kho huỷ chứng từ (hoặc đối soát phát hiện); `SALES`: người bán rút yêu cầu. */
  readonly by: 'INVENTORY' | 'SALES';
  readonly actorId: string | null;
  readonly reason: string | null;
}

export interface SalesOrderTotals {
  readonly grossAmount: number;
  readonly discountAmount: number;
  readonly netAmount: number;
  readonly shippingAmount: number;
  readonly vatAmount: number;
  readonly totalAmount: number;
}

export interface SalesOrderSummary {
  readonly id: string;
  readonly code: string;
  readonly source: SalesOrderSource;
  readonly customerId: string;
  readonly customerCode: string;
  readonly customerName: string;
  readonly contractId: string | null;
  readonly contractCode: string | null;
  readonly quoteId: string | null;
  readonly quoteCode: string | null;
  readonly status: SalesOrderStatus;
  readonly orderDate: string;
  readonly expectedDeliveryDate: string | null;
  readonly totalAmount: number;
  readonly ownerUserId: string;
  /** Có đợt giao quá ngày dự kiến mà chưa xuất kho. */
  readonly late: boolean;
  /** Số còn phải thu của đơn tính từ sổ công nợ (GĐ5); chưa có sổ thì rỗng. */
  readonly outstanding?: number | null;
  /** Đã có dòng giao được một phần trở lên (để phân biệt "Chờ kho xuất" với "Đang giao"). */
  readonly anyDelivered?: boolean;
  readonly updatedAt: string;
}

export interface SalesOrderDetail extends SalesOrderSummary {
  /** Tình trạng duyệt theo Quy trình duyệt của Kinh doanh; rỗng khi không có luồng và chưa từng trình. */
  readonly approval?: ObjectApprovalInfo | null;
  /**
   * Chỉ xem: bản ghi thấy được nhờ phạm vi xem theo nhánh (Phân quyền → Phạm vi xem), ngoài phạm vi ghi của người gọi.
   * Giao diện ẩn mọi nút sửa, xoá, chuyển trạng thái; máy chủ vẫn chặn (403). Vắng là không giới hạn thêm.
   */
  readonly readOnly?: boolean;
  readonly warehouseCode: string | null;
  readonly deliveryAddress: string | null;
  readonly note: string | null;
  /** Ghi chú thông tin đơn hàng (P2F-03), sửa được ở mọi trạng thái trừ Đã huỷ. */
  readonly infoNote: string | null;
  readonly infoNotedBy: string | null;
  readonly infoNotedAt: string | null;
  /** Đơn Nháp từ hợp đồng: dòng có tổng số lượng các đơn vượt số lượng hợp đồng (cảnh báo, chỉ tính khi đọc). */
  readonly quantityWarnings?: readonly string[];
  /** Đơn Nháp từ hợp đồng lập theo báo giá: giá, thuế suất, mặt hàng đã chốt, không ghi đè được (chỉ tính khi đọc). */
  readonly contractFromQuote?: boolean;
  readonly priceDate: string | null;
  /** Bảng giá; đơn từ báo giá lấy theo phiên bản báo giá và không đổi được. */
  readonly priceListId: string | null;
  readonly priceListCode: string | null;
  readonly priceListName: string | null;
  readonly priceListStatus: PricingStatus | null;
  readonly shipping: Omit<QuoteShipping, 'cost'>;
  readonly totals: SalesOrderTotals;
  readonly revision: number;
  readonly lines: readonly SalesOrderLine[];
  readonly deliveries: readonly DeliveryPlan[];
  readonly reservationExpiresAt: string | null;
  readonly cancelReason: string | null;
  readonly closeReason: string | null;
  readonly history: readonly CrmHistoryEntry[];
  readonly createdAt: string;
  /** Công nợ của đơn theo sổ (T5-11). */
  readonly receivable?: OrderReceivableBalance | null;
  /** Yêu cầu duyệt vượt hạn mức gần nhất (D5). */
  readonly creditRequest?: OrderCreditRequest | null;
}

export interface SalesOrderListQuery {
  /**
   * Màn duyệt danh sách xin thêm bản ghi thấy nhờ phạm vi xem theo nhánh (chỉ xem). Ô chọn để gắn đối tượng không gửi
   * cờ này nên chỉ thấy bản ghi mình được ghi.
   */
  readonly includeBranch?: boolean | 'true';
  readonly q?: string;
  readonly status?: SalesOrderStatus;
  readonly customerId?: string;
  readonly contractId?: string;
  readonly ownerUserId?: string;
  /** `true`: chỉ đơn có đợt giao trễ. */
  readonly late?: boolean | string;
  readonly cursor?: string;
  /** Trang cần xem (từ 1), thay cho `cursor`: trả kèm `page` và `total` để chọn trang bất kỳ. */
  readonly page?: number;
  /** Sắp xếp khi phân trang theo số trang: `key` tăng dần, `-key` giảm dần; khoá trong `SALES_ORDER_SORT_KEYS`. */
  readonly sort?: string;
  readonly limit?: number;
}

export interface SaveSalesOrderLineRequest {
  readonly materialId: string;
  readonly quantity: number;
  readonly unit?: string | null;
  readonly overrideUnitPrice?: number | null;
  readonly overrideDiscountPercent?: number | null;
  /** Thuế suất sửa tay (0–100%, 2 chữ số thập phân); rỗng là theo bảng giá hoặc hợp đồng. */
  readonly overrideVatRate?: number | null;
  /**
   * Kho giữ hàng của dòng (D3-37); rỗng là theo kho mặc định của đơn. Dịch vụ không dùng.
   */
  readonly warehouseCode?: string | null;
}

export interface CreateSalesOrderRequest {
  /** Đơn trực tiếp: khách hàng. Đơn từ hợp đồng: lấy theo hợp đồng. */
  readonly customerId?: string | null;
  readonly contractId?: string | null;
  readonly ownerUserId?: string | null;
  readonly expectedDeliveryDate?: string | null;
  readonly warehouseCode?: string | null;
  readonly deliveryAddress?: string | null;
  readonly note?: string | null;
  readonly priceDate?: string | null;
  /** Bảng giá, bắt buộc khi đơn có dòng (`PRICE_LIST_REQUIRED`); đơn từ báo giá bỏ qua. */
  readonly priceListId?: string | null;
  readonly shipping?: { readonly amount: number; readonly vatRate?: number | null } | null;
  readonly lines?: readonly SaveSalesOrderLineRequest[];
}

export interface UpdateSalesOrderRequest {
  readonly revision: number;
  readonly expectedDeliveryDate?: string | null;
  readonly warehouseCode?: string | null;
  readonly deliveryAddress?: string | null;
  readonly note?: string | null;
  readonly priceDate?: string | null;
  /** Bảng giá, bắt buộc khi đơn có dòng (`PRICE_LIST_REQUIRED`); đơn từ báo giá bỏ qua. */
  readonly priceListId?: string | null;
  readonly shipping?: { readonly amount: number; readonly vatRate?: number | null } | null;
  /** Thay toàn bộ dòng (chỉ đơn Nháp, không phải đơn từ báo giá); bỏ trống thì giữ dòng. */
  readonly lines?: readonly SaveSalesOrderLineRequest[];
  /**
   * Chỉ đổi kho giữ hàng của các dòng (D3-37), không tính lại giá, không bỏ đợt giao; dùng được cả với đơn từ báo giá.
   * `warehouseCode` rỗng là theo kho mặc định của đơn. Không dùng cùng `lines`.
   */
  readonly lineWarehouses?: readonly { readonly lineId: string; readonly warehouseCode: string | null }[];
}

/** Lưu ghi chú thông tin đơn hàng; chuỗi rỗng hoặc `null` là xoá. */
export interface SaveOrderInfoNoteRequest {
  /** `revision` của đơn đang xem; khác bản trong DB thì 409. */
  readonly revision: number;
  readonly infoNote: string | null;
}

/** Độ dài tối đa của ghi chú thông tin đơn hàng. */
export const ORDER_INFO_NOTE_MAX = 4000;

export interface SalesOrderActionRequest {
  readonly revision: number;
  readonly reason?: string | null;
}

/**
 * `POST v1/orders/:id/cancel`. Đơn có đợt Đã xuất kho còn hàng ở phía khách (`deliveriesToReturn`): chỉ quản lý kinh
 * doanh huỷ được (403) và phải gửi `confirmReturn: true` (không thì 409 `RETURN_CONFIRMATION_REQUIRED`); huỷ xong Bán
 * hàng yêu cầu Kho lập phiếu nhập trả nháp cho từng đợt. Đơn chưa xuất gì: người ghi đơn huỷ như cũ.
 */
export interface CancelSalesOrderRequest extends SalesOrderActionRequest {
  readonly confirmReturn?: boolean;
}

export interface SaveDeliveryPlanRequest {
  /** `revision` của đơn. */
  readonly revision: number;
  readonly plannedDate: string;
  /** Mặc định kho của đơn. */
  readonly warehouseCode?: string | null;
  readonly address?: string | null;
  readonly note?: string | null;
  readonly lines: readonly { readonly orderLineId: string; readonly quantity: number }[];
}

/**
 * `POST v1/orders/:id/request-issue-all`: yêu cầu xuất kho toàn bộ phần còn lại. Đợt Kế hoạch có sẵn được gửi Kho
 * (đợt chưa chọn kho mà có hàng ở nhiều kho được tách theo kho); phần chưa lập đợt thành đợt mới, mỗi kho một đợt,
 * ngày giao `plannedDate` (bỏ trống: ngày giao dự kiến của đơn, không có thì hôm nay). Gọi lại an toàn: đợt đã gửi
 * không gửi lại, đợt gửi lỗi được gửi lại cùng khoá chống lặp.
 */
export interface RequestIssueAllRequest {
  readonly revision: number;
  readonly plannedDate?: string | null;
}

export interface RequestIssueAllEntry {
  readonly deliveryId: string;
  readonly deliveryCode: string;
  readonly warehouseCode: string | null;
  /** Chứng từ xuất nháp ở Kho; đợt chỉ có dịch vụ thì rỗng (ghi nhận đã giao ngay). */
  readonly documentCode: string | null;
}

export interface RequestIssueAllFailure {
  readonly deliveryId: string;
  readonly deliveryCode: string;
  readonly warehouseCode: string | null;
  readonly code: string;
  readonly message: string;
}

/** Kết quả: đợt đã gửi Kho và đợt gửi lỗi (bấm lại để gửi lại đợt lỗi). */
export interface RequestIssueAllResult {
  readonly order: SalesOrderDetail;
  readonly requested: readonly RequestIssueAllEntry[];
  readonly failed: readonly RequestIssueAllFailure[];
}

/** Kết quả chuyển báo giá: lần gọi sau trả đúng kết quả lần đầu (`created = false`). */
export interface ConvertQuoteResult {
  readonly quoteId: string;
  readonly contractId: string;
  readonly contractCode: string;
  readonly orderId: string;
  readonly orderCode: string;
  readonly deliveryId: string | null;
  readonly created: boolean;
}

/** Cấu hình Bán hàng của GĐ4. */
export interface SalesSettings {
  /** Không còn dùng cho đơn mới: CRM không giữ hàng (Q-01). Giữ lại để tương thích với bản ghi cũ. */
  readonly reservationHoldDays: number;
  /** Báo hợp đồng sắp hết hạn trước số ngày này (CON-06). */
  readonly contractExpiringDays: number;
  /** Không còn dùng: xác nhận đơn không giữ hàng nên không chặn khi thiếu tồn; Kho xử lý thiếu hàng ở phiếu yêu cầu xuất (Q-09). */
  readonly allowShortageConfirm: boolean;
}

/** Một kho của phân hệ Kho để chọn kho xuất (`GET v1/catalog/warehouses`, T4-19). */
export interface CrmWarehouseOption {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly isActive: boolean;
}

/** Tồn khả dụng theo kho của một mặt hàng (chọn kho giữ hàng, kho xuất). */
export interface CrmMaterialStock {
  readonly materialId: string;
  readonly materialCode: string;
  readonly kind: string | null;
  readonly totalAvailable: number | null;
  readonly byWarehouse: readonly { readonly warehouseCode: string; readonly available: number }[];
}
