import { randomUUID } from 'node:crypto';
import type { createPostgresPool, PostgresClient } from '@enterprise-platform/adapter-database';
import type {
  DataScopeArea,
  DataScopeAreaGroup,
  DataScopeGrant,
  DataScopeGranteeType,
  DataScopeTargetType,
} from '@enterprise-platform/contracts-identity';
import {
  expandUnitIds,
  membersOfUnits,
  resolveDataScope,
} from '@enterprise-platform/platform-data-scope';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { dataScopeAreaGroups, isDataScopeArea, knownDataScopeAreas, withRequiredAreas } from './data-scope-registry.js';
import type { TenantAuthorizationService } from './tenant-authorization.js';

type Pool = ReturnType<typeof createPostgresPool>;
type Database = <T>(tenantId: string, operation: (pool: Pool) => Promise<T>) => Promise<T>;
type Queryable = Pick<PostgresClient, 'query'>;

/** Khoá quyền cấu hình phạm vi xem theo đơn vị. Quản trị tenant luôn có. */
export const DATA_SCOPE_MANAGE_ACTION = 'core.data_scope.manage';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface GrantRow {
  id: string;
  grantee_type: DataScopeGranteeType;
  grantee_id: string;
  grantee_name: string | null;
  target_type: DataScopeTargetType;
  unit_ids: string[];
  unit_names: (string | null)[];
  areas: string[];
  note: string | null;
  created_by: string | null;
  created_at: Date | string;
  updated_by: string | null;
  updated_at: Date | string;
}

export interface NormalizedDataScopeGrant {
  granteeType: DataScopeGranteeType;
  granteeId: string;
  targetType: DataScopeTargetType;
  unitIds: string[];
  areas: DataScopeArea[];
  note: string | null;
}

const bad = (message: string) => new BadRequestException({ code: 'DATA_SCOPE_INVALID', message });

/** Kiểm và chuẩn hoá dữ liệu gửi lên (không đụng DB). */
export function normalizeDataScopeGrant(input: unknown): NormalizedDataScopeGrant {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('Dữ liệu phạm vi không hợp lệ.');
  const value = input as Record<string, unknown>;
  const granteeType = value.granteeType;
  if (granteeType !== 'user' && granteeType !== 'role') throw bad('Chọn cấp cho người hay cho vai trò.');
  if (typeof value.granteeId !== 'string' || !UUID.test(value.granteeId))
    throw bad(granteeType === 'user' ? 'Chọn người được cấp.' : 'Chọn vai trò được cấp.');
  const targetType = value.targetType;
  if (targetType !== 'UNITS' && targetType !== 'OWN_UNIT') throw bad('Chọn nhánh được xem.');
  const rawUnits = value.unitIds ?? [];
  if (!Array.isArray(rawUnits) || rawUnits.length > 50 || rawUnits.some((u) => typeof u !== 'string' || !UUID.test(u)))
    throw bad('Danh sách đơn vị không hợp lệ.');
  const unitIds = targetType === 'UNITS' ? [...new Set(rawUnits as string[])] : [];
  if (targetType === 'UNITS' && !unitIds.length) throw bad('Chọn ít nhất một đơn vị.');
  const rawAreas = value.areas;
  if (!Array.isArray(rawAreas) || !rawAreas.length) throw bad('Chọn ít nhất một loại dữ liệu được xem.');
  if (rawAreas.length > 100 || rawAreas.some((a) => !isDataScopeArea(a))) throw bad('Có loại dữ liệu không hợp lệ.');
  // Theo danh mục của các phân hệ; khu vực bắt buộc đi kèm (vd Hợp đồng cần Hồ sơ cơ bản) được thêm tự động.
  const areas = withRequiredAreas(rawAreas as string[]);
  if (value.note !== undefined && value.note !== null && (typeof value.note !== 'string' || value.note.length > 500))
    throw bad('Ghi chú tối đa 500 ký tự.');
  const note = typeof value.note === 'string' && value.note.trim() ? value.note.trim() : null;
  return { granteeType, granteeId: value.granteeId, targetType, unitIds, areas, note };
}

function toGrant(row: GrantRow): DataScopeGrant {
  const iso = (v: Date | string) => (v instanceof Date ? v.toISOString() : v);
  return {
    id: row.id,
    granteeType: row.grantee_type,
    granteeId: row.grantee_id,
    granteeName: row.grantee_name ?? '(đã xoá)',
    targetType: row.target_type,
    unitIds: row.unit_ids ?? [],
    unitNames: (row.unit_names ?? []).filter((n): n is string => !!n),
    areas: knownDataScopeAreas(row.areas ?? []),
    note: row.note,
    createdBy: row.created_by,
    createdAt: iso(row.created_at),
    updatedBy: row.updated_by,
    updatedAt: iso(row.updated_at),
  };
}

const SELECT_GRANTS = `
  SELECT g.id::text, g.grantee_type, g.grantee_id::text, g.target_type, g.unit_ids::text[] AS unit_ids, g.areas, g.note,
         g.created_by::text, g.created_at, g.updated_by::text, g.updated_at,
         CASE g.grantee_type
           WHEN 'user' THEN (SELECT u.full_name FROM core_schema.users u WHERE u.id = g.grantee_id)
           ELSE (SELECT r.name FROM core_schema.roles r WHERE r.id = g.grantee_id)
         END AS grantee_name,
         ARRAY(SELECT n.name FROM unnest(g.unit_ids) WITH ORDINALITY AS x(id, ord)
               JOIN core_schema.organization_nodes n ON n.id = x.id AND n.deleted_at IS NULL ORDER BY x.ord) AS unit_names
  FROM core_schema.data_scope_grants g`;

/**
 * Cấu hình phạm vi xem theo nhánh. Mọi thao tác ghi đi qua `mutate` của phân quyền (khoá tuần tự trong tenant, kiểm người
 * làm có `core.data_scope.manage` hoặc là quản trị tenant) và ghi nhật ký kiểm toán `data_scope.save` / `data_scope.delete`.
 */
export class DataScopeGrantService {
  constructor(
    private readonly authorization: Pick<TenantAuthorizationService, 'mutate' | 'audit'>,
    private readonly database: Database,
  ) {}

  async list(tenantId: string, filter: { granteeType?: string; granteeId?: string } = {}): Promise<DataScopeGrant[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.granteeType === 'user' || filter.granteeType === 'role') {
      params.push(filter.granteeType);
      where.push(`g.grantee_type = $${params.length}`);
    }
    if (filter.granteeId) {
      if (!UUID.test(filter.granteeId)) throw bad('ID không hợp lệ.');
      params.push(filter.granteeId);
      where.push(`g.grantee_id = $${params.length}::uuid`);
    }
    return this.database(tenantId, async (pool) => {
      const { rows } = await pool.query<GrantRow>(
        `${SELECT_GRANTS} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY g.created_at, g.id`,
        params,
      );
      return rows.map(toGrant);
    });
  }

  async save(tenantId: string, actorId: string, input: unknown, id?: string): Promise<DataScopeGrant> {
    if (id !== undefined && !UUID.test(id)) throw bad('ID không hợp lệ.');
    const grant = normalizeDataScopeGrant(input);
    return this.authorization.mutate(
      tenantId,
      actorId,
      async (client) => {
        await this.assertTargetsExist(client, grant);
        const before = id ? await this.read(client, id) : null;
        if (id && !before) throw new NotFoundException({ code: 'DATA_SCOPE_NOT_FOUND', message: 'Không tìm thấy phạm vi.' });
        const grantId = id ?? randomUUID();
        if (id)
          await client.query(
            `UPDATE core_schema.data_scope_grants
             SET grantee_type=$2, grantee_id=$3, target_type=$4, unit_ids=$5::uuid[], areas=$6::text[], note=$7,
                 updated_by=$8, updated_at=now()
             WHERE id=$1`,
            [grantId, grant.granteeType, grant.granteeId, grant.targetType, grant.unitIds, grant.areas, grant.note, actorId],
          );
        else
          await client.query(
            `INSERT INTO core_schema.data_scope_grants
               (id, grantee_type, grantee_id, target_type, unit_ids, areas, note, created_by, updated_by)
             VALUES ($1,$2,$3,$4,$5::uuid[],$6::text[],$7,$8,$8)`,
            [grantId, grant.granteeType, grant.granteeId, grant.targetType, grant.unitIds, grant.areas, grant.note, actorId],
          );
        const after = await this.read(client, grantId);
        await this.authorization.audit(client, actorId, 'data_scope.save', grant.granteeId, before, after);
        return after as DataScopeGrant;
      },
      DATA_SCOPE_MANAGE_ACTION,
    );
  }

  async remove(tenantId: string, actorId: string, id: string): Promise<{ id: string }> {
    if (!UUID.test(id)) throw bad('ID không hợp lệ.');
    return this.authorization.mutate(
      tenantId,
      actorId,
      async (client) => {
        const before = await this.read(client, id);
        if (!before) throw new NotFoundException({ code: 'DATA_SCOPE_NOT_FOUND', message: 'Không tìm thấy phạm vi.' });
        await client.query('DELETE FROM core_schema.data_scope_grants WHERE id=$1', [id]);
        await this.authorization.audit(client, actorId, 'data_scope.delete', before.granteeId, before, null);
        return { id };
      },
      DATA_SCOPE_MANAGE_ACTION,
    );
  }

  /** Xem trước nhánh: số đơn vị (đã gồm đơn vị con) và số nhân sự đang thuộc nhánh. */
  async preview(tenantId: string, unitIds: readonly string[]): Promise<{ unitCount: number; memberCount: number }> {
    if (unitIds.length > 50 || unitIds.some((u) => !UUID.test(u))) throw bad('Danh sách đơn vị không hợp lệ.');
    return this.database(tenantId, async (pool) => {
      const units = await expandUnitIds(pool, unitIds);
      const members = await membersOfUnits(pool, units);
      return { unitCount: units.length, memberCount: Math.max(members.employeeIds.length, members.userIds.length) };
    });
  }

  /**
   * Danh mục cho ô chọn của màn cấu hình: đơn vị (nhãn là đường dẫn từ gốc để phân biệt đơn vị trùng tên), người dùng đang
   * hoạt động, vai trò, và các khu vực dữ liệu theo phân hệ (`areaGroups`, đánh dấu phân hệ tenant đang bật theo
   * `enabledModules`; vắng = không lọc).
   */
  async options(
    tenantId: string,
    enabledModules?: readonly string[],
  ): Promise<{
    units: { id: string; name: string; path: string }[];
    users: { id: string; name: string; email: string }[];
    roles: { id: string; name: string }[];
    areaGroups: DataScopeAreaGroup[];
  }> {
    return this.database(tenantId, async (pool) => {
      const [units, users, roles] = await Promise.all([
        pool.query<{ id: string; name: string; parent_id: string | null }>(
          `SELECT id::text, name, parent_id::text FROM core_schema.organization_nodes
           WHERE category = 'unit' AND deleted_at IS NULL ORDER BY sort_order, name`,
        ),
        pool.query<{ id: string; name: string; email: string }>(
          `SELECT id::text, COALESCE(NULLIF(btrim(full_name), ''), email) AS name, email FROM core_schema.users
           WHERE status = 'active' AND is_active = true
             AND (username IS NULL OR username NOT IN ('admin', 'superadmin'))
           ORDER BY full_name, id`,
        ),
        pool.query<{ id: string; name: string }>(
          `SELECT id::text, name FROM core_schema.roles WHERE key <> 'tenant-admin' ORDER BY name`,
        ),
      ]);
      const byId = new Map(units.rows.map((u) => [u.id, u]));
      const pathOf = (id: string) => {
        const names: string[] = [];
        const seen = new Set<string>();
        let node = byId.get(id);
        while (node && !seen.has(node.id)) {
          seen.add(node.id);
          names.unshift(node.name);
          node = node.parent_id ? byId.get(node.parent_id) : undefined;
        }
        return names.join(' › ');
      };
      return {
        units: units.rows.map((u) => ({ id: u.id, name: u.name, path: pathOf(u.id) })),
        users: users.rows,
        roles: roles.rows,
        areaGroups: dataScopeAreaGroups(enabledModules),
      };
    });
  }

  /** Phạm vi đã trải (đơn vị gồm đơn vị con, nhân sự) của một người cho một loại dữ liệu; `null` khi không có. */
  async resolveFor(tenantId: string, userId: string, area: string) {
    if (!UUID.test(userId)) throw bad('ID không hợp lệ.');
    if (!isDataScopeArea(area)) throw bad('Loại dữ liệu không hợp lệ.');
    return this.database(tenantId, (pool) => resolveDataScope(pool, userId, area));
  }

  /** Phạm vi hiệu lực của chính người gọi, theo từng loại dữ liệu (chỉ loại có phạm vi), kèm tên đơn vị để lọc. */
  async mine(
    tenantId: string,
    userId: string,
  ): Promise<{ areas: { area: DataScopeArea; units: { id: string; name: string; parentId: string | null }[] }[] }> {
    return this.database(tenantId, async (pool) => {
      const areas: { area: DataScopeArea; units: { id: string; name: string; parentId: string | null }[] }[] = [];
      // Chỉ trải những khu vực có phạm vi áp dụng cho người này (cấp đích danh hoặc qua vai trò), theo thứ tự danh mục.
      const granted = await pool.query<{ area: string }>(
        `SELECT DISTINCT unnest(areas) AS area FROM core_schema.data_scope_grants
         WHERE (grantee_type = 'user' AND grantee_id = $1::uuid)
            OR (grantee_type = 'role' AND grantee_id IN (SELECT role_id FROM core_schema.user_roles WHERE user_id = $1::uuid))`,
        [userId],
      );
      for (const key of knownDataScopeAreas(granted.rows.map((r) => r.area))) {
        const scope = await resolveDataScope(pool, userId, key);
        if (!scope) continue;
        const { rows } = scope.unitIds.length
          ? await pool.query<{ id: string; name: string; parent_id: string | null }>(
              `SELECT id::text, name, parent_id::text FROM core_schema.organization_nodes
               WHERE id = ANY($1::uuid[]) ORDER BY sort_order, name`,
              [scope.unitIds],
            )
          : { rows: [] };
        areas.push({ area: key, units: rows.map((r) => ({ id: r.id, name: r.name, parentId: r.parent_id })) });
      }
      return { areas };
    });
  }

  private async read(client: Queryable, id: string): Promise<DataScopeGrant | null> {
    const { rows } = await client.query<GrantRow>(`${SELECT_GRANTS} WHERE g.id = $1`, [id]);
    return rows[0] ? toGrant(rows[0]) : null;
  }

  private async assertTargetsExist(client: Queryable, grant: NormalizedDataScopeGrant): Promise<void> {
    const grantee = await client.query(
      grant.granteeType === 'user'
        ? `SELECT 1 FROM core_schema.users WHERE id=$1`
        : `SELECT 1 FROM core_schema.roles WHERE id=$1`,
      [grant.granteeId],
    );
    if (!grantee.rowCount)
      throw bad(grant.granteeType === 'user' ? 'Không tìm thấy người được cấp.' : 'Không tìm thấy vai trò được cấp.');
    if (grant.unitIds.length) {
      const { rows } = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM core_schema.organization_nodes
         WHERE id = ANY($1::uuid[]) AND category = 'unit' AND deleted_at IS NULL`,
        [grant.unitIds],
      );
      if (rows[0]?.n !== grant.unitIds.length) throw bad('Có đơn vị không tồn tại hoặc đã xoá.');
    }
  }
}
