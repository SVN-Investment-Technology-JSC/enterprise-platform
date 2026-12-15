import type { CrmCapabilities } from '@enterprise-platform/contracts-crm';

/**
 * Danh tính người gọi, do `CrmAccessGuard` gắn vào request sau khi
 * access-decision của Platform trả về. Tầng application không tự đọc JWT.
 *
 * Các cờ quyền tính bằng `tenantActionHeld` (đã gồm quyền bao hàm, ví dụ
 * `crm.manage` kéo theo `crm.read.all`) và đều bật khi là quản trị tenant.
 * Thao tác cụ thể cần cờ nào kiểm ở service của thao tác đó.
 */
export interface CrmActor extends CrmCapabilities {
  readonly tenantId: string;
  readonly userId: string;
  readonly displayName: string;
  /** Phiên đăng nhập (chỉ có với người dùng thật), để hỏi Platform quyền vào Kho. */
  readonly sessionId?: string;
}

/** Cờ quyền để trả cho giao diện (`GET /v1/status`), bỏ phần danh tính. */
export function crmCapabilities(actor: CrmActor): CrmCapabilities {
  return {
    isTenantAdmin: actor.isTenantAdmin,
    canReadAll: actor.canReadAll,
    canWriteOpportunity: actor.canWriteOpportunity,
    canWriteQuote: actor.canWriteQuote,
    canDeleteQuote: actor.canDeleteQuote === true,
    canApproveQuote: actor.canApproveQuote,
    canWriteOrder: actor.canWriteOrder,
    canCancelShippedOrder: actor.canCancelShippedOrder === true,
    canCloseOrder: actor.canCloseOrder === true,
    canWriteContract: actor.canWriteContract,
    canReadReceivable: actor.canReadReceivable === true,
    canWriteReceivable: actor.canWriteReceivable,
    canApproveOrderCredit: actor.canApproveOrderCredit === true,
    canWriteCustomerCredit: actor.canWriteCustomerCredit === true,
    canApproveReceivableAdjustment: actor.canApproveReceivableAdjustment === true,
    canWriteWarranty: actor.canWriteWarranty,
    canReadReport: actor.canReadReport,
    canReadInternalDocument: actor.canReadInternalDocument === true,
    canWriteDocument: actor.canWriteDocument,
    canDeleteDocument: actor.canDeleteDocument,
    // Cùng luật với `canViewQuoteCost()` ở crm-access: quản trị bán hàng và người duyệt báo giá có sẵn, người chỉ lập báo giá thì không.
    canViewQuoteCost: actor.canViewQuoteCost || actor.canApproveQuote || actor.canManage || actor.isTenantAdmin,
    canManage: actor.canManage,
    canReadApprovalFlow: actor.canReadApprovalFlow === true,
    canWriteApprovalFlow: actor.canWriteApprovalFlow === true,
    canActivateApprovalFlow: actor.canActivateApprovalFlow === true,
    canDeleteApprovalFlow: actor.canDeleteApprovalFlow === true,
  };
}

/** Thấy toàn bộ dữ liệu Bán hàng, không lọc theo người phụ trách. */
export function crmSeesEverything(actor: CrmActor): boolean {
  return actor.isTenantAdmin || actor.canManage || actor.canReadAll;
}
