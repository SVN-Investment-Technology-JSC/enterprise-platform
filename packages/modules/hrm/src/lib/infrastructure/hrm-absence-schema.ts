import type { PoolClient } from 'pg';

const ready = new Set<string>();

/**
 * Tenant đã chạy migration 0106 (bảng `absence_requests`) chưa. Các truy vấn dùng chung của bảng công, kiểm tra trùng đơn và
 * chốt công chỉ ghép dữ liệu vắng mặt khi bảng đã có, để vẫn chạy trên tenant chưa cập nhật (và trên các bộ kiểm thử chỉ nạp
 * một phần migration). Chỉ nhớ kết quả "đã có" (bảng không biến mất), nên sau lần đầu không tốn thêm truy vấn.
 */
export async function absenceTableReady(db: Pick<PoolClient, 'query'>, tenantId: string): Promise<boolean> {
  if (ready.has(tenantId)) return true;
  const res = await db.query(`SELECT to_regclass('hrm_schema.absence_requests') IS NOT NULL AS ok`);
  const ok = res.rows[0]?.ok === true;
  if (ok) ready.add(tenantId);
  return ok;
}
