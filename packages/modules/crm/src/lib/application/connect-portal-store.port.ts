import type { CrmPortalPhoneMatch } from '@enterprise-platform/contracts-integration';
import type { OrderNoticeRow } from './connect-portal.mapper.js';

/** Port riêng của phần ERP Connect (W4): thông báo cho khách về đơn (crm 0045), tra khách theo số điện thoại, khách của một nhóm. */
export const CRM_CONNECT_PORTAL_STORE = Symbol('CRM_CONNECT_PORTAL_STORE');

export interface ConnectPortalStore {
  /** Thông báo của các đơn; bảng chưa có (DB chưa chạy 0045) thì trả rỗng. */
  notices(tenantId: string, orderIds: readonly string[]): Promise<ReadonlyMap<string, OrderNoticeRow>>;
  /** Ghi/xoá thông báo của một đơn và `audit_log` trong cùng transaction. */
  saveNotice(tenantId: string, notice: OrderNoticeRow, actorId: string): Promise<void>;
  /** Khách hàng hoặc người liên hệ có số điện thoại trùng (so phần số, bỏ 0/84 đầu). Tối đa 10 dòng. */
  matchPhone(tenantId: string, phoneDigits: string): Promise<CrmPortalPhoneMatch[]>;
  /** Id khách hàng thuộc các nhóm khách hàng (tối đa `limit`). */
  groupCustomerIds(tenantId: string, groupIds: readonly string[], limit: number): Promise<string[]>;
  /** Mã khách hàng sở hữu một đối tượng gắn chứng từ (khách, hợp đồng, đơn, phiếu bảo hành); không có thì rỗng. */
  documentEntityCustomer(tenantId: string, entityType: string, entityId: string): Promise<string | null>;
}
