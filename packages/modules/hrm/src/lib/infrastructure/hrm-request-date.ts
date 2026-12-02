import type { HrmRequestKind } from '@enterprise-platform/contracts-hrm';
import type { PoolClient } from 'pg';
import { HRM_REQUEST_DATE_SQL, vietnamToday } from './hrm-chief-fallback.js';
import { HRM_REQUEST_TABLES } from './hrm-procedure-links.js';

type Queryable = Pick<PoolClient, 'query'>;

/**
 * Ngày dùng để chọn quản lý trực tiếp cho một đơn (lệnh điều động có hiệu lực THEO NGÀY CỦA ĐƠN): ngày bắt đầu đơn, không có
 * thì ngày tạo đơn (giờ VN). Không đọc được thì hôm nay — không bao giờ làm hỏng luồng duyệt.
 */
export async function requestOnDate(
  db: Queryable,
  tenantId: string,
  kind: HrmRequestKind,
  requestId: string,
): Promise<string> {
  const table = HRM_REQUEST_TABLES[kind];
  if (!table) return vietnamToday();
  try {
    const row = (
      await db.query(
        `SELECT ${HRM_REQUEST_DATE_SQL} AS on_date FROM hrm_schema.${table} r WHERE r.tenant_id = $1 AND r.id = $2`,
        [tenantId, requestId],
      )
    ).rows[0] as { on_date?: string | null } | undefined;
    return typeof row?.on_date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(row.on_date) ? row.on_date.slice(0, 10) : vietnamToday();
  } catch {
    return vietnamToday();
  }
}
