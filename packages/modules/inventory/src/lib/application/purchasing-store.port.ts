import type {
  PurchaseDemandLine,
  PurchaseOrder,
  PurchaseOrderListQuery,
  PurchasePurpose,
  PurchasePurposeRef,
  Supplier,
  SupplierListQuery,
} from '@enterprise-platform/contracts-inventory';

export const PURCHASING_STORE = Symbol('PURCHASING_STORE');

export interface NewSupplier {
  readonly code: string | null;
  readonly name: string;
  readonly taxCode: string | null;
  readonly contactName: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly address: string | null;
  readonly note: string | null;
  readonly isActive: boolean;
  readonly createdBy: string | null;
}

export type SupplierPatch = Partial<Omit<NewSupplier, 'code' | 'createdBy'>>;

export interface PurchaseOrderSourceInput {
  readonly proposalLineId: string;
  readonly quantity: number;
}

export interface PurchaseOrderLineInput {
  readonly materialCode: string;
  readonly quantity: number;
  readonly unitPrice: number;
  readonly vatRate: number | null;
  readonly note: string | null;
  readonly sources: readonly PurchaseOrderSourceInput[];
}

/** Nội dung đơn mua đã chuẩn hoá (dùng cho tạo mới và thay toàn bộ đơn nháp). */
export interface PurchaseOrderInput {
  readonly supplierId: string;
  readonly purpose: PurchasePurpose;
  readonly purposeRefs: readonly PurchasePurposeRef[];
  /** YYYY-MM-DD; `null` là hôm nay. */
  readonly orderDate: string | null;
  readonly expectedOn: string | null;
  readonly note: string | null;
  readonly lines: readonly PurchaseOrderLineInput[];
}

export interface PurchaseDecisionInput {
  readonly userId: string;
  readonly decision: 'APPROVED' | 'REJECTED';
  readonly note: string | null;
  /** Suất của người quyết định: 'P', 'F', 'U:<id>' hoặc 'OVERRIDE'. */
  readonly slot: string;
  /** 'ANY': duyệt một lần là xong. Danh sách: mọi suất này phải đã duyệt (hoặc suất 'OVERRIDE'). */
  readonly completesOn: 'ANY' | readonly string[];
}

export interface PurchaseApprovalRow {
  readonly userId: string;
  readonly slot: string;
  readonly decision: 'APPROVED' | 'REJECTED';
  readonly decidedAt: string;
  readonly note: string | null;
}

export interface PurchaseApprovalContext {
  readonly round: number;
  readonly submittedBy: string | null;
  /** Chỉ các quyết định của vòng hiện tại. */
  readonly records: readonly PurchaseApprovalRow[];
  /** Hồ sơ Quy trình của vòng hiện tại khi duyệt theo quy trình. */
  readonly procedureInstanceId?: string | null;
  readonly procedureInstanceCode?: string | null;
}

/** Hồ sơ Quy trình vừa mở cho một lần gửi duyệt. */
export interface ProcedureInstanceRef {
  readonly id: string;
  readonly code: string | null;
}

/** Kết quả hồ sơ Quy trình áp vào đối tượng đang Chờ duyệt. */
export type ProcedureOutcomeKind = 'APPROVED' | 'REJECTED' | 'CANCELLED';

/** Dòng nhu cầu cần mua chưa kèm gợi ý (đang về, nhà cung cấp gần nhất); service ghép thêm. */
export type PurchaseDemandBase = Omit<PurchaseDemandLine, 'incoming' | 'lastSupplier' | 'lastUnitPrice'>;

/** Dòng đơn mua còn mở của một vật tư, để tính số đang về chưa dành cho đề xuất nào. */
export interface OpenPurchaseLine {
  readonly orderId: string;
  readonly status: string;
  readonly lineId: string;
  readonly materialCode: string;
  readonly quantity: number;
  /** Tổng số lượng đã gắn nguồn đề xuất. */
  readonly sourced: number;
}

export interface MaterialPurchaseHistory {
  readonly supplier: { readonly id: string; readonly code: string; readonly name: string };
  readonly unitPrice: number;
}

/** Số lượng đề xuất đã gắn vào đơn mua nội bộ, để màn đề xuất hiện tiến độ. */
export interface ProposalPurchaseSummary {
  readonly orders: readonly { id: string; code: string; status: string; supplierName: string; quantity: number }[];
  /** Số đã đặt theo mã vật tư (đơn còn hiệu lực). */
  readonly orderedByMaterial: ReadonlyMap<string, number>;
}

export interface PurchasingStore {
  listSuppliers(tenantId: string, query: SupplierListQuery): Promise<Supplier[]>;
  /** Mã trùng thì ném 409. */
  createSupplier(tenantId: string, input: NewSupplier): Promise<Supplier>;
  /** `null` nếu không có nhà cung cấp. */
  updateSupplier(tenantId: string, id: string, patch: SupplierPatch): Promise<Supplier | null>;

  listOrders(tenantId: string, query: PurchaseOrderListQuery): Promise<PurchaseOrder[]>;
  getOrder(tenantId: string, id: string): Promise<PurchaseOrder | null>;
  /**
   * Tạo đơn nháp. Kiểm trong cùng transaction: nhà cung cấp còn dùng, vật tư có thật, nguồn là dòng của đề xuất Chờ xử lý
   * đúng vật tư, tổng số lượng gắn vào một dòng đề xuất (qua mọi đơn còn hiệu lực) không vượt số cần.
   */
  createOrder(tenantId: string, input: PurchaseOrderInput, actorId: string | null): Promise<PurchaseOrder>;
  /** Thay toàn bộ đơn nháp; đơn không còn Nháp thì 409; không có đơn thì `null`. */
  replaceOrder(tenantId: string, id: string, input: PurchaseOrderInput): Promise<PurchaseOrder | null>;
  /**
   * Nháp -> Đã duyệt (`approveNow`, đơn không qua duyệt) hoặc Chờ duyệt; ghi người gửi. Kiểm lại các đề xuất nguồn còn
   * Chờ xử lý. `null` nếu không có đơn.
   */
  submitOrder(
    tenantId: string,
    id: string,
    actorId: string | null,
    approveNow: boolean,
    /** Hồ sơ Quy trình đã mở cho vòng duyệt này (cách duyệt theo quy trình). */
    instance?: ProcedureInstanceRef,
  ): Promise<PurchaseOrder | null>;
  /**
   * Áp kết quả hồ sơ Quy trình vào đơn đang Chờ duyệt có đúng hồ sơ này: Đã duyệt, Bị từ chối, hoặc về Nháp (hồ sơ bị
   * huỷ, sang vòng duyệt mới). Đơn không còn khớp thì không đổi, trả `null`.
   */
  applyProcedureOutcome(tenantId: string, id: string, instanceId: string, outcome: ProcedureOutcomeKind): Promise<PurchaseOrder | null>;
  /** Các đơn đang Chờ duyệt có hồ sơ Quy trình, để đối soát. */
  listPendingProcedure(tenantId: string): Promise<{ id: string; instanceId: string }[]>;
  /**
   * Ghi một quyết định của người duyệt trong cùng transaction với việc khoá đơn (đơn phải Chờ duyệt). Từ chối: đơn thành
   * Bị từ chối kèm lý do. Duyệt: đơn thành Đã duyệt khi `completesOn` là 'ANY' hoặc mọi suất trong danh sách đã duyệt.
   * Một người chỉ quyết định một lần mỗi vòng, một suất chỉ dùng một lần (409). `null` nếu không có đơn.
   */
  decideOrder(tenantId: string, id: string, input: PurchaseDecisionInput): Promise<PurchaseOrder | null>;
  /** Chờ duyệt -> Nháp, sang vòng duyệt mới. `null` nếu không có đơn. */
  withdrawOrder(tenantId: string, id: string): Promise<PurchaseOrder | null>;
  /** Vòng duyệt hiện tại và các quyết định đã có, theo từng đơn. */
  approvalContexts(tenantId: string, orderIds: readonly string[]): Promise<Map<string, PurchaseApprovalContext>>;
  /** Nháp, Chờ duyệt, Đã duyệt hoặc Bị từ chối -> Đã huỷ. `null` nếu không có đơn. */
  cancelOrder(tenantId: string, id: string, actorId: string | null, note: string | null): Promise<PurchaseOrder | null>;
  /**
   * Cập nhật trạng thái nhập của đơn đã duyệt (Đã duyệt, Đã nhập một phần, Đã nhập đủ). Đơn ở trạng thái khác thì không
   * đổi, trả đơn hiện tại; `null` nếu không có đơn.
   */
  setReceiptStatus(tenantId: string, id: string, status: 'APPROVED' | 'PARTIALLY_RECEIVED' | 'RECEIVED'): Promise<PurchaseOrder | null>;
  /** Id các đề xuất vật tư mà đơn phục vụ (qua nguồn của các dòng đơn). */
  proposalIdsOfOrder(tenantId: string, id: string): Promise<string[]>;
  /** Nhu cầu còn phải mua của các đề xuất đã duyệt (OPEN). */
  demand(tenantId: string): Promise<PurchaseDemandBase[]>;
  /** Các dòng đơn mua Chờ duyệt, Đã duyệt hoặc Nhập một phần của những vật tư này. */
  openLines(tenantId: string, materialCodes: readonly string[]): Promise<OpenPurchaseLine[]>;
  /** Nhà cung cấp và đơn giá của đơn mua đã duyệt gần nhất theo từng vật tư (khoá là mã vật tư viết hoa). */
  purchaseHistory(tenantId: string, materialCodes: readonly string[]): Promise<Map<string, MaterialPurchaseHistory>>;
  /** Tổng hợp đơn mua nội bộ theo từng đề xuất (khoá là id đề xuất). */
  proposalSummaries(tenantId: string, proposalIds: readonly string[]): Promise<Map<string, ProposalPurchaseSummary>>;
}
