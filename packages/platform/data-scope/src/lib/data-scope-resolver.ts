import type { DataScopeArea, ResolvedDataScope } from '@enterprise-platform/contracts-identity';

/** Tối thiểu của `pg.Pool`/`pg.PoolClient` mà bộ tính phạm vi cần (để test dùng được bản giả). */
export interface DataScopeQueryable {
  query<R = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: R[] }>;
}

/** Điều kiện "phân công đang hiệu lực hôm nay" dùng chung (cùng luật với view `hrm_schema.employee_directory`). */
const ACTIVE_ASSIGNMENT = `a.deleted_at IS NULL AND a.status = 'active'
  AND (a.start_date IS NULL OR a.start_date <= CURRENT_DATE)
  AND (a.end_date IS NULL OR a.end_date >= CURRENT_DATE)`;

/**
 * Các đơn vị (đã gồm mọi đơn vị con) mà `userId` được xem cho loại dữ liệu `area`, gom từ phạm vi cấp đích danh cho
 * người đó và cấp cho vai trò người đó đang giữ. `null` khi không có phạm vi nào áp dụng (khác với "có phạm vi nhưng
 * nhánh rỗng", trả mảng rỗng). Đơn vị đã xoá mềm bị bỏ, kể cả nhánh con của nó.
 */
export async function resolveScopeUnitIds(
  db: DataScopeQueryable,
  userId: string,
  area: DataScopeArea,
): Promise<string[] | null> {
  const { rows } = await db.query<{ grants: number; unit_ids: string[] }>(
    `WITH RECURSIVE g AS (
       SELECT target_type, unit_ids FROM core_schema.data_scope_grants
       WHERE $2 = ANY(areas) AND (
         (grantee_type = 'user' AND grantee_id = $1::uuid)
         OR (grantee_type = 'role' AND grantee_id IN (SELECT role_id FROM core_schema.user_roles WHERE user_id = $1::uuid))
       )
     ), own AS (
       SELECT DISTINCT pos.parent_id AS unit_id
       FROM core_schema.organization_node_assignments a
       JOIN core_schema.organization_nodes pos ON pos.id = a.node_id AND pos.category = 'position' AND pos.deleted_at IS NULL
       WHERE EXISTS (SELECT 1 FROM g WHERE g.target_type = 'OWN_UNIT')
         AND (a.user_id = $1::uuid OR a.employee_id IN (
           SELECT id FROM core_schema.employees WHERE user_id = $1::uuid AND deleted_at IS NULL))
         AND ${ACTIVE_ASSIGNMENT}
     ), roots AS (
       SELECT unnest(unit_ids) AS unit_id FROM g WHERE target_type = 'UNITS'
       UNION
       SELECT unit_id FROM own WHERE unit_id IS NOT NULL
     ), tree AS (
       SELECT n.id FROM core_schema.organization_nodes n JOIN roots r ON r.unit_id = n.id
       WHERE n.category = 'unit' AND n.deleted_at IS NULL
       UNION
       SELECT c.id FROM core_schema.organization_nodes c JOIN tree t ON c.parent_id = t.id
       WHERE c.category = 'unit' AND c.deleted_at IS NULL
     )
     SELECT (SELECT count(*) FROM g)::int AS grants,
            COALESCE((SELECT array_agg(id::text ORDER BY id) FROM tree), '{}') AS unit_ids`,
    [userId, area],
  );
  const row = rows[0];
  if (!row || !row.grants) return null;
  return row.unit_ids ?? [];
}

/** Các đơn vị cho trước cùng mọi đơn vị con còn hoạt động (bỏ đơn vị đã xoá mềm và nhánh dưới nó). */
export async function expandUnitIds(db: DataScopeQueryable, unitIds: readonly string[]): Promise<string[]> {
  if (!unitIds.length) return [];
  const { rows } = await db.query<{ id: string }>(
    `WITH RECURSIVE tree AS (
       SELECT n.id FROM core_schema.organization_nodes n
       WHERE n.id = ANY($1::uuid[]) AND n.category = 'unit' AND n.deleted_at IS NULL
       UNION
       SELECT c.id FROM core_schema.organization_nodes c JOIN tree t ON c.parent_id = t.id
       WHERE c.category = 'unit' AND c.deleted_at IS NULL
     )
     SELECT id::text FROM tree ORDER BY id`,
    [unitIds],
  );
  return rows.map((r) => r.id);
}

/**
 * Nhân sự thuộc các đơn vị cho trước: mọi người đang giữ một chức danh (phân công còn hiệu lực) nằm trực tiếp dưới một
 * trong các đơn vị đó. Tính cả nhân sự chưa có tài khoản (phân công gắn `employee_id`) và tài khoản chưa có dòng nhân sự
 * (phân công gắn `user_id`).
 */
export async function membersOfUnits(
  db: DataScopeQueryable,
  unitIds: readonly string[],
): Promise<{ employeeIds: string[]; userIds: string[] }> {
  if (!unitIds.length) return { employeeIds: [], userIds: [] };
  // Tách điều kiện "khớp theo employee_id HOẶC theo user_id" thành các nhánh UNION: một phép JOIN có OR buộc Postgres
  // quét lồng bảng nhân sự cho từng phân công (số phép so sánh = phân công × nhân sự). Kết quả giống hệt bản cũ
  // (cặp nhân sự–tài khoản đã khử trùng; phân công không khớp nhân sự nào vẫn cho tài khoản của nó).
  const { rows } = await db.query<{ employee_id: string | null; user_id: string | null }>(
    `WITH a AS (
       SELECT a.employee_id, a.user_id
       FROM core_schema.organization_node_assignments a
       JOIN core_schema.organization_nodes pos ON pos.id = a.node_id AND pos.category = 'position' AND pos.deleted_at IS NULL
       WHERE pos.parent_id = ANY($1::uuid[]) AND ${ACTIVE_ASSIGNMENT}
     )
     SELECT e.id::text AS employee_id, COALESCE(e.user_id, a.user_id)::text AS user_id
       FROM a JOIN core_schema.employees e ON e.deleted_at IS NULL AND e.id = a.employee_id
     UNION
     SELECT e.id::text, COALESCE(e.user_id, a.user_id)::text
       FROM a JOIN core_schema.employees e ON e.deleted_at IS NULL AND a.user_id IS NOT NULL AND e.user_id = a.user_id
     UNION
     SELECT NULL, a.user_id::text
       FROM a
      WHERE NOT EXISTS (SELECT 1 FROM core_schema.employees e WHERE e.deleted_at IS NULL AND e.id = a.employee_id)
        AND NOT EXISTS (SELECT 1 FROM core_schema.employees e WHERE e.deleted_at IS NULL AND a.user_id IS NOT NULL AND e.user_id = a.user_id)`,
    [unitIds],
  );
  const employeeIds = new Set<string>();
  const userIds = new Set<string>();
  for (const row of rows) {
    if (row.employee_id) employeeIds.add(row.employee_id);
    if (row.user_id) userIds.add(row.user_id);
  }
  return { employeeIds: [...employeeIds].sort(), userIds: [...userIds].sort() };
}

/** Trải đủ phạm vi: đơn vị và nhân sự. `null` khi người này không có phạm vi nào cho loại dữ liệu đó. */
export async function resolveDataScope(
  db: DataScopeQueryable,
  userId: string,
  area: DataScopeArea,
): Promise<ResolvedDataScope | null> {
  const unitIds = await resolveScopeUnitIds(db, userId, area);
  if (unitIds === null) return null;
  return { unitIds, ...(await membersOfUnits(db, unitIds)) };
}

/**
 * Bộ nhớ đệm ngắn cho `resolveDataScope` theo (tenant, người, loại dữ liệu). Màn danh sách gọi nhiều API cùng lúc nên
 * dùng chung một lần tính (cả khi đang chạy).
 *
 * - Truyền `revision` (số hiệu quyền `authorization_state.revision` của lượt kiểm quyền vừa xong, có sẵn trên principal là
 *   `authorizationRevision`): đổi phạm vi cấp, vai trò hay người dùng làm revision đổi nên kết quả cũ bị bỏ NGAY.
 * - Sơ đồ tổ chức (đơn vị, chức danh, phân công, liên kết nhân sự) không làm tăng revision: thay đổi ở đó có hiệu lực sau tối
 *   đa `ttlMs` (mặc định 15 giây).
 */
export class DataScopeResolver {
  private readonly cache = new Map<
    string,
    { at: number; revision: string | undefined; value: Promise<ResolvedDataScope | null> }
  >();

  constructor(
    private readonly ttlMs = 15_000,
    private readonly now: () => number = Date.now,
    private readonly maxEntries = 2000,
  ) {}

  resolve(
    tenantId: string,
    db: DataScopeQueryable,
    userId: string,
    area: DataScopeArea,
    revision?: string,
  ): Promise<ResolvedDataScope | null> {
    const key = `${tenantId}:${userId}:${area}`;
    const cached = this.cache.get(key);
    if (cached && this.now() - cached.at < this.ttlMs && (revision === undefined || cached.revision === revision))
      return cached.value;
    const value = resolveDataScope(db, userId, area);
    if (this.cache.size >= this.maxEntries && !this.cache.has(key)) this.cache.delete(this.cache.keys().next().value as string);
    const entry = { at: this.now(), revision, value };
    this.cache.set(key, entry);
    // Lỗi không được giữ lại: lần sau tính lại (chỉ xoá đúng bản ghi này, không xoá bản mới hơn).
    value.catch(() => {
      if (this.cache.get(key) === entry) this.cache.delete(key);
    });
    return value;
  }

  clear(): void {
    this.cache.clear();
  }
}
