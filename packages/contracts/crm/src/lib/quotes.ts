/**
 * Báo giá theo phiên bản, duyệt báo giá, cách duyệt và danh mục mặt hàng (GĐ3b).
 *
 * Mỗi báo giá có nhiều phiên bản; chỉ phiên bản hiện tại ở Nháp mới sửa được.
 * Sửa phiên bản Đã duyệt, Đã gửi khách, Từ chối duyệt thì phiên bản đó chuyển
 * Đã thay thế và sinh phiên bản mới ở Nháp (mục 5.2 kế hoạch).
 */
import type { QuotePriceParts, QuoteTracking } from './quote-review.js';
import type { BusinessPlanDetail, QuoteBusinessPlanGate } from './business-plan.js';
import type { AppliedDiscountPolicy, PriceSource, PricingStatus } from './pricing.js';
import type { QuotePromotionSnapshot } from './promotions.js';
import type { CustomFieldValue, QuoteFee, SaveQuoteExtraField, QuoteFormData, QuoteOrderAmountInput } from './quote-form.js';
import type { QuoteLineExtraValues, SaveQuoteLineCells, SaveQuoteLineColumn } from './quote-line-extras.js';
import type { QuoteLayout } from './quote-layout.js';
import type { QuoteSeller } from './sales-organizations.js';
import type { CrmTaskApprovalTarget } from './tasks.js';

export const QUOTE_STATUSES = [
  'DRAFT',
  'PENDING',
  'REJECTED',
  'APPROVED',
  'SENT',
  'ACCEPTED',
  'DECLINED',
  'EXPIRED',
  'SUPERSEDED',
] as const;
export type QuoteStatus = (typeof QUOTE_STATUSES)[number];

export const QUOTE_STATUS_LABELS: Readonly<Record<QuoteStatus, string>> = {
  DRAFT: 'Nháp',
  PENDING: 'Chờ duyệt',
  REJECTED: 'Từ chối duyệt',
  APPROVED: 'Đã duyệt',
  SENT: 'Đã gửi khách',
  ACCEPTED: 'Khách chấp nhận',
  DECLINED: 'Khách từ chối',
  EXPIRED: 'Hết hạn',
  SUPERSEDED: 'Đã thay thế',
};

/**
 * Bảng chuyển trạng thái của một phiên bản (mục 5.2 kế hoạch). Server kiểm bằng
 * chính bảng này; giao diện dùng để ẩn hiện nút.
 */
export const QUOTE_STATUS_TRANSITIONS: Readonly<Record<QuoteStatus, readonly QuoteStatus[]>> = {
  DRAFT: ['PENDING', 'APPROVED'],
  PENDING: ['APPROVED', 'REJECTED'],
  REJECTED: ['SUPERSEDED'],
  APPROVED: ['SENT', 'SUPERSEDED', 'EXPIRED'],
  SENT: ['ACCEPTED', 'DECLINED', 'SUPERSEDED', 'EXPIRED'],
  ACCEPTED: [],
  DECLINED: [],
  EXPIRED: [],
  SUPERSEDED: [],
};

/**
 * Hoàn tác phản hồi của khách khi bấm nhầm. Tách khỏi `QUOTE_STATUS_TRANSITIONS` vì bảng đó còn quyết định trạng thái
 * cuối và nút "Gửi khách"; máy chủ kiểm thêm điều kiện (chưa chuyển hợp đồng, chưa sang Testinghub, cơ hội còn mở).
 */
export const QUOTE_REOPENABLE_STATUSES: readonly QuoteStatus[] = ['ACCEPTED', 'DECLINED'];

/** Phiên bản ở các trạng thái này sửa được bằng cách sinh phiên bản mới. */
export const QUOTE_REVISABLE_STATUSES: readonly QuoteStatus[] = ['APPROVED', 'SENT', 'REJECTED'];

/** Số ngày hiệu lực mặc định của báo giá mới. */
export const QUOTE_DEFAULT_VALIDITY_DAYS = 30;
/** Số dòng tối đa của một phiên bản. */
export const QUOTE_LINES_MAX = 1000;

/** Sự kiện outbox của báo giá (skill `erp-events`). */
export const CRM_QUOTE_APPROVAL_REQUESTED = 'crm.quote.approval-requested';
export const CRM_QUOTE_APPROVAL_DECIDED = 'crm.quote.approval-decided';
export const CRM_QUOTE_EXPIRED = 'crm.quote.expired';
/** Báo người theo dõi báo giá khi gửi duyệt hoặc đổi trạng thái (P2I-07). Sự kiện thêm, không thay sự kiện cũ. */
export const CRM_QUOTE_STATUS_CHANGED = 'crm.quote.status-changed';

export interface CrmQuoteStatusChangedPayload {
  readonly quoteId: string;
  readonly quoteCode: string;
  readonly versionNo: number;
  readonly fromStatus: QuoteStatus;
  readonly toStatus: QuoteStatus;
  /** Rỗng khi hệ thống tự đổi (hết hạn). */
  readonly actorUserId: string | null;
  /** Người theo dõi báo giá, trừ người thao tác. */
  readonly recipientUserIds: readonly string[];
  readonly summary: string;
  readonly deepLink: string;
}

export interface CrmQuoteApprovalRequestedPayload {
  readonly quoteId: string;
  readonly quoteCode: string;
  readonly versionNo: number;
  readonly customerName: string;
  readonly totalAmount: number;
  readonly reasons: readonly string[];
  readonly requesterUserId: string;
  readonly actorUserId: string;
  /** Người được báo: cấp trên của người gửi khi duyệt trực tiếp; rỗng khi Quy trình tự giao bước. */
  readonly recipientUserIds: readonly string[];
  readonly mode: ApprovalMode;
  readonly summary: string;
  readonly deepLink: string;
}

export interface CrmQuoteApprovalDecidedPayload {
  readonly quoteId: string;
  readonly quoteCode: string;
  readonly versionNo: number;
  readonly status: 'APPROVED' | 'REJECTED';
  readonly reason: string | null;
  /** Rỗng khi Quy trình duyệt mà không cho biết người duyệt. */
  readonly actorUserId: string | null;
  readonly recipientUserIds: readonly string[];
  readonly summary: string;
  readonly deepLink: string;
}

export interface CrmQuoteExpiredPayload {
  readonly quoteId: string;
  readonly quoteCode: string;
  readonly versionNo: number;
  readonly validUntil: string;
  readonly actorUserId: null;
  readonly recipientUserIds: readonly string[];
  readonly summary: string;
  readonly deepLink: string;
}

/** Đường dẫn mở báo giá trên giao diện (thông báo, dòng thời gian). */
export function quoteDeepLink(quoteId: string): string {
  return `/modules/crm#quotes/${encodeURIComponent(quoteId)}`;
}

// ---------------------------------------------------------------------------
// Dữ liệu báo giá
// ---------------------------------------------------------------------------

export interface QuoteLine {
  readonly id: string;
  readonly lineNo: number;
  readonly materialId: string;
  readonly materialCode: string;
  readonly materialName: string;
  readonly unit: string;
  /** Loại mặt hàng ở Kho: STOCK hoặc SERVICE. Dịch vụ không có tồn. */
  readonly materialKind: string;
  readonly category: string | null;
  readonly quantity: number;
  readonly listPrice: number;
  readonly priceSource: PriceSource;
  readonly priceReferenceCode: string | null;
  readonly appliedPolicies: readonly AppliedDiscountPolicy[];
  readonly policyPercent: number;
  readonly discountPercent: number;
  readonly cappedAt: number | null;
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
  /** Giá vốn bình quân của Kho lúc tính (ước tính); rỗng khi Kho chưa có. */
  readonly estUnitCost: number | null;
  readonly estCost: number;
  /** Biên lợi nhuận (%) của dòng; rỗng khi thành tiền bằng 0. */
  readonly margin: number | null;
  /** Tồn khả dụng hiện tại ở Kho (đọc lúc xem); rỗng với dịch vụ hoặc khi Kho không trả lời. */
  readonly availableStock: number | null;
  /** Giá trị các cột thêm nhanh của dòng (`{ [id cột]: giá trị }`, xem `QuoteFormData.lineColumns`); không có ô nào thì không có khoá này. */
  readonly extraValues?: QuoteLineExtraValues;
  /**
   * Thiết bị của dòng dịch vụ thí nghiệm: nhà máy, cấp điện áp (kV), ký hiệu thiết bị. Dòng có thiết bị là chỉ tiêu của
   * thiết bị đó trên phiếu khối lượng Testinghub; vắng hoặc rỗng là dòng không gắn thiết bị.
   */
  readonly plantName?: string | null;
  readonly voltageKv?: number | null;
  readonly deviceName?: string | null;
}

/** Giới hạn độ dài các ô Thiết bị của dòng báo giá. */
export const QUOTE_LINE_DEVICE_TEXT_MAX = 500;

/** Thiết bị của dòng có đủ để gửi sang Testinghub (có nhà máy và ký hiệu thiết bị). */
export function hasQuoteLineDevice(line: Pick<QuoteLine, 'plantName' | 'deviceName'>): boolean {
  return Boolean(line.plantName?.trim() && line.deviceName?.trim());
}

/** Chữ hiển thị thiết bị của dòng: "Nhà máy · 110 kV · MBA T1"; rỗng khi dòng không gắn thiết bị. */
export function quoteLineDeviceText(line: Pick<QuoteLine, 'plantName' | 'voltageKv' | 'deviceName'>): string {
  const voltage = line.voltageKv === null || line.voltageKv === undefined ? '' : `${String(line.voltageKv).replace('.', ',')} kV`;
  return [line.plantName?.trim() ?? '', voltage, line.deviceName?.trim() ?? ''].filter(Boolean).join(' · ');
}

export interface QuoteShipping {
  /** Phí thu của khách, trước VAT. */
  readonly amount: number;
  readonly vatRate: number;
  /** Chi phí vận chuyển bên bán chịu, trừ vào lợi nhuận. */
  readonly cost: number;
}

export interface QuoteTotals {
  readonly grossAmount: number;
  readonly discountAmount: number;
  readonly netAmount: number;
  readonly shippingAmount: number;
  readonly vatAmount: number;
  readonly totalAmount: number;
  /** Giá vốn ước tính của hàng cộng chi phí vận chuyển bên bán chịu. */
  readonly estCost: number;
  readonly profit: number;
  readonly marginPercent: number | null;
  /** Chiết khấu bình quân trên giá gốc (%). */
  readonly discountPercent: number;
}

export interface QuoteApprovalReason {
  readonly code: string;
  readonly message: string;
}

export interface QuoteVersionSummary {
  readonly versionNo: number;
  readonly status: QuoteStatus;
  readonly totalAmount: number;
  readonly createdAt: string;
}

export interface QuoteVersion {
  readonly priceParts?: Readonly<Record<string, QuotePriceParts>>;
  readonly id: string;
  readonly versionNo: number;
  readonly status: QuoteStatus;
  readonly revision: number;
  readonly validUntil: string | null;
  readonly priceDate: string | null;
  readonly pricedOn: string | null;
  /** Bảng giá người dùng chọn; rỗng thì chưa thêm được dòng. Mã, tên đọc kèm để hiển thị cả khi bảng đã ngừng áp dụng. */
  readonly priceListId: string | null;
  readonly priceListCode: string | null;
  readonly priceListName: string | null;
  readonly priceListStatus: PricingStatus | null;
  readonly note: string | null;
  readonly shipping: QuoteShipping;
  readonly totals: QuoteTotals;
  /** Trường theo mẫu: tên, ngày, mẫu, loại, chiết khấu và thuế tổng đơn, phí trên hợp đồng (GĐI). */
  readonly form: QuoteFormData;
  /** Khuyến mãi đã chụp trên phiên bản (P2I-11); thông tin kèm theo, không đổi tổng. */
  readonly promotions: readonly QuotePromotionSnapshot[];
  /**
   * `true` khi người xem không có quyền xem giá vốn, lợi nhuận (`crm.quote.cost.read`): các trường giá vốn,
   * lợi nhuận, biên trả về 0 hoặc rỗng, không phải số thật.
   */
  readonly costHidden?: boolean;
  readonly requiresApproval: boolean;
  readonly approvalReasons: readonly QuoteApprovalReason[];
  readonly submittedAt: string | null;
  readonly submittedBy: string | null;
  readonly approvedAt: string | null;
  readonly approvedBy: string | null;
  readonly rejectedAt: string | null;
  readonly rejectedBy: string | null;
  readonly decisionReason: string | null;
  readonly sentAt: string | null;
  readonly respondedAt: string | null;
  readonly supersededAt: string | null;
  readonly createdAt: string;
  /**
   * Bố cục in chụp lúc phiên bản chuyển sang Đã gửi khách (phase 3). Rỗng khi chưa gửi, khi mẫu chưa có bố cục lúc
   * gửi, hoặc báo giá gửi trước phase 3: giao diện dùng bố cục hiện tại của mẫu hoặc bố cục mặc định.
   */
  readonly layoutSnapshot: QuoteLayout | null;
  /**
   * Logo tổ chức báo giá dùng khi in (D3-27): đã gửi khách thì là logo chụp lúc gửi (tổ chức không có logo lúc gửi thì
   * rỗng mãi); chưa gửi thì là logo hiện tại của tổ chức đang chọn. Chỉ có ở API chi tiết báo giá.
   */
  readonly sellerLogo: string | null;
  readonly lines: readonly QuoteLine[];
}

export interface QuoteSummary {
  readonly tracking?: QuoteTracking;
  readonly id: string;
  readonly code: string;
  readonly opportunityId: string | null;
  readonly opportunityName: string | null;
  readonly customerId: string;
  readonly customerCode: string;
  readonly customerName: string;
  readonly ownerUserId: string;
  readonly status: QuoteStatus;
  readonly currentVersion: number;
  readonly quoteName: string | null;
  readonly validUntil: string | null;
  readonly totalAmount: number;
  readonly updatedAt: string;
}

export type ProcedureLinkStatus = 'START_PENDING' | 'RUNNING' | 'FAILED' | 'APPLIED' | 'CLOSED';

/** Hệ ngoài liên kết với báo giá. */
export const QUOTE_EXTERNAL_SYSTEMS = ['testinghub'] as const;
export type QuoteExternalSystem = (typeof QUOTE_EXTERNAL_SYSTEMS)[number];
export const QUOTE_EXTERNAL_SYSTEM_LABELS: Readonly<Record<QuoteExternalSystem, string>> = { testinghub: 'Testinghub' };

/** Trạng thái phiếu khối lượng bên Testinghub. */
export const TESTINGHUB_VOLUME_STATUS_LABELS: Readonly<Record<string, string>> = {
  draft: 'Nháp',
  confirmed: 'Đã chốt',
  cancelled: 'Đã huỷ',
};

/** Phiếu lập bên Testinghub chưa thành báo giá ERP (đang chờ hoặc lỗi, ví dụ mã dịch vụ chưa có ở Kho). */
export interface QuoteExternalInboundItem {
  readonly externalId: string;
  readonly versionNo: number;
  readonly status: 'PENDING' | 'ERROR';
  /** "Mã phiếu · khách · phạm vi"; rỗng khi chưa đọc được phiếu. */
  readonly title: string | null;
  readonly error: string | null;
  readonly attempts: number;
  readonly updatedAt: string;
}

/**
 * Liên kết của báo giá với hệ ngoài (phiếu khối lượng Testinghub). `origin`: `ERP` là báo giá lập ở ERP đã gửi sang,
 * `EXTERNAL` là báo giá tạo từ phiếu lập bên đó. Chưa gửi được thì `externalId` rỗng và `error` là lý do.
 */
export interface QuoteExternalLink {
  readonly system: QuoteExternalSystem;
  readonly externalId: string | null;
  readonly origin: 'ERP' | 'EXTERNAL' | null;
  /** Trạng thái phiếu bên hệ ngoài ở lần đọc gần nhất (`draft`, `confirmed`, `cancelled`); rỗng là chưa đọc. */
  readonly externalStatus: string | null;
  readonly syncedAt: string | null;
  readonly error: string | null;
  readonly errorAt: string | null;
}

/** Phiên duyệt qua Quy trình của phiên bản đang xem. */
export interface QuoteProcedureLink {
  readonly id: string;
  readonly status: ProcedureLinkStatus;
  readonly instanceId: string | null;
  readonly instanceCode: string | null;
  readonly result: string | null;
  readonly lastError: string | null;
  readonly attempts: number;
}

/** Một dòng lịch sử (nhật ký chuyển trạng thái). */
export interface QuoteHistoryEntry {
  readonly id: string;
  readonly at: string;
  readonly action: string;
  readonly fromStatus: string | null;
  readonly toStatus: string | null;
  readonly actorId: string | null;
  readonly reason: string | null;
  readonly versionNo: number | null;
}

/** Hợp đồng (và đơn, nếu chuyển cả đơn) sinh từ báo giá. */
export interface QuoteConversionRef {
  readonly contractId: string;
  readonly contractCode: string;
  /** Rỗng khi báo giá được gắn vào hợp đồng lập tay (không sinh đơn); đơn lập từ hợp đồng. */
  readonly orderId: string | null;
  readonly orderCode: string | null;
}

export interface QuoteDetail extends QuoteSummary {
  /**
   * Chỉ xem: bản ghi thấy được nhờ phạm vi xem theo nhánh (Phân quyền → Phạm vi xem), ngoài phạm vi ghi của người gọi.
   * Giao diện ẩn mọi nút sửa, xoá, chuyển trạng thái; máy chủ vẫn chặn (403). Vắng là không giới hạn thêm.
   */
  readonly readOnly?: boolean;
  /**
   * Ngoài phạm vi dữ liệu của người gọi, mở được chỉ vì đang đến lượt họ duyệt (luôn kèm `readOnly`). Hết lượt thì máy chủ
   * trả 404, giao diện quay về danh sách.
   */
  readonly approverOnly?: boolean;
  readonly acceptedVersion: number | null;
  readonly convertedAt: string | null;
  /** Có khi đã chuyển thành hợp đồng (`convertedAt`). */
  readonly conversion?: QuoteConversionRef | null;
  readonly createdAt: string;
  readonly versions: readonly QuoteVersionSummary[];
  /** Phiên bản đang xem (mặc định phiên bản hiện tại). */
  readonly version: QuoteVersion;
  readonly procedure: QuoteProcedureLink | null;
  /** Liên kết với phiếu khối lượng Testinghub; rỗng khi báo giá chưa liên kết và chưa có lỗi gửi. */
  readonly external?: QuoteExternalLink | null;
  readonly history: readonly QuoteHistoryEntry[];
  /**
   * Phiên bản hiện tại đang Nháp: lý do sẽ cần duyệt nếu người đang xem gửi
   * duyệt ngay (rỗng là duyệt thẳng). Phiên bản khác: rỗng (null).
   */
  readonly approvalCheck: readonly QuoteApprovalReason[] | null;
  /**
   * Luồng duyệt Hoạt động của Báo giá (Kinh doanh → Cấu hình → Quy trình duyệt); có thì luồng quyết định ai duyệt và
   * mọi báo giá gửi duyệt đều đi theo luồng. Rỗng: dùng cách duyệt theo ngưỡng như trước.
   */
  readonly approvalFlow?: { readonly id: string; readonly name: string; readonly showDiagram: boolean } | null;
  /** PAKD của phiên bản đang xem; rỗng khi chưa lập. Người duyệt thấy doanh thu, giá vốn, lợi nhuận qua đây. */
  readonly businessPlan?: BusinessPlanDetail | null;
  /** Quy định của công ty về PAKD áp cho phiên bản đang xem; vắng là tuỳ chọn như trước. */
  readonly businessPlanGate?: QuoteBusinessPlanGate;
  /**
   * Báo giá (hoặc PAKD trình riêng của phiên bản hiện tại) đang chờ chính người xem duyệt (plan mục 17.4): qua Quy trình
   * thì người xem thao tác được trên hồ sơ đang chạy; trực tiếp thì có quyền duyệt, trong phạm vi và không phải người trình.
   */
  readonly awaitingMyApproval?: CrmTaskApprovalTarget | null;
}

export interface QuoteListQuery {
  readonly tracking?: 'open' | 'help' | 'likely' | 'feedback' | 'overdue';
  /**
   * Màn duyệt danh sách xin thêm bản ghi thấy nhờ phạm vi xem theo nhánh (chỉ xem). Ô chọn để gắn đối tượng không gửi
   * cờ này nên chỉ thấy bản ghi mình được ghi.
   */
  readonly includeBranch?: boolean | 'true';
  readonly q?: string;
  readonly status?: QuoteStatus;
  readonly customerId?: string;
  readonly opportunityId?: string;
  readonly ownerUserId?: string;
  readonly cursor?: string;
  /** Trang cần xem (từ 1), thay cho `cursor`: trả kèm `page` và `total` để chọn trang bất kỳ. */
  readonly page?: number;
  /** Sắp xếp khi phân trang theo số trang: `key` tăng dần, `-key` giảm dần; khoá trong `QUOTE_SORT_KEYS`. */
  readonly sort?: string;
  readonly limit?: number;
  /** Chỉ báo giá đang chờ chính người xem duyệt (báo giá hoặc PAKD trình riêng), plan mục 17.4. */
  readonly awaitingMyApproval?: boolean;
  /** Chỉ báo giá gắn được vào hợp đồng mới: khách đã chấp nhận, chưa chuyển hay gắn hợp đồng nào. */
  readonly contractLinkable?: boolean;
}

export interface CreateQuoteRequest {
  /** Bảng giá; rỗng thì chọn sau (chưa chọn thì chưa thêm được dòng). */
  readonly priceListId?: string | null;
  /** Lập từ cơ hội: khách và người phụ trách lấy theo cơ hội. */
  readonly opportunityId?: string | null;
  /** Tạo dự án cùng lần lưu báo giá. Cần customerId, không dùng cùng opportunityId. */
  readonly newOpportunityName?: string;
  /** Lập thẳng cho khách hoặc tạo nhanh dự án cho khách. */
  readonly customerId?: string | null;
  readonly validUntil?: string | null;
  readonly note?: string | null;
  readonly ownerUserId?: string | null;
  /** Mã nhập tay hoặc đã sinh bằng `POST /v1/quotes/code/generate`; rỗng thì hệ thống sinh. Trùng mã: 409. */
  readonly code?: string | null;
  /** Rỗng: `Báo giá <mã>`. */
  readonly quoteName?: string | null;
  readonly quoteDate?: string | null;
  /** Rỗng: mẫu mặc định. */
  readonly templateId?: string | null;
  /** Rỗng: loại mặc định. */
  readonly quoteTypeId?: string | null;
  /** Giá trị trường tuỳ biến theo id định nghĩa; kiểm kiểu và lựa chọn, chưa ép bắt buộc (báo giá chưa có dòng). */
  readonly customFields?: Readonly<Record<string, CustomFieldValue | null>>;
  /** Trường thêm nhanh: thay toàn bộ danh sách (xem `SaveQuoteExtraField`). */
  readonly extraFields?: readonly SaveQuoteExtraField[] | null;
  /**
   * Cột thêm nhanh của bảng dòng hàng: thay toàn bộ danh sách (xem `SaveQuoteLineColumn`). Không gửi: tự thêm các cột người
   * lập đã tick "Lưu dùng lại".
   */
  readonly lineColumns?: readonly SaveQuoteLineColumn[] | null;
  /**
   * Tổ chức báo giá (plan mục 16.2). Không gửi: tổ chức mặc định (nếu có). `null`: không chọn. Tổ chức phải đang bật.
   */
  readonly organizationId?: string | null;
  /** Thông tin tổ chức sửa tay; không gửi thì chép từ tổ chức đã chọn. */
  readonly seller?: QuoteSeller | null;
}

export interface UpdateQuoteVersionRequest {
  readonly revision: number;
  readonly validUntil?: string | null;
  readonly priceDate?: string | null;
  /** Đổi bảng giá thì tính lại mọi dòng (dòng ghi đè giữ ghi đè). `null` khi đã có dòng: `PRICE_LIST_REQUIRED`. */
  readonly priceListId?: string | null;
  readonly note?: string | null;
  readonly shipping?: { readonly amount: number; readonly vatRate?: number | null; readonly cost?: number | null } | null;
  /** Đổi mã khi còn Nháp; trùng mã: 409. */
  readonly code?: string;
  readonly quoteName?: string | null;
  readonly quoteDate?: string | null;
  /** Đổi mẫu thì chế độ chiết khấu và thuế theo mẫu mới. Báo giá đã có mẫu không được bỏ mẫu. */
  readonly templateId?: string | null;
  readonly quoteTypeId?: string | null;
  /** Chỉ nhập được khi mẫu chiết khấu theo tổng đơn; `null` là xoá. */
  readonly orderDiscount?: QuoteOrderAmountInput | null;
  /** Chỉ nhập được khi mẫu thuế theo tổng đơn; `null` là xoá. */
  readonly orderTax?: QuoteOrderAmountInput | null;
  /** Thay toàn bộ danh sách khoản phí. */
  readonly fees?: readonly QuoteFee[];
  /**
   * Giá trị trường tuỳ biến theo id định nghĩa; chỉ gửi trường cần đổi (`null` là xoá). Khi lưu, trường bắt buộc còn
   * thiếu thì 400 nêu tên trường.
   */
  readonly customFields?: Readonly<Record<string, CustomFieldValue | null>>;
  /** Trường thêm nhanh: thay toàn bộ danh sách (xem `SaveQuoteExtraField`). */
  readonly extraFields?: readonly SaveQuoteExtraField[] | null;
  /** Cột thêm nhanh của bảng dòng hàng: thay toàn bộ danh sách (thứ tự mảng là thứ tự hiển thị); `null` hoặc `[]` là bỏ hết cột (và giá trị ô). */
  readonly lineColumns?: readonly SaveQuoteLineColumn[] | null;
  /** Giá trị ô của cột thêm nhanh: gộp vào hiện có, chỉ gửi ô cần đổi (`null` hoặc rỗng là xoá ô). Id dòng, id cột không có trong phiên bản: 400. */
  readonly lineCells?: SaveQuoteLineCells;
  /** Khoá cột chuẩn bị tắt ở báo giá này: thay toàn bộ danh sách (`null` hoặc `[]` là bật lại hết); khoá lạ bị bỏ. */
  readonly hiddenLineColumns?: readonly string[] | null;
  /**
   * Thứ tự hiển thị của mọi cột: mảng `std:<khoá cột chuẩn>` và id cột thêm nhanh (cột thêm nhanh mới gửi kèm `id` tự sinh ở
   * `lineColumns` để đặt đúng vị trí). Thay toàn bộ; `null` hoặc `[]` về mặc định; mã lạ bị bỏ, cột thiếu tự thêm vào cuối.
   */
  readonly lineColumnOrder?: readonly string[] | null;
  /**
   * Thứ tự dòng mới: id của MỌI dòng trong phiên bản, mỗi id đúng một lần; số dòng đánh lại từ 1. Không gửi thì giữ thứ
   * tự cũ. Danh sách sai: 400 `LINE_ORDER_INVALID`. Chỉ khi Nháp (409 `QUOTE_NOT_DRAFT`, không sinh phiên bản mới).
   */
  readonly lineSequence?: readonly string[];
  /** Đổi tổ chức (chỉ khi Nháp); `null` là bỏ. Đổi mà không gửi `seller` thì chép thông tin tổ chức mới. */
  readonly organizationId?: string | null;
  /** Sửa thông tin tổ chức riêng cho báo giá; `null` là xoá. */
  readonly seller?: QuoteSeller | null;
}

export interface SaveQuoteLineRequest {
  readonly revision: number;
  /** Mặt hàng trong danh mục Kho. Bỏ trống khi `freeName` có giá trị (dòng tự do). */
  readonly materialId?: string;
  /**
   * Dòng tự do (không lấy từ danh mục Kho): tên hàng hoá, dịch vụ. Có `freeName` thì `unit` và `overrideUnitPrice` bắt buộc,
   * `overrideDiscountPercent` bị từ chối (giá nhập là giá bán), `overrideVatRate` rỗng là thuế mặc định. Khi sửa dòng tự do,
   * gửi `freeName` để đổi tên. Dòng tự do không tồn kho, không giá vốn.
   */
  readonly freeName?: string | null;
  readonly quantity: number;
  /** Đơn vị bán; mặc định đơn vị trong danh mục Kho. */
  readonly unit?: string | null;
  readonly overrideUnitPrice?: number | null;
  readonly overrideDiscountPercent?: number | null;
  /** Thuế suất sửa tay (0–100%, 2 chữ số thập phân); rỗng là theo bảng giá hoặc hợp đồng. */
  readonly overrideVatRate?: number | null;
  /** Thiết bị của dòng (xem `QuoteLine.plantName`); vắng là giữ như cũ, `null` hoặc chuỗi rỗng là xoá. */
  readonly plantName?: string | null;
  readonly voltageKv?: number | null;
  readonly deviceName?: string | null;
}

/** Một mặt hàng trong lô thêm dòng; `revision` chung nằm ở `AddQuoteLinesRequest`. */
export type QuoteLineInput = Omit<SaveQuoteLineRequest, 'revision'>;

/** Thêm nhiều dòng vào báo giá Nháp một lần: tất cả hoặc không dòng nào. */
export interface AddQuoteLinesRequest {
  readonly revision: number;
  readonly lines: readonly QuoteLineInput[];
  /**
   * Chèn lô dòng ngay trước dòng có số thứ tự này (phase 3, menu "Chèn"); các dòng từ vị trí đó dời xuống và số thứ
   * tự đánh lại liên tục. Không truyền: thêm cuối như cũ. Số không có trong phiên bản: 400 `LINE_POSITION_INVALID`.
   */
  readonly beforeLineNo?: number;
}

/** Mã lỗi 400 khi `beforeLineNo` không phải số thứ tự của một dòng trong phiên bản. */
export const QUOTE_LINE_POSITION_INVALID_CODE = 'LINE_POSITION_INVALID';

/** Mã lỗi khi `lineSequence` không khớp các dòng đang có của phiên bản. */
export const QUOTE_LINE_ORDER_INVALID_CODE = 'LINE_ORDER_INVALID';

/** Lỗi của một dòng trong lô; `line` đánh số từ 1 theo thứ tự gửi lên. */
export interface QuoteLineError {
  readonly line: number;
  readonly materialId: string | null;
  readonly code: string;
  readonly message: string;
}

/** Mã lỗi 400 khi lô có dòng lỗi; `details.errors` là danh sách `QuoteLineError`. */
export const QUOTE_LINES_INVALID_CODE = 'LINES_INVALID';

export interface QuoteRevisionRequest {
  readonly revision: number;
}

export interface QuoteDecisionRequest {
  readonly revision: number;
  readonly reason?: string | null;
}

/** Một dòng khác nhau giữa hai phiên bản, khớp theo mặt hàng và đơn vị. */
export interface QuoteLineDifference {
  readonly materialId: string;
  readonly materialCode: string;
  readonly materialName: string;
  readonly unit: string;
  readonly change: 'ADDED' | 'REMOVED' | 'CHANGED';
  /** Trường đã đổi (quantity, unitPrice, discountPercent, vatRate, lineTotal...). */
  readonly fields: readonly string[];
  readonly from: Pick<QuoteLine, 'quantity' | 'unitPrice' | 'discountPercent' | 'vatRate' | 'lineAmount' | 'lineTotal'> | null;
  readonly to: Pick<QuoteLine, 'quantity' | 'unitPrice' | 'discountPercent' | 'vatRate' | 'lineAmount' | 'lineTotal'> | null;
}

export interface QuoteComparison {
  readonly quoteId: string;
  readonly from: QuoteVersion;
  readonly to: QuoteVersion;
  readonly lines: readonly QuoteLineDifference[];
  /** Chênh lệch tổng (bản sau trừ bản trước). */
  readonly totalsDelta: Pick<QuoteTotals, 'netAmount' | 'vatAmount' | 'totalAmount' | 'profit'>;
}

// ---------------------------------------------------------------------------
// Danh mục mặt hàng (đọc từ Kho)
// ---------------------------------------------------------------------------

export interface CatalogMaterialStock {
  readonly warehouseId: string;
  readonly warehouseCode: string;
  readonly available: number;
}

export interface CrmCatalogMaterial {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly unit: string | null;
  readonly kind: string | null;
  readonly category: string | null;
  /** Phân loại hàng hoá/dịch vụ khai ở Kho; rỗng là chưa khai. */
  readonly tradeCategory?: string | null;
  /** Giá bán khai ở Kho (cột Giá của màn Hàng hóa); rỗng là chưa khai. */
  readonly salePrice?: number | null;
  /** Thuế suất khai ở Kho (%); rỗng là chưa khai (tính 10%). */
  readonly vatRate?: number | null;
  /** Giá vốn bình quân hiện tại (ước tính); rỗng với dịch vụ. */
  readonly avgCost: number | null;
  /** Tồn khả dụng gộp các kho; rỗng với dịch vụ. */
  readonly totalAvailable: number | null;
  readonly availableByWarehouse: readonly CatalogMaterialStock[] | null;
}

/** Nhóm mặt hàng ở Kho (mã `kind`): hàng hoá có tồn, hoặc dịch vụ. */
export const CATALOG_MATERIAL_KINDS = ['STOCK', 'SERVICE'] as const;
export type CatalogMaterialKind = (typeof CATALOG_MATERIAL_KINDS)[number];
export const CATALOG_MATERIAL_KIND_LABELS: Readonly<Record<CatalogMaterialKind, string>> = { STOCK: 'Hàng hóa', SERVICE: 'Dịch vụ' };

/** Một trang tìm mặt hàng (`GET /catalog/materials`); `nextCursor` rỗng là hết. */
export interface CrmCatalogPage {
  readonly items: readonly CrmCatalogMaterial[];
  readonly nextCursor: string | null;
}

// ---------------------------------------------------------------------------
// Cách duyệt và ngưỡng duyệt
// ---------------------------------------------------------------------------

export const APPROVAL_KINDS = ['QUOTE', 'ORDER_CREDIT', 'TENDER_PLAN', 'BUSINESS_PLAN'] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];

export const APPROVAL_KIND_LABELS: Readonly<Record<ApprovalKind, string>> = {
  QUOTE: 'Báo giá vượt ngưỡng',
  ORDER_CREDIT: 'Đơn bán vượt hạn mức công nợ',
  TENDER_PLAN: 'Phương án chào thầu',
  /** PAKD trình riêng (không kèm báo giá); PAKD đi kèm báo giá theo kết quả duyệt báo giá (D3-30). */
  BUSINESS_PLAN: 'Phương án kinh doanh trình riêng',
};

export const APPROVAL_MODES = ['DIRECT', 'PROCEDURE'] as const;
export type ApprovalMode = (typeof APPROVAL_MODES)[number];

export const APPROVAL_MODE_LABELS: Readonly<Record<ApprovalMode, string>> = {
  DIRECT: 'Duyệt trực tiếp trong CRM',
  PROCEDURE: 'Duyệt qua Quy trình',
};

export interface ApprovalBinding {
  readonly kind: ApprovalKind;
  readonly mode: ApprovalMode;
  readonly procedureDefinitionId: string | null;
  readonly procedureDefinitionName: string | null;
  readonly updatedAt: string | null;
  /** Có khi cách duyệt đang do một luồng duyệt Hoạt động (Quy trình duyệt trong Kinh doanh) quyết định. */
  readonly flowId?: string | null;
  readonly flowName?: string | null;
}

export interface SaveApprovalBindingRequest {
  readonly mode: ApprovalMode;
  readonly procedureDefinitionId?: string | null;
}

/** Quy trình đã công bố để chọn khi gắn. */
export interface ProcedureDefinitionOption {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

/**
 * Ngưỡng duyệt báo giá (PRC-05). Hạn mức chiết khấu (%) theo vai trò người
 * lập: quản lý (`crm.read.all`), trưởng nhóm (`crm.quote.approve`), nhân viên
 * (còn lại); rỗng là không giới hạn.
 */
export interface QuoteApprovalSettings {
  readonly roleLimits: {
    readonly staff: number | null;
    readonly teamLead: number | null;
    readonly manager: number | null;
  };
  readonly minMarginPercent: number;
  /** Báo giá có ít nhất một dòng tự do thì phải duyệt, ở mọi vai trò người lập. */
  readonly requireApprovalForFreeLines: boolean;
}

export const DEFAULT_QUOTE_APPROVAL_SETTINGS: QuoteApprovalSettings = {
  roleLimits: { staff: 5, teamLead: 15, manager: null },
  minMarginPercent: 10,
  requireApprovalForFreeLines: false,
};
