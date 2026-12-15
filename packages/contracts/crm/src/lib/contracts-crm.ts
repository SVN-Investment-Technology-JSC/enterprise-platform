/**
 * Hợp đồng dùng chung giữa giao diện (`feature-crm`) và API (`crm-api`) của
 * phân hệ Bán hàng. Chỉ có kiểu và hằng số; không có logic phụ thuộc server.
 */

/** Mã phân hệ: khoá entitlement, tiền tố quyền và tên schema `crm_schema`. */
export const CRM_MODULE_KEY = 'crm';

/** Gốc API của phân hệ, đi qua gateway. */
export const CRM_API_ROOT = '/api/crm/v1';

/**
 * Quyền của người đang đăng nhập, chỉ để giao diện ẩn hiện. Quyền thật kiểm ở
 * API (guard và tầng application).
 */
export interface CrmCapabilities {
  /** Quản trị viên tenant: có mọi quyền nghiệp vụ của Bán hàng. */
  readonly isTenantAdmin: boolean;
  /** `crm.read.all`: thấy toàn bộ dữ liệu, không lọc theo người phụ trách. */
  readonly canReadAll: boolean;
  /** `crm.opportunity.write`: lead, cơ hội, hoạt động, khách hàng của mình. */
  readonly canWriteOpportunity: boolean;
  /** `crm.quote.write`: lập báo giá. */
  readonly canWriteQuote: boolean;
  readonly canDeleteQuote?: boolean;
  /** `crm.quote.approve`: duyệt báo giá. */
  readonly canApproveQuote: boolean;
  /** `crm.order.write`: lập và xác nhận đơn bán. */
  readonly canWriteOrder: boolean;
  readonly canCancelShippedOrder?: boolean;
  readonly canCloseOrder?: boolean;
  /** `crm.contract.write`: quản lý hợp đồng. */
  readonly canWriteContract: boolean;
  /** `crm.receivable.write`: thu tiền, điều chỉnh công nợ. */
  readonly canReadReceivable?: boolean;
  readonly canWriteReceivable: boolean;
  readonly canApproveOrderCredit?: boolean;
  readonly canWriteCustomerCredit?: boolean;
  readonly canApproveReceivableAdjustment?: boolean;
  /** `crm.warranty.write`: xử lý bảo hành, đổi trả. */
  readonly canWriteWarranty: boolean;
  /** `crm.report.read`: xem báo cáo Bán hàng. */
  readonly canReadReport: boolean;
  readonly canReadInternalDocument?: boolean;
  /** `crm.document.write`: tải lên, phiên bản mới, khoá, đổi đối tượng xem tài liệu. */
  readonly canWriteDocument: boolean;
  /** `crm.document.delete`: xoá tài liệu (cấp đích danh, không đi theo `crm.manage`). */
  readonly canDeleteDocument: boolean;
  /**
   * `crm.quote.cost.read`: xem giá vốn, lợi nhuận, biên của báo giá, phương án kinh doanh, đơn bán, dự toán cơ hội. Người duyệt báo giá
   * và quản trị bán hàng có sẵn (quyền bao hàm); người chỉ lập báo giá hay chỉ xem thì không, phải được cấp riêng.
   */
  readonly canViewQuoteCost: boolean;
  /** `crm.manage`: bảng giá, chính sách, nhóm khách, hạn mức, cấu hình. */
  readonly canManage: boolean;
  /** `crm.approval_flow.read`: xem Quy trình duyệt của Kinh doanh. */
  readonly canReadApprovalFlow?: boolean;
  /** `crm.approval_flow.write`: tạo, sửa, nhân bản luồng duyệt. */
  readonly canWriteApprovalFlow?: boolean;
  /** `crm.approval_flow.activate`: kích hoạt, tạm dừng luồng duyệt. */
  readonly canActivateApprovalFlow?: boolean;
  /** `crm.approval_flow.delete`: xoá luồng duyệt. */
  readonly canDeleteApprovalFlow?: boolean;
}

/** Không có quyền nào: giá trị mặc định khi chưa tải xong trạng thái. */
export const CRM_NO_CAPABILITIES: CrmCapabilities = {
  isTenantAdmin: false,
  canReadAll: false,
  canWriteOpportunity: false,
  canWriteQuote: false,
  canDeleteQuote: false,
  canApproveQuote: false,
  canWriteOrder: false,
  canCancelShippedOrder: false,
  canCloseOrder: false,
  canWriteContract: false,
  canReadReceivable: false,
  canWriteReceivable: false,
  canApproveOrderCredit: false,
  canWriteCustomerCredit: false,
  canApproveReceivableAdjustment: false,
  canWriteWarranty: false,
  canReadReport: false,
  canReadInternalDocument: false,
  canWriteDocument: false,
  canDeleteDocument: false,
  canViewQuoteCost: false,
  canReadApprovalFlow: false,
  canWriteApprovalFlow: false,
  canActivateApprovalFlow: false,
  canDeleteApprovalFlow: false,
  canManage: false,
};

/** `GET /api/crm/v1/status`: mức sẵn sàng của phân hệ và quyền của người gọi. */
export interface CrmStatus {
  readonly tenantId: string;
  /** Người dùng hiện tại, để giao diện ẩn nút tự duyệt (server vẫn chặn). */
  readonly userId: string;
  /** Đã có `crm_schema` trong DB của tenant. */
  readonly schemaExists: boolean;
  /** Migration nền (0001) đã chạy xong. */
  readonly tablesReady: boolean;
  readonly capabilities: CrmCapabilities;
  /** Tenant có module Kho đang hoạt động. Lỗi đọc từ Platform thì `false`. */
  readonly inventoryEntitled: boolean;
  /** Người dùng có quyền vào Kho (`inventory.read`). Chỉ để ẩn hiện nút; Kho vẫn tự kiểm quyền. */
  readonly canAccessInventory: boolean;
  /**
   * Người dùng xem được phiếu thu Tài chính lập từ CRM (`finance.read` hoặc `finance.receipt.approve`, quản trị tenant có
   * cả hai): chỉ để hiện nút "Xem phiếu thu" ở lần thu; Tài chính vẫn tự kiểm quyền khi đọc phiếu. Lỗi đọc thì `false`.
   */
  readonly canViewFinanceVouchers: boolean;
}
