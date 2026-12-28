import type { CrmPortalPhoneMatch } from '@enterprise-platform/contracts-integration';
import type { ConnectPortalStore } from '../application/connect-portal-store.port.js';
import type { OrderNoticeRow } from '../application/connect-portal.mapper.js';
import { writeAuditLog } from './audit-log.js';
import type { CrmDatabase } from './crm.database.js';
import { toDateOnly } from './sql-helpers.js';

/** Khoá thực thể `audit_log` của thông báo cho khách (KHÔNG dùng `sales_order` để không lẫn vào nhật ký trạng thái đơn). */
export const ORDER_CUSTOMER_NOTICE_AUDIT_ENTITY = 'order_customer_notice';

const isMissingRelation = (error: unknown): boolean => (error as { code?: string } | null)?.code === '42P01';

/** Bảng gắn chứng từ → cột khách hàng của bảng đó. */
const ENTITY_TABLES: Readonly<Record<string, string>> = {
  contract: 'crm_schema.contracts',
  sales_order: 'crm_schema.sales_orders',
  warranty_case: 'crm_schema.warranty_cases',
};

export class PostgresConnectPortalStore implements ConnectPortalStore {
  constructor(private readonly database: CrmDatabase) {}

  async notices(tenantId: string, orderIds: readonly string[]): Promise<ReadonlyMap<string, OrderNoticeRow>> {
    const map = new Map<string, OrderNoticeRow>();
    if (orderIds.length === 0) return map;
    const pool = await this.database.pool(tenantId);
    try {
      const result = await pool.query<{ order_id: string; reason: string | null; revised_date: Date | string | null; project_id: string | null }>(
        `SELECT order_id, reason, revised_date, project_id FROM crm_schema.order_customer_notices WHERE order_id = ANY($1::uuid[])`,
        [orderIds],
      );
      for (const row of result.rows) map.set(row.order_id, { orderId: row.order_id, reason: row.reason, revisedDate: toDateOnly(row.revised_date), projectId: row.project_id });
    } catch (error) {
      if (!isMissingRelation(error)) throw error;
    }
    return map;
  }

  async saveNotice(tenantId: string, notice: OrderNoticeRow, actorId: string): Promise<void> {
    await this.database.transaction(tenantId, async (client) => {
      if (!notice.reason && !notice.revisedDate && !notice.projectId) {
        await client.query(`DELETE FROM crm_schema.order_customer_notices WHERE order_id = $1`, [notice.orderId]);
      } else {
        await client.query(
          `INSERT INTO crm_schema.order_customer_notices (order_id, reason, revised_date, project_id, updated_by, updated_at)
           VALUES ($1, $2, $3::date, $4, $5, now())
           ON CONFLICT (order_id) DO UPDATE SET reason = EXCLUDED.reason, revised_date = EXCLUDED.revised_date, project_id = EXCLUDED.project_id,
             updated_by = EXCLUDED.updated_by, updated_at = now()`,
          [notice.orderId, notice.reason, notice.revisedDate, notice.projectId, actorId],
        );
      }
      await writeAuditLog(client, {
        entityType: ORDER_CUSTOMER_NOTICE_AUDIT_ENTITY,
        entityId: notice.orderId,
        action: 'save',
        actorId,
        reason: notice.reason,
        metadata: { revisedDate: notice.revisedDate, projectId: notice.projectId },
      });
    });
  }

  async matchPhone(tenantId: string, phoneDigits: string): Promise<CrmPortalPhoneMatch[]> {
    if (phoneDigits.length < 8) return [];
    const pool = await this.database.pool(tenantId);
    // So 9 số cuối (bỏ 0 / 84 / +84 đầu): "0903 123 456", "+84903123456", "84-903-123-456" là cùng một số.
    const tail = phoneDigits.slice(-9);
    const result = await pool.query<{ customer_id: string; code: string; name: string; contact_id: string | null; contact_name: string | null; matched_by: 'customer_phone' | 'contact_phone' }>(
      `SELECT * FROM (
         SELECT c.id AS customer_id, c.code, c.name, NULL::uuid AS contact_id, NULL::text AS contact_name, 'customer_phone' AS matched_by
           FROM crm_schema.customers c
          WHERE right(regexp_replace(coalesce(c.phone, ''), '\\D', '', 'g'), 9) = $1
         UNION ALL
         SELECT c.id, c.code, c.name, ct.id, ct.full_name, 'contact_phone'
           FROM crm_schema.customer_contacts ct JOIN crm_schema.customers c ON c.id = ct.customer_id
          WHERE right(regexp_replace(coalesce(ct.phone, ''), '\\D', '', 'g'), 9) = $1
       ) m ORDER BY matched_by DESC, code LIMIT 10`,
      [tail],
    );
    return result.rows.map((row) => ({ customerId: row.customer_id, customerCode: row.code, customerName: row.name, contactId: row.contact_id, contactName: row.contact_name, matchedBy: row.matched_by }));
  }

  async groupCustomerIds(tenantId: string, groupIds: readonly string[], limit: number): Promise<string[]> {
    if (groupIds.length === 0) return [];
    const pool = await this.database.pool(tenantId);
    const result = await pool.query<{ id: string }>(`SELECT id FROM crm_schema.customers WHERE group_id = ANY($1::uuid[]) ORDER BY code LIMIT $2`, [groupIds, limit]);
    return result.rows.map((row) => row.id);
  }

  async documentEntityCustomer(tenantId: string, entityType: string, entityId: string): Promise<string | null> {
    if (entityType === 'customer') return entityId;
    const table = ENTITY_TABLES[entityType];
    if (!table) return null;
    const pool = await this.database.pool(tenantId);
    const result = await pool.query<{ customer_id: string }>(`SELECT customer_id FROM ${table} WHERE id = $1::uuid`, [entityId]);
    return result.rows[0]?.customer_id ?? null;
  }
}
