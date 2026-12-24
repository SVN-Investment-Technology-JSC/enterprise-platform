import type { CrmDatabase } from './crm.database.js';

/**
 * Cuộc gọi / cuộc họp với khách qua ERP Connect → hoạt động trên DÒNG THỜI GIAN khách hàng CRM (mẫu màn 13: "Lịch sử gọi được lưu vào hồ sơ khách hàng ERP").
 * platform-connect (worker) ghi outbox `connect.crm.activity_requested` khi cuộc gọi kết thúc / phiên họp đóng, cho khách hàng CRM gắn với tài khoản khách
 * (`connect_schema.customer_accounts.crm_customer_id`); CRM ghi một hoạt động ĐÃ XONG ("Gọi điện" hoặc "Gặp mặt") giao cho nhân viên đã gọi/đã nghe/tổ chức họp.
 * Hằng số phải trùng `CONNECT_CRM_ACTIVITY_EVENT` ở `packages/platform/connect/src/lib/connect-call-log.ts` (CRM không phụ thuộc gói Connect).
 * Chống trùng: inbox theo id sự kiện (`IdempotentInbox` của worker) + dấu `[ERP Connect: <mã nguồn>]` trong mô tả.
 */
export const CONNECT_CRM_ACTIVITY_EVENT = 'connect.crm.activity_requested';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ConnectActivityRequest {
  readonly kind: 'call' | 'meeting';
  readonly sourceId: string;
  readonly crmCustomerIds: readonly string[];
  readonly assigneeUserId: string;
  readonly subject: string;
  readonly description: string;
  readonly occurredAt: string;
}

/** Đọc yêu cầu (sai dạng → null, bỏ qua). */
export function parseConnectActivityRequest(raw: unknown): ConnectActivityRequest | null {
  const p = (typeof raw === 'object' && raw !== null ? raw : null) as Record<string, unknown> | null;
  if (!p) return null;
  const kind = p['kind'] === 'meeting' ? 'meeting' : p['kind'] === 'call' ? 'call' : null;
  const sourceId = typeof p['sourceId'] === 'string' && /^[0-9a-f:-]{36,80}$/i.test(p['sourceId']) ? p['sourceId'] : null;
  const assignee = typeof p['assigneeUserId'] === 'string' && UUID.test(p['assigneeUserId']) ? p['assigneeUserId'].toLowerCase() : null;
  const occurredAt = typeof p['occurredAt'] === 'string' && Number.isFinite(Date.parse(p['occurredAt'])) ? new Date(p['occurredAt']).toISOString() : null;
  const customers = (Array.isArray(p['crmCustomerIds']) ? p['crmCustomerIds'] : []).filter((id): id is string => typeof id === 'string' && UUID.test(id)).map((id) => id.toLowerCase());
  const subject = typeof p['subject'] === 'string' ? p['subject'].trim().slice(0, 300) : '';
  if (!kind || !sourceId || !assignee || !occurredAt || customers.length === 0 || !subject) return null;
  return {
    kind,
    sourceId,
    crmCustomerIds: [...new Set(customers)].slice(0, 20),
    assigneeUserId: assignee,
    subject,
    description: typeof p['description'] === 'string' ? p['description'].slice(0, 3800) : '',
    occurredAt,
  };
}

/** Ghi hoạt động ĐÃ XONG cho từng khách hàng CRM còn tồn tại; đã có hoạt động cùng nguồn thì bỏ qua. Trả số hoạt động vừa ghi. */
export async function applyConnectActivity(database: CrmDatabase, tenantId: string, payload: unknown): Promise<number> {
  const request = parseConnectActivityRequest(payload);
  if (!request) return 0;
  const marker = `[ERP Connect: ${request.sourceId}]`;
  const description = `${request.description}\n${marker}`.trim().slice(0, 4000);
  return database.transaction(tenantId, async (client) => {
    const result = await client.query(
      `INSERT INTO crm_schema.activities (type, subject, description, customer_id, assignee_user_id, status, completed_at, completed_by, created_at, created_by, updated_at, updated_by)
       SELECT $1, $2, $3, c.id, $4, 'DONE', $5::timestamptz, $4, $5::timestamptz, $4, now(), $4
         FROM crm_schema.customers c
        WHERE c.id = ANY($6::uuid[])
          AND NOT EXISTS (SELECT 1 FROM crm_schema.activities a WHERE a.customer_id = c.id AND a.description LIKE '%' || $7 || '%')`,
      [request.kind === 'meeting' ? 'MEETING' : 'CALL', request.subject, description, request.assigneeUserId, request.occurredAt, request.crmCustomerIds, marker],
    );
    return result.rowCount ?? 0;
  });
}
