import { HRM_DATA_SCOPE, type HrmDataScopeArea } from '@enterprise-platform/contracts-hrm';
import type { DataScopeArea } from '@enterprise-platform/contracts-identity';
import { DataScopeResolver, type DataScopeQueryable } from '@enterprise-platform/platform-data-scope';

/** Bộ tính phạm vi xem theo nhánh dùng chung trong HRM (giữ ngắn hạn theo tenant, người, loại dữ liệu). */
const resolver = new DataScopeResolver();

/**
 * Nhân sự `userId` được XEM theo phạm vi nhánh sơ đồ tổ chức (cấp ở màn Phân quyền) cho loại dữ liệu `area`, gồm cả
 * chính người đó. `null` khi người đó không có phạm vi nhánh nào cho loại dữ liệu này. Phạm vi chỉ mở quyền đọc.
 */
export async function branchEmployeeIds(
  db: DataScopeQueryable,
  tenantId: string,
  userId: string,
  area: DataScopeArea,
): Promise<string[] | null> {
  const scope = await resolver.resolve(tenantId, db, userId, area);
  if (!scope) return null;
  const visible = new Set(scope.employeeIds);
  const own = await db.query<{ id: string }>(
    `SELECT id::text FROM core_schema.employees WHERE tenant_id = $1 AND user_id = $2 AND deleted_at IS NULL`,
    [tenantId, userId],
  );
  for (const row of own.rows) visible.add(row.id);
  return [...visible];
}

/** Các loại dữ liệu HRM mà `userId` có phạm vi nhánh (để giao diện mở danh sách tương ứng). */
export async function branchAreas(
  db: DataScopeQueryable,
  tenantId: string,
  userId: string,
): Promise<HrmDataScopeArea[]> {
  // Mọi khu vực HRM khai báo trong `HRM_DATA_SCOPE` (thêm khu vực mới thì tự có ở đây).
  const areas: HrmDataScopeArea[] = HRM_DATA_SCOPE.areas.map((area) => area.key);
  const found = await Promise.all(areas.map((area) => resolver.resolve(tenantId, db, userId, area)));
  return areas.filter((_, i) => found[i] !== null);
}
