import type { ObjectApprovalInfo } from './approval-flow.js';
import type { ContractSigner, ContractSignerMode, ContractStepProgress } from './contract-process.js';
/**
 * Hợp đồng bán hàng, giá khung và đợt thanh toán (GĐ4).
 *
 * Ba loại: mua bán, khung và nguyên tắc. Hợp đồng là giấy tờ: dòng hợp đồng
 * là mặt hàng, giá khung, VAT (số lượng không bắt buộc); kho và giữ hàng là việc
 * của đơn bán. Máy trạng thái theo mục 5.3 kế hoạch. Hợp đồng lập từ báo giá giữ
 * đúng dòng của phiên bản khách chấp nhận, không sửa dòng được.
 */

export const CONTRACT_TYPES = ['SALE', 'FRAMEWORK', 'PRINCIPLE'] as const;
export type ContractType = (typeof CONTRACT_TYPES)[number];

export const CONTRACT_TYPE_LABELS: Readonly<Record<ContractType, string>> = {
  SALE: 'Hợp đồng mua bán',
  FRAMEWORK: 'Hợp đồng khung',
  PRINCIPLE: 'Hợp đồng nguyên tắc',
};

export const CONTRACT_STATUSES = ['DRAFT', 'ACTIVE', 'COMPLETED', 'EXPIRED', 'LIQUIDATED', 'CANCELLED'] as const;
export type ContractStatus = (typeof CONTRACT_STATUSES)[number];

export const CONTRACT_STATUS_LABELS: Readonly<Record<ContractStatus, string>> = {
  DRAFT: 'Nháp',
  ACTIVE: 'Hiệu lực',
  COMPLETED: 'Hoàn thành',
  EXPIRED: 'Hết hạn',
  LIQUIDATED: 'Đã thanh lý',
  CANCELLED: 'Đã huỷ',
};

/** Bảng chuyển trạng thái (mục 5.3). Server kiểm bằng chính bảng này; giao diện dùng để ẩn hiện nút. */
export const CONTRACT_STATUS_TRANSITIONS: Readonly<Record<ContractStatus, readonly ContractStatus[]>> = {
  DRAFT: ['ACTIVE', 'CANCELLED'],
  ACTIVE: ['COMPLETED', 'EXPIRED', 'CANCELLED'],
  COMPLETED: ['LIQUIDATED'],
  EXPIRED: ['LIQUIDATED'],
  LIQUIDATED: [],
  CANCELLED: [],
};

/**
 * Điều kiện đến hạn của đợt thanh toán. `DELIVERY`: mỗi lần giao kích hoạt đợt
 * "khi giao hàng" kế tiếp. `FULL_DELIVERY`: khi mọi dòng của mọi đơn chưa huỷ
 * thuộc hợp đồng đã giao đủ số lượng.
 */
export const PAYMENT_TERM_CONDITIONS = ['DATE', 'SIGN', 'DELIVERY', 'FULL_DELIVERY', 'ACCEPTANCE'] as const;
export type PaymentTermCondition = (typeof PAYMENT_TERM_CONDITIONS)[number];

export const PAYMENT_TERM_CONDITION_LABELS: Readonly<Record<PaymentTermCondition, string>> = {
  DATE: 'Theo ngày',
  SIGN: 'Khi ký hợp đồng',
  DELIVERY: 'Khi giao hàng',
  FULL_DELIVERY: 'Khi giao đủ hàng',
  ACCEPTANCE: 'Khi nghiệm thu',
};

/** Trạng thái đợt thanh toán. GĐ4 chỉ lưu "Chưa đến hạn"; sinh khoản phải thu theo đợt ở GĐ5 (T5-05). */
export const PAYMENT_TERM_STATUSES = ['PENDING', 'DUE', 'INVOICED', 'PAID', 'CANCELLED'] as const;
export type PaymentTermStatus = (typeof PAYMENT_TERM_STATUSES)[number];

export const PAYMENT_TERM_STATUS_LABELS: Readonly<Record<PaymentTermStatus, string>> = {
  PENDING: 'Chưa đến hạn',
  DUE: 'Đến hạn',
  INVOICED: 'Đã ghi nợ',
  PAID: 'Đã thu',
  CANCELLED: 'Đã huỷ',
};

/** Số đợt thanh toán tối đa của một hợp đồng. */
export const PAYMENT_TERMS_MAX = 24;
/** Số dòng tối đa của một hợp đồng. */
export const CONTRACT_LINES_MAX = 1000;
/** Cảnh báo hợp đồng sắp hết hạn trước số ngày này nếu chưa cấu hình (CON-06). */
export const DEFAULT_CONTRACT_EXPIRING_DAYS = 30;

/**
 * Trạng thái phần giữ hàng của hợp đồng hoặc dòng đơn (bản ghi phía Bán hàng).
 * `COMPLETED`: hợp đồng, Kho đã xuất đủ mọi dòng của phần giữ; dòng đơn dùng
 * phần giữ của hợp đồng, dòng đã giao đủ số đặt (T8-09).
 */
export const RESERVATION_STATUSES = ['HELD', 'RELEASED', 'EXPIRED', 'COMPLETED'] as const;
export type CrmReservationStatus = (typeof RESERVATION_STATUSES)[number];

export const RESERVATION_STATUS_LABELS: Readonly<Record<CrmReservationStatus, string>> = {
  HELD: 'Đang giữ',
  RELEASED: 'Đã nhả',
  EXPIRED: 'Hết hạn giữ',
  COMPLETED: 'Đã xuất đủ',
};

/** Sự kiện outbox (skill `erp-events`). Nguồn lịch của notification-worker phát `crm.contract.expiring`. */
export const CRM_CONTRACT_EXPIRING = 'crm.contract.expiring';
export const CRM_CONTRACT_RESERVATION_LOST = 'crm.contract.reservation-lost';
/**
 * Job nhả phần giữ hàng còn lại của hợp đồng đã hết hạn hoặc đã huỷ (T4-18),
 * báo người phụ trách. Payload cùng hình dạng `CrmReservationLostPayload`.
 */
export const CRM_CONTRACT_RESERVATION_RELEASED = 'crm.contract.reservation-released';

export interface CrmContractExpiringPayload {
  readonly contractId: string;
  readonly contractCode: string;
  readonly endDate: string;
  readonly ownerUserId: string;
  readonly daysLeft: number;
  readonly summary: string;
  readonly deepLink: string;
}

/** Đường dẫn mở hợp đồng trên giao diện (thông báo, dòng thời gian). */
/**
 * Kho giữ hàng thật của một dòng (D3-37): kho riêng của dòng, rỗng thì kho mặc định của hợp đồng hoặc đơn. Rỗng cả hai
 * là chưa chọn kho.
 */
export function lineWarehouseCode(line: { readonly warehouseCode?: string | null }, defaultCode: string | null | undefined): string | null {
  return line.warehouseCode?.trim() || defaultCode?.trim() || null;
}

/** Lỗi sửa dòng của hợp đồng lập từ báo giá (dòng giữ theo báo giá đã chốt). */
export const CONTRACT_LINES_FROM_QUOTE = 'CONTRACT_LINES_FROM_QUOTE';

/**
 * Tên mặc định của hợp đồng mới lập từ báo giá: "Hợp đồng " + tên báo giá (bỏ chữ "Báo giá" ở đầu nếu có), không có
 * tên báo giá thì theo tên khách, không có cả hai thì theo mã báo giá.
 */
export function defaultContractTitle(source: { readonly quoteName?: string | null; readonly customerName?: string | null; readonly quoteCode?: string | null }): string {
  const name = source.quoteName?.trim().replace(/^báo giá\s*[-:–]?\s*/iu, '').trim();
  if (name) return `Hợp đồng ${name}`;
  const customer = source.customerName?.trim();
  if (customer) return `Hợp đồng ${customer}`;
  return source.quoteCode?.trim() ? `Hợp đồng theo báo giá ${source.quoteCode.trim()}` : 'Hợp đồng';
}

export function contractDeepLink(contractId: string): string {
  return `/modules/crm#contracts/${encodeURIComponent(contractId)}`;
}

// ---------------------------------------------------------------------------
// Dữ liệu hợp đồng
// ---------------------------------------------------------------------------

/** Một dòng hợp đồng: mặt hàng, giá khung (trước VAT), VAT; số lượng không bắt buộc (hợp đồng lập từ báo giá có số lượng đã báo). */
export interface ContractLine {
  readonly id: string;
  readonly lineNo: number;
  readonly materialId: string;
  readonly materialCode: string;
  readonly materialName: string;
  readonly unit: string;
  /** STOCK hoặc SERVICE; dịch vụ không giữ hàng. */
  readonly materialKind: string;
  /** Không bắt buộc với mọi loại hợp đồng; rỗng là chỉ chốt giá. */
  readonly quantity: number | null;
  /** Giá khung trước VAT; engine giá dùng làm đơn giá gốc nguồn "Hợp đồng". */
  readonly unitPrice: number;
  readonly vatRate: number;
  /** Chiết khấu đã áp ở báo giá gốc (chỉ để tham khảo). */
  readonly discountPercent: number;
  /** Số lượng × đơn giá, làm tròn đến đồng; rỗng khi không có số lượng. */
  readonly lineAmount: number | null;
  readonly note: string | null;
  /**
   * Kho giữ hàng của dòng (D3-37), chỉ còn ở hợp đồng cũ đã giữ hàng khi xác nhận. Hợp đồng mới không giữ hàng nên
   * không dùng.
   */
  readonly warehouseCode?: string | null;
  /** Mặt hàng đã bị xoá khỏi Kho (chỉ tính khi đọc hợp đồng, chỉ có khi `true`); Kho không trả lời thì không đánh dấu. */
  readonly materialMissing?: boolean;
  /** Kèm `materialMissing`: mã vẫn còn ở Kho nhưng là bản ghi khác (mặt hàng được tạo lại với id mới). */
  readonly materialCodeInKho?: boolean;
}

export interface PaymentTerm {
  readonly id: string;
  readonly seq: number;
  readonly name: string;
  /** Có khi đợt nhập theo phần trăm; rỗng khi nhập số tiền. */
  readonly percent: number | null;
  /** Số tiền của đợt (tính từ phần trăm nếu nhập phần trăm). */
  readonly amount: number;
  readonly condition: PaymentTermCondition;
  /** Bắt buộc với điều kiện "Theo ngày". */
  readonly dueDate: string | null;
  /** Số ngày phải thu sau khi điều kiện xảy ra (ký, giao, nghiệm thu). */
  readonly dueDays: number | null;
  readonly status: PaymentTermStatus;
  readonly note: string | null;
}

export interface ContractReservation {
  readonly reservationId: string;
  readonly reservationCode: string;
  readonly status: CrmReservationStatus;
  readonly expiresAt: string | null;
}

/** Trường có thể đổi khi sửa hợp đồng Nháp, ghi trong nhật ký sửa. `line*` là của một dòng mặt hàng. */
export type ContractChangeField =
  | 'type'
  | 'customer'
  | 'title'
  | 'signedDate'
  | 'validFrom'
  | 'validTo'
  | 'value'
  | 'warrantyMonths'
  | 'warehouseCode'
  | 'owner'
  | 'note'
  | 'paymentTerms'
  | 'lineAdded'
  | 'lineRemoved'
  | 'lineQuantity'
  | 'lineUnitPrice'
  | 'lineVatRate'
  | 'lineDiscountPercent'
  | 'lineNote';

/** Một trường đổi giá trị trong một lần sửa; `owner` ghi id người dùng, `customer` ghi tên khách. */
export interface CrmFieldChange {
  readonly field: ContractChangeField;
  /** Dòng mặt hàng bị đổi ("Cáp đồng (Cái)"); chỉ có với các trường `line*`. */
  readonly subject?: string;
  readonly from: string | number | null;
  readonly to: string | number | null;
}

/** Một dòng nhật ký chuyển trạng thái (hợp đồng, đơn bán). */
export interface CrmHistoryEntry {
  readonly id: string;
  readonly at: string;
  readonly action: string;
  readonly fromStatus: string | null;
  readonly toStatus: string | null;
  readonly actorId: string | null;
  readonly reason: string | null;
  /** Tên người thao tác ghi kèm nhật ký khi người đó ở phân hệ khác (kế toán ghi sổ, trả lại phiếu thu); có thể vắng. */
  readonly actorName?: string | null;
  /** Các trường đã đổi, chỉ có với thao tác `update` của hợp đồng. */
  readonly changes?: readonly CrmFieldChange[];
}

export interface ContractSummary {
  readonly id: string;
  readonly code: string;
  readonly type: ContractType;
  readonly title: string;
  readonly customerId: string;
  readonly customerCode: string;
  readonly customerName: string;
  readonly status: ContractStatus;
  readonly validFrom: string;
  readonly validTo: string | null;
  readonly value: number;
  readonly ownerUserId: string;
  readonly quoteId: string | null;
  readonly quoteCode: string | null;
  /** Tên báo giá gốc (phiên bản khách chấp nhận); hợp đồng lập từ báo giá thì dòng theo đúng báo giá này. */
  readonly quoteName?: string | null;
  readonly updatedAt: string;
}

/** Đơn bán gắn hợp đồng, hiện trong chi tiết hợp đồng. */
export interface ContractOrderRef {
  readonly id: string;
  readonly code: string;
  readonly status: string;
  readonly totalAmount: number;
  readonly orderDate: string;
}

export interface ContractDetail extends ContractSummary {
  /** Tình trạng duyệt theo Quy trình duyệt của Kinh doanh; rỗng khi không có luồng và chưa từng trình. */
  readonly approval?: ObjectApprovalInfo | null;
  /** Các bước chuẩn bị hợp đồng công ty đã cấu hình; vắng hoặc rỗng là không dùng. */
  readonly processSteps?: readonly ContractStepProgress[];
  /** Cách ghi người ký lúc xác nhận; vắng là không ghi. */
  readonly signerMode?: ContractSignerMode;
  readonly signer?: ContractSigner | null;
  /**
   * Chỉ xem: bản ghi thấy được nhờ phạm vi xem theo nhánh (Phân quyền → Phạm vi xem), ngoài phạm vi ghi của người gọi.
   * Giao diện ẩn mọi nút sửa, xoá, chuyển trạng thái; máy chủ vẫn chặn (403). Vắng là không giới hạn thêm.
   */
  readonly readOnly?: boolean;
  readonly signedDate: string | null;
  readonly warrantyMonths: number | null;
  /**
   * Kho mặc định của hợp đồng cũ (trước đây giữ hàng khi xác nhận). Xác nhận hợp đồng không còn giữ hàng; đơn bán lập
   * từ hợp đồng vẫn lấy kho này làm kho mặc định nếu có.
   */
  readonly warehouseCode: string | null;
  readonly note: string | null;
  /** Tăng mỗi lần lưu; gửi lại khi sửa để không ghi đè người khác. */
  readonly revision: number;
  readonly lines: readonly ContractLine[];
  readonly paymentTerms: readonly PaymentTerm[];
  readonly reservation: ContractReservation | null;
  readonly orders: readonly ContractOrderRef[];
  readonly history: readonly CrmHistoryEntry[];
  readonly createdAt: string;
}

export interface ContractListQuery {
  /**
   * Màn duyệt danh sách xin thêm bản ghi thấy nhờ phạm vi xem theo nhánh (chỉ xem). Ô chọn để gắn đối tượng không gửi
   * cờ này nên chỉ thấy bản ghi mình được ghi.
   */
  readonly includeBranch?: boolean | 'true';
  readonly q?: string;
  readonly status?: ContractStatus;
  readonly type?: ContractType;
  readonly customerId?: string;
  readonly ownerUserId?: string;
  /** Chỉ hợp đồng Hiệu lực hết hạn trong số ngày này. */
  readonly expiringWithinDays?: number;
  readonly cursor?: string;
  /** Trang cần xem (từ 1), thay cho `cursor`: trả kèm `page` và `total` để chọn trang bất kỳ. */
  readonly page?: number;
  /** Sắp xếp khi phân trang theo số trang: `key` tăng dần, `-key` giảm dần; khoá trong `CONTRACT_SORT_KEYS`. */
  readonly sort?: string;
  readonly limit?: number;
}

/**
 * Tiền thuế của một dòng, làm tròn đến đồng. Máy chủ (giá trị mặc định của hợp đồng) và màn hình dùng chung để tổng
 * khớp nhau; tính bằng số nguyên lớn vì thuế suất có hai chữ số thập phân.
 */
export function contractLineVat(lineAmount: number, vatRate: number): number {
  return Number((BigInt(Math.round(lineAmount)) * BigInt(Math.round(vatRate * 100)) + BigInt(5000)) / BigInt(10_000));
}

export interface SaveContractLineRequest {
  readonly materialId: string;
  /** Không bắt buộc. */
  readonly quantity?: number | null;
  /** Mặc định đơn vị trong danh mục Kho. */
  readonly unit?: string | null;
  readonly unitPrice: number;
  /** Mặc định 10%. */
  readonly vatRate?: number | null;
  /**
   * Chiết khấu đã trừ trong `unitPrice` (từ 0 đến dưới 100), chỉ để hiển thị: giá khung luôn là giá sau chiết khấu.
   * Không gửi thì giữ giá trị đang có của dòng.
   */
  readonly discountPercent?: number | null;
  readonly note?: string | null;
  /** Bỏ qua: hợp đồng không giữ hàng nên dòng không có kho (giữ trường để client cũ gửi kèm không lỗi). */
  readonly warehouseCode?: string | null;
}

export interface SaveContractRequest {
  /** Bắt buộc khi sửa. */
  readonly revision?: number;
  readonly type: ContractType;
  readonly customerId: string;
  readonly title: string;
  readonly signedDate?: string | null;
  readonly validFrom: string;
  readonly validTo?: string | null;
  /** Giá trị hợp đồng; bỏ trống thì cộng thành tiền gồm VAT của các dòng có số lượng. */
  readonly value?: number | null;
  readonly warrantyMonths?: number | null;
  readonly warehouseCode?: string | null;
  readonly ownerUserId?: string | null;
  readonly note?: string | null;
  /** Thay toàn bộ dòng; bỏ trống khi sửa thì giữ dòng đang có. Hợp đồng lập từ báo giá không đổi dòng được. */
  readonly lines?: readonly SaveContractLineRequest[];
  /**
   * Chỉ khi lập mới: gắn báo giá khách đã chấp nhận, chưa chuyển hay gắn hợp đồng nào. Dòng hợp đồng lấy từ phiên
   * bản khách chấp nhận như khi chuyển báo giá (bỏ qua `lines` gửi kèm); `value` trống thì lấy tổng phiên bản đó.
   */
  readonly quoteId?: string | null;
}

/** Xem trước hợp đồng sẽ lập từ một báo giá (`GET /v1/contracts/quote-preview/:quoteId`); cùng cách tính lúc lập. */
export interface ContractQuotePreview {
  readonly quoteId: string;
  readonly quoteCode: string;
  readonly quoteName: string | null;
  readonly customerId: string;
  readonly customerCode: string;
  readonly customerName: string;
  readonly ownerUserId: string;
  readonly versionNo: number;
  /** Tổng phiên bản khách chấp nhận (giá trị hợp đồng khi bỏ trống). */
  readonly totalAmount: number;
  readonly lines: readonly ContractLine[];
}

export interface SavePaymentTermRequest {
  readonly name: string;
  /** Nhập phần trăm hoặc số tiền, không cả hai. */
  readonly percent?: number | null;
  readonly amount?: number | null;
  readonly condition: PaymentTermCondition;
  readonly dueDate?: string | null;
  readonly dueDays?: number | null;
  readonly note?: string | null;
}

export interface SavePaymentTermsRequest {
  readonly revision: number;
  readonly terms: readonly SavePaymentTermRequest[];
}

export interface ContractActionRequest {
  readonly revision: number;
  readonly reason?: string | null;
  /** Chỉ khi xác nhận: ngày ký thực tế; bỏ trống thì giữ ngày đã ghi, chưa có thì lấy hôm nay. */
  readonly signedDate?: string | null;
  /** Chỉ khi xác nhận: người ký phía công ty (theo `ContractProcessSettings.signerMode`). */
  readonly signer?: { readonly name: string; readonly title?: string | null; readonly authorization?: string | null } | null;
}

/** Một dòng thiếu tồn khi giữ hàng (Q4: giữ tất cả hoặc không), trả kèm lỗi 409. */
export interface CrmStockShortage {
  readonly lineNo: number | null;
  readonly materialCode: string;
  readonly warehouseCode: string;
  readonly requested: number;
  readonly available: number;
}
