import { CrmForbiddenError, CrmValidationError } from '../domain/crm.error.js';
import type { CrmActor } from './crm-actor.js';
import type { CrmDataScope } from './data-scope.js';

/**
 * Kiểm quyền theo thao tác ở tầng application. Guard chỉ bảo đảm `crm.read`;
 * cờ ở đây đã gồm quản trị tenant (guard tính sẵn).
 */

/** Ghi khách hàng, lead, cơ hội, hoạt động: `crm.opportunity.write`. */
export function requireSalesWriter(actor: CrmActor): void {
  if (!actor.canWriteOpportunity) {
    throw new CrmForbiddenError('Bạn không có quyền quản lý khách hàng, cơ hội.');
  }
}

/** Nhóm khách, cấu hình phân hệ: `crm.manage`. */
export function requireSalesManager(actor: CrmActor): void {
  if (!actor.canManage) {
    throw new CrmForbiddenError('Chỉ quản trị bán hàng mới được thay đổi cấu hình này.');
  }
}

/**
 * Sửa ngưỡng duyệt báo giá (hạn mức chiết khấu theo vai, biên tối thiểu, cách so lệch PAKD): ngưỡng là một phần của luồng
 * duyệt Báo giá nên người có quyền sửa Quy trình duyệt (`crm.approval_flow.write`) sửa được, người quản trị bán hàng
 * (`crm.manage`) vẫn sửa được như trước.
 */
export function requireThresholdEditor(actor: CrmActor): void {
  if (!actor.canManage && actor.canWriteApprovalFlow !== true) {
    throw new CrmForbiddenError('Bạn không có quyền sửa ngưỡng duyệt (cần quyền cấu hình Quy trình duyệt hoặc quản trị bán hàng).');
  }
}

/**
 * Người phụ trách mới phải nằm trong phạm vi của người giao: nhân viên chỉ giao
 * cho chính mình, trưởng nhóm giao cho mình hoặc cấp dưới. Giao ra ngoài phạm
 * vi thì chính người giao mất quyền thấy bản ghi, nên chặn.
 */
export function assertOwnerInScope(scope: CrmDataScope, ownerUserId: string): void {
  if (scope.kind === 'all') return;
  if (!scope.userIds.includes(ownerUserId)) {
    throw new CrmValidationError('OWNER_OUT_OF_SCOPE', 'Chỉ giao được cho bạn hoặc cấp dưới của bạn.');
  }
}

/**
 * Xem giá vốn, lợi nhuận, biên của báo giá, phương án kinh doanh, đơn bán và dự toán cơ hội (`crm.quote.cost.read`).
 * Có sẵn qua quyền bao hàm cho quản trị bán hàng (`crm.manage`) và người duyệt báo giá (`crm.quote.approve`, cần thấy biên để
 * duyệt); cờ của họ được liệt kê lại ở đây để actor dựng tay (test, tác vụ nền) cũng cho kết quả giống guard.
 * Người chỉ lập báo giá (`crm.quote.write`) KHÔNG có quyền này: họ lập, sửa, gửi duyệt, in bình thường nhưng giá vốn, biên bị ẩn.
 */
export function canViewQuoteCost(actor: CrmActor): boolean {
  return actor.canViewQuoteCost || actor.canApproveQuote || actor.canManage || actor.isTenantAdmin;
}
