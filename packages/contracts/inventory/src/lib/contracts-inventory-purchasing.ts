import type { StockDocumentLotInput } from './contracts-inventory.js';

/**
 * Mua hàng của Kho: nhà cung cấp và đơn mua. Đơn mua là thực thể của Kho (không phụ thuộc hồ sơ mua của Quy trình);
 * mỗi dòng mua có thể gắn với các dòng đề xuất vật tư mà nó phục vụ. Gộp nhiều đề xuất vào một đơn, hay tách một đề xuất
 * ra nhiều đơn, do thủ kho quyết. Không chia hàng khi nhập: phiếu nhập chỉ ghi nhớ nhập từ đơn mua nào (Đợt 4).
 */

export interface Supplier {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly taxCode: string | null;
  readonly contactName: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly address: string | null;
  readonly note: string | null;
  readonly isActive: boolean;
  readonly createdAt: string;
}

export interface SupplierListQuery {
  readonly search?: string;
  /** Mặc định chỉ nhà cung cấp đang dùng; `all` gồm cả đã ngừng. */
  readonly status?: 'active' | 'inactive' | 'all';
}

export interface SaveSupplierRequest {
  /** Bỏ trống khi tạo để Kho tự cấp mã (NCC-000001). Không đổi mã sau khi tạo. */
  readonly code?: string;
  readonly name: string;
  readonly taxCode?: string | null;
  readonly contactName?: string | null;
  readonly phone?: string | null;
  readonly email?: string | null;
  readonly address?: string | null;
  readonly note?: string | null;
  readonly isActive?: boolean;
}

/**
 * Trạng thái đơn mua. Đợt 2 dùng DRAFT, APPROVED, CANCELLED; PENDING_APPROVAL và REJECTED dành cho luồng duyệt (Đợt 3);
 * PARTIALLY_RECEIVED và RECEIVED do nhập kho theo đơn (Đợt 4). Khai đủ từ đầu để ràng buộc dữ liệu không phải đổi.
 */
export const PURCHASE_ORDER_STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED'] as const;
export type PurchaseOrderStatus = (typeof PURCHASE_ORDER_STATUSES)[number];

export const PURCHASE_ORDER_STATUS_LABELS: Readonly<Record<PurchaseOrderStatus, string>> = {
  DRAFT: 'Chưa gửi duyệt',
  PENDING_APPROVAL: 'Chờ duyệt',
  APPROVED: 'Đã duyệt',
  REJECTED: 'Bị từ chối',
  PARTIALLY_RECEIVED: 'Nhập một phần',
  RECEIVED: 'Đã nhập đủ',
  CANCELLED: 'Đã huỷ',
};

/** Dòng đề xuất vật tư mà một dòng mua phục vụ, kèm số lượng của dòng mua dành cho dòng đề xuất đó. */
export interface PurchaseOrderLineSource {
  readonly proposalId: string;
  readonly proposalCode: string;
  readonly proposalLineId: string;
  readonly quantity: number;
}

export interface PurchaseOrderLine {
  readonly id: string;
  readonly lineNo: number;
  readonly materialCode: string;
  readonly materialName: string;
  readonly unit: string;
  readonly quantity: number;
  readonly unitPrice: number;
  /** Thuế suất VAT (%); `null` là chưa khai. */
  readonly vatRate: number | null;
  readonly note: string | null;
  readonly sources: readonly PurchaseOrderLineSource[];
  /** Đã nhập (cộng các phiếu nhập đã ghi sổ của đơn, trừ phần đã đảo). Có khi đơn đã duyệt. */
  readonly received?: number;
  /** Còn phải nhập, không âm. */
  readonly remaining?: number;
}

/** Phiếu nhập kho tạo từ một đơn mua. */
export interface PurchaseOrderReceiptRef {
  readonly id: string;
  readonly code: string;
  readonly status: string;
  readonly warehouseCode: string;
  readonly documentDate: string;
  readonly postedAt: string | null;
}

export const PURCHASE_ORDER_SOURCE_TYPE = 'purchase_order';

export interface ReceivePurchaseOrderLineRequest {
  /** Id dòng của đơn mua. */
  readonly orderLineId: string;
  readonly quantity: number;
  /** Mặc định lấy đơn giá của dòng đơn mua. */
  readonly unitCost?: number;
  readonly serials?: readonly string[];
  readonly lot?: StockDocumentLotInput;
  readonly note?: string;
}

/** `POST /v1/purchase-orders/:id/receive`: một lần nhập (một phiếu nhập mua); nhận nhiều đợt được. */
export interface ReceivePurchaseOrderRequest {
  /** Khoá chống lặp (UUID do client sinh). */
  readonly receiptKey: string;
  readonly warehouseCode: string;
  readonly documentDate?: string;
  readonly invoiceNumber?: string;
  readonly note?: string;
  readonly lines: readonly ReceivePurchaseOrderLineRequest[];
}

export interface ReceivePurchaseOrderResult {
  readonly order: PurchaseOrder;
  readonly document: PurchaseOrderReceiptRef;
  readonly replayed: boolean;
}

/**
 * "Mua cho": `STOCK` bổ sung tồn kho; `SALES_ORDER` đơn hàng bán; `PROPOSAL` phiếu đề xuất vật tư; `PROJECT` dự án;
 * `CONTRACT` hợp đồng bán. Với `PROPOSAL` và `SALES_ORDER` đối tượng lấy từ các dòng nguồn đề xuất; `PROJECT` và
 * `CONTRACT` chỉ lưu mã, nhãn do người lập nhập (Kho không ghi vào dữ liệu của phân hệ khác và chưa tra cứu qua API
 * nội bộ nào).
 */
export const PURCHASE_PURPOSES = ['STOCK', 'SALES_ORDER', 'PROPOSAL', 'PROJECT', 'CONTRACT'] as const;
export type PurchasePurpose = (typeof PURCHASE_PURPOSES)[number];

export const PURCHASE_PURPOSE_LABELS: Readonly<Record<PurchasePurpose, string>> = {
  STOCK: 'Bổ sung tồn kho',
  SALES_ORDER: 'Đơn hàng bán',
  PROPOSAL: 'Phiếu đề xuất vật tư',
  PROJECT: 'Dự án',
  CONTRACT: 'Hợp đồng bán',
};

export interface PurchasePurposeRef {
  readonly type: Exclude<PurchasePurpose, 'STOCK'>;
  readonly code: string;
  readonly label?: string | null;
}

export interface PurchaseOrder {
  readonly id: string;
  readonly purpose: PurchasePurpose;
  readonly purposeRefs: readonly PurchasePurposeRef[];
  /**
   * Đề xuất vật tư mà đơn phục vụ đã được duyệt (OPEN) hay chưa: `APPROVED` mọi đề xuất gắn đều đã duyệt; `PENDING` còn
   * đề xuất chưa duyệt; `NONE` không gắn đề xuất nào. Để người duyệt tiền biết nhu cầu đã được duyệt chưa.
   */
  readonly proposalApproved: 'APPROVED' | 'PENDING' | 'NONE';
  readonly code: string;
  readonly status: PurchaseOrderStatus;
  readonly supplierId: string;
  readonly supplierCode: string;
  readonly supplierName: string;
  /** YYYY-MM-DD. */
  readonly orderDate: string;
  /** Ngày dự kiến hàng về (YYYY-MM-DD). */
  readonly expectedOn: string | null;
  readonly note: string | null;
  /** Tổng tiền hàng chưa VAT = tổng (số lượng x đơn giá). */
  readonly subtotal: number;
  readonly createdAt: string;
  readonly createdBy: string | null;
  readonly approvedAt: string | null;
  readonly approvedBy: string | null;
  readonly cancelledAt: string | null;
  readonly cancelNote: string | null;
  /** Lý do từ chối gần nhất khi đơn Bị từ chối. */
  readonly rejectNote?: string | null;
  /** Các phiếu nhập kho đã tạo từ đơn này (không tính phiếu huỷ). */
  readonly receipts?: readonly PurchaseOrderReceiptRef[];
  /** Có khi đơn đang Chờ duyệt, Bị từ chối hoặc Đã duyệt qua luồng duyệt; tính theo người đang xem. */
  readonly approval?: PurchaseOrderApprovalState;
  readonly lines: readonly PurchaseOrderLine[];
}

export interface PurchaseOrderListQuery {
  readonly status?: PurchaseOrderStatus;
  readonly search?: string;
  readonly supplierId?: string;
  /** Chỉ đơn có dòng phục vụ đề xuất vật tư này. */
  readonly proposalId?: string;
  /** `true`: chỉ đơn đang Chờ duyệt mà người đang xem duyệt được. */
  readonly awaitingMe?: boolean;
}

export interface SavePurchaseOrderLineRequest {
  readonly materialCode: string;
  readonly quantity: number;
  readonly unitPrice?: number;
  readonly vatRate?: number | null;
  readonly note?: string | null;
  readonly sources?: readonly { readonly proposalLineId: string; readonly quantity: number }[];
}

/** Tạo đơn mua nháp, hoặc thay toàn bộ nội dung đơn nháp (PUT). */
export interface SavePurchaseOrderRequest {
  readonly supplierId: string;
  /** Mua cho: mặc định `STOCK` (bổ sung tồn kho), hoặc `PROPOSAL` khi có dòng gắn đề xuất. */
  readonly purpose?: PurchasePurpose;
  /** Đối tượng "Mua cho" (đơn bán, dự án, hợp đồng bán, ...); xem `PurchasePurposeRef`. */
  readonly purposeRefs?: readonly PurchasePurposeRef[];
  readonly orderDate?: string;
  readonly expectedOn?: string | null;
  readonly note?: string | null;
  readonly lines: readonly SavePurchaseOrderLineRequest[];
}

export interface CancelPurchaseOrderRequest {
  readonly note?: string;
}

/**
 * Một dòng nhu cầu còn phải mua: dòng đề xuất vật tư đang Chờ xử lý mà tổng số đã gắn vào đơn mua (trừ đơn huỷ hoặc
 * bị từ chối) chưa đủ số cần. Màn "Nhu cầu cần mua" chọn nhiều dòng rồi tạo đơn.
 */
export interface PurchaseDemandLine {
  readonly proposalId: string;
  readonly proposalCode: string;
  readonly proposalLineId: string;
  readonly sourceCode: string | null;
  /** Loại nguồn của đề xuất: `crm_order` (đơn bán), `inventory_issue_request` (phiếu yêu cầu xuất), `inventory_manual` (thủ kho tự lập). */
  readonly sourceType: string | null;
  readonly materialCode: string;
  readonly materialName: string;
  readonly unit: string;
  readonly needed: number;
  /** Đã nằm trong đơn mua còn hiệu lực. */
  readonly ordered: number;
  readonly remaining: number;
  readonly neededOn: string | null;
  readonly warehouseCode: string | null;
  /**
   * Số lượng đang về cho vật tư này mà chưa dành cho đề xuất nào: các dòng đơn mua Chờ duyệt, Đã duyệt hoặc Nhập một
   * phần, lấy số còn phải nhập trừ phần đã gắn nguồn đề xuất. Để thủ kho biết còn hàng đặt dư trước khi đặt thêm.
   */
  readonly incoming: number;
  /** Nhà cung cấp và đơn giá của đơn mua gần nhất đã duyệt cùng vật tư; `null` khi chưa từng mua. */
  readonly lastSupplier: { readonly id: string; readonly code: string; readonly name: string } | null;
  readonly lastUnitPrice: number | null;
}

// ------------------------------------------------- Duyệt đơn mua (Đợt 3)

/**
 * Cách duyệt đơn mua, theo mẫu cấu hình duyệt đơn từ của HRM, bản sao riêng của Kho (không dùng bảng của HRM):
 * - `NOT_APPLICABLE`: không qua duyệt, gửi là Đã duyệt ngay (mặc định, giữ hành vi "Chốt đơn" của Đợt 2).
 * - `POSITION`: người giữ chức danh được chỉ định (kèm chức danh dự phòng tuỳ chọn) duyệt.
 * - `USERS`: đích danh một hoặc hai người được chỉ định duyệt.
 * - `PROCEDURE`: duyệt qua một quy trình đã công bố ở Quy trình (`procedureDefinitionId`); Kho mở hồ sơ khi gửi duyệt và
 *   đồng bộ kết quả (Hoàn thành là Đã duyệt, Từ chối là Bị từ chối).
 * - `DIRECT_MANAGER` (quản lý trực tiếp của người lập): đã khai sẵn nhưng CHƯA dùng được, server từ chối khi lưu cài đặt.
 *
 * Cùng một dạng cấu hình cho mọi loại việc của Kho cần duyệt: đơn mua (`purchase.approval`) và đề xuất vật tư
 * (`proposal.approval`). Phiếu xuất nhập, chuyển, kiểm đếm vẫn dùng `documents.approval`.
 */
export const PURCHASE_APPROVAL_MODES = ['NOT_APPLICABLE', 'POSITION', 'USERS', 'DIRECT_MANAGER', 'PROCEDURE'] as const;
export type PurchaseApprovalMode = (typeof PURCHASE_APPROVAL_MODES)[number];

/** `ANY`: một người duyệt là đủ. `ALL`: duyệt song song, mọi người duyệt đều phải duyệt (chức danh chính và dự phòng, hoặc cả hai người đích danh). */
export type PurchaseApprovalRequirement = 'ANY' | 'ALL';

/** Cài đặt `purchase.approval` của Kho. */
export interface PurchaseApprovalSettings {
  readonly mode: PurchaseApprovalMode;
  readonly requirement: PurchaseApprovalRequirement;
  /** Cho phép người lập đơn tự duyệt; mặc định chặn. */
  readonly allowSelfApproval: boolean;
  /** Chức danh duyệt, chỉ dùng khi `mode` là `POSITION`. */
  readonly positionId?: string;
  readonly fallbackPositionId?: string;
  /** Người duyệt đích danh (1 đến 2 người), chỉ dùng khi `mode` là `USERS`. */
  readonly userIds: readonly string[];
  /** Quy trình đã công bố, chỉ dùng khi `mode` là `PROCEDURE`. */
  readonly procedureDefinitionId?: string;
}

/** Các loại việc của Kho cấu hình duyệt riêng ở màn "Duyệt" (mỗi loại một khoá cài đặt). */
export const INVENTORY_APPROVAL_SUBJECTS = ['material-proposal', 'purchase-order'] as const;
export type InventoryApprovalSubject = (typeof INVENTORY_APPROVAL_SUBJECTS)[number];

export const INVENTORY_APPROVAL_SUBJECT_SETTINGS: Readonly<Record<InventoryApprovalSubject, 'proposal.approval' | 'purchase.approval'>> = {
  'material-proposal': 'proposal.approval',
  'purchase-order': 'purchase.approval',
};

export const INVENTORY_APPROVAL_SUBJECT_LABELS: Readonly<Record<InventoryApprovalSubject, string>> = {
  'material-proposal': 'Đề xuất vật tư',
  'purchase-order': 'Đơn mua',
};

/** Nguồn (`sourceType`) của hồ sơ Quy trình do Kho mở. */
export const INVENTORY_PROCEDURE_SOURCE_TYPES: Readonly<Record<InventoryApprovalSubject, string>> = {
  'material-proposal': 'inventory_material_proposal',
  'purchase-order': 'inventory_purchase_order',
};

/**
 * Quy tắc mua hàng theo tenant (`purchase.rules`).
 * `requireApprovedProposal` bật: đơn mua phải gắn ít nhất một dòng đề xuất vật tư đã duyệt (OPEN) mới gửi duyệt được.
 * Mặc định tắt (cho phép mua trước, đề xuất sau).
 */
export interface PurchaseRulesSettings {
  readonly requireApprovedProposal: boolean;
}

export const PURCHASE_RULES_DEFAULTS: PurchaseRulesSettings = { requireApprovedProposal: false };

/** Quy trình đã công bố để chọn làm cách duyệt (`GET v1/approval/procedures`). */
export interface ApprovalProcedureOption {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

/** Hồ sơ Quy trình của một đơn đang duyệt theo quy trình. */
export interface InventoryApprovalProcedureState {
  readonly instanceId: string;
  readonly instanceCode: string | null;
  /** `running`, `completed`, `rejected`, `cancelled`, `reversed`; rỗng khi chưa đọc được Quy trình. */
  readonly status: string;
  readonly currentStepName: string | null;
  readonly currentAssigneeName: string | null;
  /** Người đang xem được Quy trình giao xử lý (duyệt, từ chối) hồ sơ này ngay lúc này. */
  readonly actionable: boolean;
  /** Không hỏi được Quy trình lúc đọc: trạng thái trên đây là lần đồng bộ trước. */
  readonly unavailable?: boolean;
}

export const PURCHASE_APPROVAL_DEFAULTS: PurchaseApprovalSettings = {
  mode: 'NOT_APPLICABLE',
  requirement: 'ANY',
  allowSelfApproval: false,
  userIds: [],
};

export type PurchaseApprovalDecision = 'APPROVED' | 'REJECTED';

export interface PurchaseOrderApprovalRecord {
  readonly userId: string;
  readonly decision: PurchaseApprovalDecision;
  readonly decidedAt: string;
  readonly note: string | null;
}

/** Tình trạng duyệt của một đơn mua hoặc đề xuất vật tư, tính theo người đang xem. */
export interface InventoryApprovalState {
  readonly mode: PurchaseApprovalMode;
  readonly requirement: PurchaseApprovalRequirement;
  /** Ai phải duyệt, để hiện cho người lập (tên chức danh hoặc tên người). */
  readonly approverLabels: readonly string[];
  readonly approvals: readonly PurchaseOrderApprovalRecord[];
  /** Người đang xem duyệt hoặc từ chối được lúc này. */
  readonly canApprove: boolean;
  /** Người đang xem thu hồi được (người lập, khi đơn đang Chờ duyệt). */
  readonly canWithdraw: boolean;
  /** Có khi `mode` là `PROCEDURE` và đã mở hồ sơ. Duyệt, từ chối làm ở Quy trình (`canApprove` luôn false). */
  readonly procedure?: InventoryApprovalProcedureState;
}

/** Tình trạng duyệt của một đơn mua (cùng dạng với đề xuất vật tư). */
export type PurchaseOrderApprovalState = InventoryApprovalState;

export interface RejectPurchaseOrderRequest {
  /** Lý do từ chối, bắt buộc. */
  readonly note: string;
}
