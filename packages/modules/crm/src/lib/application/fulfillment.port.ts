/**
 * Port sang phân hệ khác cho hợp đồng, đơn bán, giao hàng (GĐ4): Kho (giữ hàng,
 * yêu cầu xuất), kiểm hạn mức công nợ và số còn phải thu của đơn (GĐ5), lệnh
 * gửi lại sang phân hệ khác.
 */

export const CRM_INVENTORY_CLIENT = Symbol('CRM_INVENTORY_CLIENT');
export const CRM_CREDIT_LIMIT_CHECK = Symbol('CRM_CREDIT_LIMIT_CHECK');
export const CRM_ORDER_BALANCE_READER = Symbol('CRM_ORDER_BALANCE_READER');
export const CRM_INTEGRATION_DISPATCHER = Symbol('CRM_INTEGRATION_DISPATCHER');

/** `sourceType` Bán hàng gửi cho Kho (đã chốt ở GĐ4). */
export const CRM_ORDER_SOURCE_TYPE = 'crm_order';
export const CRM_CONTRACT_SOURCE_TYPE = 'crm_contract';
export const CRM_DELIVERY_SOURCE_TYPE = 'crm_delivery';

export interface ReserveStockRequest {
  readonly idempotencyKey: string;
  readonly sourceType: typeof CRM_ORDER_SOURCE_TYPE | typeof CRM_CONTRACT_SOURCE_TYPE;
  readonly sourceId: string;
  /** ISO 8601, sau thời điểm gọi. */
  readonly expiresAt: string;
  readonly notes?: string;
  readonly lines: readonly { readonly materialCode: string; readonly warehouseCode: string; readonly quantity: number }[];
}

export interface ReservedStock {
  readonly reservationId: string;
  readonly reservationCode: string;
  /** Trạng thái phía Kho: PENDING, RESERVED, PARTIALLY_ISSUED, COMPLETED, CANCELLED, EXPIRED. */
  readonly status: string;
  readonly expiresAt: string | null;
}

/** Phần thiếu của một đơn bán gửi Kho thành đề xuất vật tư. */
export interface MaterialProposalInput {
  readonly idempotencyKey: string;
  readonly sourceType: typeof CRM_ORDER_SOURCE_TYPE;
  readonly sourceId: string;
  readonly sourceCode: string;
  readonly note: string;
  readonly actorUserId?: string;
  readonly lines: readonly {
    readonly materialCode: string;
    readonly warehouseCode: string;
    readonly quantity: number;
    /** Ngày cần hàng YYYY-MM-DD (ngày giao dự kiến của đơn), để người mua biết dòng nào gấp. */
    readonly neededOn?: string;
  }[];
}

export interface IssueRequestLine {
  readonly materialCode: string;
  readonly quantity: number;
  readonly reservationId?: string;
}

export interface IssueRequestInput {
  readonly idempotencyKey: string;
  /** Bỏ trống: Kho nhận vào kho tạm, thủ kho chọn kho xuất (Bán hàng không chọn kho, Q-10). */
  readonly warehouseCode?: string;
  readonly sourceType: typeof CRM_DELIVERY_SOURCE_TYPE;
  readonly sourceId: string;
  readonly documentDate?: string;
  readonly note?: string;
  readonly lines: readonly IssueRequestLine[];
}

export interface IssueRequestResult {
  readonly documentId: string;
  readonly documentCode: string;
  readonly status: string;
}

/** Huỷ chứng từ xuất nháp đã yêu cầu cho một đợt giao. */
export interface CancelIssueRequestInput {
  readonly documentId: string;
  /** Id đợt giao (nguồn của chứng từ); Kho kiểm khớp. */
  readonly sourceId: string;
  readonly reason: string | null;
  readonly actorUserId: string | null;
}

/** Yêu cầu Kho lập phiếu nhập trả nháp theo chứng từ xuất đã ghi sổ của một đợt giao. */
export interface CreateIssueReturnInput {
  /** Chứng từ xuất gốc của đợt. */
  readonly documentId: string;
  /** Id đợt giao (nguồn của chứng từ); Kho kiểm khớp. */
  readonly sourceId: string;
  readonly idempotencyKey: string;
  readonly reason: string | null;
  readonly actorUserId: string | null;
}

/** Một dòng chứng từ đã ghi sổ, cùng hình dạng với dòng của `inventory.stock.issued`. */
export interface IssueRequestStatusLine {
  readonly materialId: string;
  readonly materialCode: string;
  readonly quantity: number;
  readonly costAmount: number;
  readonly serials: readonly string[];
  readonly direction: string;
  readonly reservationId: string | null;
  /** Dòng nhập trả: dòng xuất gốc. */
  readonly sourceLineId?: string | null;
}

/** Chứng từ Kho của một đợt giao (đối soát). */
export interface IssueRequestStatus {
  readonly documentId: string;
  readonly documentCode: string;
  /** ISSUE_SALES, RECEIPT_SALES_RETURN...; Kho cũ không trả thì rỗng (coi như chứng từ xuất). */
  readonly docType?: string | null;
  /** DRAFT, PENDING, APPROVED, REJECTED, POSTED, CANCELLED. */
  readonly status: string;
  readonly sourceId: string | null;
  readonly reversesDocumentId: string | null;
  /** Phiếu nhập trả: chứng từ xuất gốc mà phiếu tham chiếu. */
  readonly returnsDocumentId?: string | null;
  readonly postedAt: string | null;
  readonly actorUserId: string | null;
  readonly lines: readonly IssueRequestStatusLine[];
}

/**
 * Kho qua API nội bộ (không đọc `inventory_schema`). Lỗi hạ tầng ném `CrmError`
 * 503 `INVENTORY_UNAVAILABLE`. Kho từ chối thì ném `CrmError` cùng mã, cùng
 * thông điệp tiếng Việt của Kho; thiếu tồn khi giữ hàng là 409
 * `RESERVATION_INSUFFICIENT_STOCK` kèm `details.shortages`.
 */
export interface InventoryClient {
  /** Giữ nhiều dòng một lần, tất cả hoặc không (Q4). Cùng khoá, cùng nội dung trả lại phần giữ đã tạo. */
  reserve(tenantId: string, request: ReserveStockRequest): Promise<ReservedStock>;
  /** Nhả phần chưa xuất; gọi lại với giữ hàng đã đóng không lỗi. */
  release(tenantId: string, reservationCode: string): Promise<void>;
  /** Tạo chứng từ xuất nháp (ISSUE_SALES) cho một đợt giao. */
  createIssueRequest(tenantId: string, request: IssueRequestInput): Promise<IssueRequestResult>;
  /**
   * Huỷ chứng từ xuất chưa ghi sổ của đợt giao (Nháp, Chờ duyệt, Đã duyệt, Từ chối); đã huỷ thì trả lại như cũ. Kho đã
   * ghi sổ: 409 `ISSUE_REQUEST_POSTED`; không có: `STOCK_DOCUMENT_NOT_FOUND`.
   */
  cancelIssueRequest(tenantId: string, input: CancelIssueRequestInput): Promise<IssueRequestResult>;
  /**
   * Phiếu nhập trả hàng bán NHÁP theo chứng từ xuất đã ghi sổ của đợt (phần còn chưa trả); cùng khoá trả phiếu đã lập.
   * Chưa ghi sổ: 409 `ISSUE_REQUEST_NOT_POSTED`; đã đảo: 409 `STOCK_DOCUMENT_ALREADY_REVERSED`; hết hàng để trả: 409
   * `NOTHING_TO_RETURN`.
   */
  createIssueReturn(tenantId: string, input: CreateIssueReturnInput): Promise<IssueRequestResult>;
  /** Chứng từ của các đợt giao (tối đa 100 đợt), để đối soát khi lỡ sự kiện. */
  issueRequestStatuses(tenantId: string, deliveryIds: readonly string[]): Promise<IssueRequestStatus[]>;
  /** Đề xuất vật tư cho phần thiếu khi xác nhận đơn; cùng khoá cùng nội dung trả phiếu đã tạo. Bản giả có thể không có. */
  createMaterialProposal?(tenantId: string, input: MaterialProposalInput): Promise<{ code: string }>;
  /** Huỷ đề xuất vật tư còn chờ của một đơn bán (đơn bị huỷ). Bản giả có thể không có. */
  cancelMaterialProposals?(tenantId: string, sourceId: string, note: string): Promise<void>;
}

/**
 * Kiểm hạn mức công nợ khi xác nhận đơn (D5, T5-10). GĐ4 dùng
 * `AllowAllCreditLimitCheck`; GĐ5 thay bằng bản đọc sổ công nợ: vượt hạn mức
 * thì chặn (`BLOCK`) hoặc đưa đi duyệt (`APPROVAL`, đơn sang Chờ duyệt hạn mức).
 */
export type CreditDecision =
  | { readonly outcome: 'ALLOW' }
  | { readonly outcome: 'BLOCK'; readonly message: string }
  | { readonly outcome: 'APPROVAL'; readonly message: string };

export interface CreditLimitCheck {
  evaluate(input: {
    readonly tenantId: string;
    readonly customerId: string;
    readonly orderId: string;
    readonly orderAmount: number;
  }): Promise<CreditDecision>;
  /**
   * Đưa đơn Nháp sang Chờ duyệt hạn mức cùng yêu cầu duyệt (và phiên Quy trình
   * nếu cấu hình duyệt qua Quy trình). Bản GĐ4 không có: chỉ đổi trạng thái đơn.
   */
  requestApproval?(input: {
    readonly tenantId: string;
    readonly orderId: string;
    readonly revision: number;
    readonly actorId: string;
    readonly orderAmount: number;
    readonly message: string;
  }): Promise<void>;
}

export class AllowAllCreditLimitCheck implements CreditLimitCheck {
  async evaluate(): Promise<CreditDecision> {
    return { outcome: 'ALLOW' };
  }
}

/**
 * Số còn phải thu của một đơn (Q8: đơn tự Hoàn tất khi đã giao đủ và còn phải
 * thu bằng 0). Sổ công nợ có ở GĐ5 (T5-11); trước đó trả `'unknown'` nên đơn
 * không tự Hoàn tất, chỉ đóng tay có lý do.
 */
export interface OrderBalanceReader {
  /**
   * `within`: kết nối của transaction đang mở (đã khoá đơn) để thấy cả dòng sổ
   * vừa ghi trong cùng transaction; không có thì đọc bằng pool.
   */
  outstanding(tenantId: string, orderId: string, within?: BalanceQueryRunner): Promise<number | 'unknown'>;
}

/** Phần tối thiểu của kết nối SQL mà bên đọc số còn phải thu cần. */
export interface BalanceQueryRunner {
  query<TRow = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: TRow[] }>;
}

export class UnknownOrderBalanceReader implements OrderBalanceReader {
  async outstanding(): Promise<'unknown'> {
    return 'unknown';
  }
}

/** Gửi các lệnh đã xếp hàng (nhả giữ hàng...) sang phân hệ khác; lỗi để job thử lại. */
export interface IntegrationDispatcher {
  dispatch(tenantId: string): Promise<number>;
}
