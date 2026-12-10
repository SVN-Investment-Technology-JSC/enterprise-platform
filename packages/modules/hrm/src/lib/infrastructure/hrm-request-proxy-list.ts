import type { Queryable } from './hrm-approval-policy.js';
import { syncEmployeeProcedureResults } from './hrm-procedure-sync.js';
import type { ProxyKind } from './hrm-request-proxy.js';

/**
 * Danh sách "Đơn từ của tôi" của người làm hộ: các đơn MÌNH đã tạo hộ người khác (nghỉ phép, làm thêm giờ, công tác,
 * giải trình công). Đơn vẫn thuộc nhân viên được làm hộ (employee_id không đổi; luồng duyệt, quỹ phép, công áp cho họ);
 * đây chỉ là phần hiển thị lại cho người tạo. Chỉ trả đơn do chính người gọi tạo hộ (`submitted_by` = người gọi), không
 * mở thêm đơn nào khác của nhân viên được làm hộ; đơn mình tự tạo cho mình không lọt vào đây (đã có ở danh sách riêng).
 */
export const PROXY_LIST_TABLES: Readonly<Record<ProxyKind, string>> = {
  leave: 'leave_requests',
  ot: 'ot_requests',
  business_trip: 'business_trip_requests',
  correction: 'attendance_corrections',
  absence: 'absence_requests',
};

/** Tối đa số chủ đơn được đồng bộ kết quả quy trình mỗi lần tải danh sách. */
const SYNC_OWNER_LIMIT = 20;

/**
 * Điều kiện SQL cho bộ lọc "tôi tạo hộ". `alias` là tên bảng hoặc bí danh trong câu truy vấn của danh sách; `paramIndex`
 * là vị trí tham số `$n` dành cho id người dùng đang gọi (trả về ở `params`).
 */
export function proxyCreatedFilter(alias: string, paramIndex: number, actorUserId: string) {
  const p = `$${paramIndex}`;
  return {
    sql: `(${alias}.created_on_behalf = true AND ${alias}.submitted_by = ${p}::uuid
         AND NOT EXISTS (SELECT 1 FROM core_schema.employees me
                          WHERE me.tenant_id = ${alias}.tenant_id AND me.user_id = ${p}::uuid AND me.id = ${alias}.employee_id))`,
    params: [actorUserId] as unknown[],
  };
}

/**
 * Bộ lọc "tôi tạo hộ" cho một loại đơn, kèm đồng bộ kết quả quy trình của các chủ đơn (để trạng thái không cũ so với khi
 * chủ đơn tự mở danh sách). Chỉ đồng bộ cho đơn do chính người gọi tạo hộ.
 */
export async function proxyCreatedScope(
  db: Queryable,
  tenantId: string,
  actorUserId: string,
  table: string,
  alias: string,
  paramIndex: number,
) {
  const owners = await db.query(
    `SELECT DISTINCT t.employee_id FROM hrm_schema.${table} t
      WHERE t.tenant_id = $1 AND t.created_on_behalf = true AND t.submitted_by = $2::uuid
      LIMIT ${SYNC_OWNER_LIMIT}`,
    [tenantId, actorUserId],
  );
  for (const row of owners.rows as { employee_id: string }[])
    await syncEmployeeProcedureResults(db as never, tenantId, row.employee_id);
  return proxyCreatedFilter(alias, paramIndex, actorUserId);
}

/** Dấu hiển thị thêm cho đơn trong danh sách "tôi tạo hộ": đây là đơn của người khác do mình tạo, và tên chủ đơn. */
export interface ProxyListedView {
  readonly createdByMe: true;
  readonly onBehalfOfName: string | null;
}

/** Gắn tên người được làm hộ và dấu `createdByMe` vào các đơn của danh sách "tôi tạo hộ" (một truy vấn cho cả danh sách). */
export async function attachProxyOwners<T extends { employeeId: string }>(
  db: Queryable,
  tenantId: string,
  rows: readonly T[],
): Promise<Array<T & ProxyListedView>> {
  const ids = [...new Set(rows.map((row) => row.employeeId))];
  const names = new Map<string, string>();
  if (ids.length) {
    const found = await db.query(
      `SELECT id, full_name FROM core_schema.employees WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
      [tenantId, ids],
    );
    for (const row of found.rows as { id: string; full_name: string }[]) names.set(row.id, row.full_name);
  }
  return rows.map((row) => ({ ...row, createdByMe: true as const, onBehalfOfName: names.get(row.employeeId) ?? null }));
}

/** Đơn này do chính `actorUserId` tạo hộ? Cho người làm hộ xem tiến trình duyệt của đơn mình đã tạo (chỉ xem). */
export async function isCreatedOnBehalfBy(
  db: Queryable,
  tenantId: string,
  kind: string,
  requestId: string,
  actorUserId: string,
): Promise<boolean> {
  const table = (PROXY_LIST_TABLES as Record<string, string | undefined>)[kind];
  if (!table || !/^[0-9a-f-]{36}$/i.test(requestId)) return false;
  const found = await db.query(
    `SELECT 1 FROM hrm_schema.${table} WHERE tenant_id = $1 AND id = $2::uuid AND created_on_behalf = true AND submitted_by = $3::uuid LIMIT 1`,
    [tenantId, requestId, actorUserId],
  );
  return found.rows.length > 0;
}
