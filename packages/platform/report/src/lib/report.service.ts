import { randomUUID } from 'node:crypto';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import {
  REPORT_BLOCK_KIND_LABELS,
  REPORT_PERIOD_LABELS,
  REPORT_SOURCE_MODULES,
  REPORT_TEMPLATES,
  isReportCategory,
  reportTemplate,
  type ReportBlockKind,
  type ReportBody,
  type ReportCapabilities,
  type ReportDetail,
  type ReportShare,
  type ReportShareTarget,
  type ReportSummary,
  type SaveReportRequest,
} from '@enterprise-platform/contracts-report';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';

export interface ReportDb {
  query<R = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: R[]; rowCount?: number | null }>;
}

/** Nơi lấy kết nối DB core của tenant (TenantCoreAccess ở môi trường thật, pool giả ở test). */
export interface ReportDatabases {
  pool(tenantId: string): Promise<ReportDb>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bad = (message: string) => new BadRequestException({ code: 'REPORT_INVALID', message });
const forbidden = (message: string) => new ForbiddenException({ code: 'REPORT_FORBIDDEN', message });
const notFound = () => new NotFoundException({ code: 'REPORT_NOT_FOUND', message: 'Không tìm thấy báo cáo hoặc bạn không được xem.' });

function held(principal: Pick<TenantUserPrincipal, 'permissions' | 'roles'>, action: string): boolean {
  const permissions = principal.permissions ?? [];
  return permissions.includes('tenant.manage') || principal.roles?.includes('tenant-admin') || permissions.includes(action);
}

export function reportCapabilities(principal: Pick<TenantUserPrincipal, 'permissions' | 'roles'>): ReportCapabilities {
  const manage = held(principal, 'report.manage');
  return {
    canCreate: manage || held(principal, 'report.create'),
    canShare: manage || held(principal, 'report.share'),
    canExport: manage || held(principal, 'report.export'),
    canManage: manage,
    sourceModules: REPORT_SOURCE_MODULES.filter((m) => held(principal, m.permission)).map((m) => m.module),
  };
}

/** Kiểm và chuẩn hoá báo cáo gửi lên. Câu hỏi của từng khối được phân hệ nguồn kiểm khi chạy. */
export function normalizeReport(input: unknown): SaveReportRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('Dữ liệu báo cáo không hợp lệ.');
  const value = input as Record<string, unknown>;
  const name = typeof value.name === 'string' ? value.name.trim() : '';
  if (!name || name.length > 200) throw bad('Tên báo cáo bắt buộc, tối đa 200 ký tự.');
  const description = typeof value.description === 'string' ? value.description.trim() : '';
  if (description.length > 2000) throw bad('Mô tả tối đa 2.000 ký tự.');
  if (!isReportCategory(value.category)) throw bad('Chọn phân hệ của báo cáo.');
  const body = value.body as Partial<ReportBody> | undefined;
  if (!body || typeof body !== 'object' || !Array.isArray(body.blocks)) throw bad('Báo cáo chưa có khối nào.');
  if (!body.blocks.length) throw bad('Thêm ít nhất một khối (thẻ số, bảng hoặc biểu đồ).');
  if (body.blocks.length > 24) throw bad('Một báo cáo tối đa 24 khối.');
  if (!Object.prototype.hasOwnProperty.call(REPORT_PERIOD_LABELS, body.period ?? '')) throw bad('Kỳ mặc định không hợp lệ.');
  const ids = new Set<string>();
  for (const block of body.blocks) {
    if (!block || typeof block !== 'object') throw bad('Khối không hợp lệ.');
    if (typeof block.id !== 'string' || !block.id || block.id.length > 40 || ids.has(block.id)) throw bad('Mã khối không hợp lệ.');
    ids.add(block.id);
    if (typeof block.title !== 'string' || block.title.length > 120) throw bad('Tên khối tối đa 120 ký tự.');
    if (!Object.prototype.hasOwnProperty.call(REPORT_BLOCK_KIND_LABELS, block.kind)) throw bad('Kiểu hiển thị không hợp lệ.');
    if (typeof block.source !== 'string' || !block.source || block.source.length > 80) throw bad('Chọn nguồn dữ liệu cho mọi khối.');
    if (!block.query || typeof block.query !== 'object') throw bad('Khối thiếu cấu hình dữ liệu.');
  }
  if (JSON.stringify(body).length > 100_000) throw bad('Báo cáo quá lớn.');
  return {
    name,
    description,
    category: value.category,
    body: { blocks: body.blocks, period: body.period ?? 'none', ...(body.from ? { from: body.from } : {}), ...(body.to ? { to: body.to } : {}) },
  };
}

interface ReportRow {
  id: string;
  name: string;
  description: string;
  category: string;
  body: ReportBody;
  owner_id: string;
  owner_name: string | null;
  updated_at: Date | string;
  can_edit_share: boolean;
  shared: boolean;
  pinned: boolean;
}

/**
 * Báo cáo tuỳ biến: lưu, liệt kê theo phân hệ, chia sẻ, ghim. Không tính số liệu (việc của phân hệ nguồn).
 * Quyền: xem cần `report.access`; tạo, sửa, xoá báo cáo của mình cần `report.create`; chia sẻ cần `report.share`;
 * `report.manage` làm được mọi việc trên mọi báo cáo. Được chia sẻ quyền sửa thì sửa được (vẫn cần `report.create`).
 */
export class ReportService {
  constructor(private readonly databases: ReportDatabases) {}

  capabilities(principal: TenantUserPrincipal): ReportCapabilities {
    this.reader(principal);
    return reportCapabilities(principal);
  }

  private reader(principal: TenantUserPrincipal) {
    if (!held(principal, 'report.access')) throw forbidden('Bạn chưa được dùng ứng dụng Báo cáo.');
  }

  /** Điều kiện SQL "người này được xem báo cáo r" (ngoài chủ sở hữu và người quản lý). */
  private visibility(userParam: string) {
    return `EXISTS (
      SELECT 1 FROM core_schema.report_shares s
      WHERE s.report_id = r.id AND (
        (s.target_type = 'user' AND s.target_id = ${userParam}::uuid)
        OR (s.target_type = 'role' AND s.target_id IN (SELECT role_id FROM core_schema.user_roles WHERE user_id = ${userParam}::uuid))
        OR (s.target_type = 'unit' AND s.target_id IN (SELECT unit_id FROM my_units WHERE s.include_children OR depth = 0))
      ))`;
  }

  /** Đơn vị của người dùng (depth 0) và các đơn vị cha (depth > 0), theo chức danh đang giữ. */
  private myUnitsCte(userParam: string) {
    return `WITH RECURSIVE my_units AS (
      SELECT DISTINCT pos.parent_id AS unit_id, 0 AS depth
      FROM core_schema.organization_node_assignments a
      JOIN core_schema.organization_nodes pos ON pos.id = a.node_id AND pos.category = 'position' AND pos.deleted_at IS NULL
      WHERE a.deleted_at IS NULL AND a.status = 'active'
        AND (a.start_date IS NULL OR a.start_date <= CURRENT_DATE) AND (a.end_date IS NULL OR a.end_date >= CURRENT_DATE)
        AND (a.user_id = ${userParam}::uuid OR a.employee_id IN (SELECT id FROM core_schema.employees WHERE user_id = ${userParam}::uuid))
        AND pos.parent_id IS NOT NULL
      UNION
      SELECT n.parent_id, m.depth + 1 FROM my_units m JOIN core_schema.organization_nodes n ON n.id = m.unit_id
      WHERE n.parent_id IS NOT NULL AND m.depth < 30
    )`;
  }

  private async rows(principal: TenantUserPrincipal, id?: string): Promise<ReportRow[]> {
    const db = await this.databases.pool(principal.tenantId);
    const manage = held(principal, 'report.manage');
    const params: unknown[] = [principal.userId];
    const filters = ['r.deleted_at IS NULL'];
    if (id) {
      params.push(id);
      filters.push(`r.id = $2::uuid`);
    }
    const visible = manage ? 'TRUE' : `(r.owner_id = $1::uuid OR ${this.visibility('$1')})`;
    const { rows } = await db.query<ReportRow>(
      `${this.myUnitsCte('$1')}
       SELECT r.id::text, r.name, r.description, r.category, r.body, r.owner_id::text, r.updated_at,
              u.full_name AS owner_name,
              (r.owner_id <> $1::uuid AND ${this.visibility('$1')}) AS shared,
              EXISTS (SELECT 1 FROM core_schema.report_shares s WHERE s.report_id = r.id AND s.can_edit AND (
                (s.target_type = 'user' AND s.target_id = $1::uuid)
                OR (s.target_type = 'role' AND s.target_id IN (SELECT role_id FROM core_schema.user_roles WHERE user_id = $1::uuid))
                OR (s.target_type = 'unit' AND s.target_id IN (SELECT unit_id FROM my_units WHERE s.include_children OR depth = 0))
              )) AS can_edit_share,
              EXISTS (SELECT 1 FROM core_schema.report_pins p WHERE p.user_id = $1::uuid AND p.report_id = r.id::text) AS pinned
       FROM core_schema.reports r
       LEFT JOIN core_schema.users u ON u.id = r.owner_id
       WHERE ${filters.join(' AND ')} AND ${visible}
       ORDER BY r.updated_at DESC`,
      params,
    );
    return rows;
  }

  private summary(principal: TenantUserPrincipal, row: ReportRow): ReportSummary {
    const manage = held(principal, 'report.manage');
    const create = manage || held(principal, 'report.create');
    const mine = row.owner_id === principal.userId;
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      category: row.category as ReportSummary['category'],
      ownerId: row.owner_id,
      ownerName: row.owner_name ?? '(không rõ)',
      isTemplate: false,
      mine,
      canEdit: manage || (create && (mine || row.can_edit_share)),
      canShare: manage || (mine && held(principal, 'report.share')),
      canDelete: manage || (mine && create),
      pinned: row.pinned,
      blockKinds: [...new Set((row.body?.blocks ?? []).map((b) => b.kind as ReportBlockKind))],
      updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
    };
  }

  private async pins(principal: TenantUserPrincipal): Promise<Set<string>> {
    const db = await this.databases.pool(principal.tenantId);
    const { rows } = await db.query<{ report_id: string }>(`SELECT report_id FROM core_schema.report_pins WHERE user_id = $1::uuid`, [
      principal.userId,
    ]);
    return new Set(rows.map((r) => r.report_id));
  }

  private templateSummary(id: string, pinned: boolean): ReportSummary {
    const t = reportTemplate(id);
    if (!t) throw notFound();
    return {
      id: t.id,
      name: t.name,
      description: t.description,
      category: t.category,
      ownerId: null,
      ownerName: 'Mẫu hệ thống',
      isTemplate: true,
      mine: false,
      canEdit: false,
      canShare: false,
      canDelete: false,
      pinned,
      blockKinds: [...new Set(t.body.blocks.map((b) => b.kind))],
      updatedAt: '2026-12-14T00:00:00.000Z',
    };
  }

  async list(principal: TenantUserPrincipal): Promise<ReportSummary[]> {
    this.reader(principal);
    const [rows, pins] = await Promise.all([this.rows(principal), this.pins(principal)]);
    return [...REPORT_TEMPLATES.map((t) => this.templateSummary(t.id, pins.has(t.id))), ...rows.map((r) => this.summary(principal, r))];
  }

  async detail(principal: TenantUserPrincipal, id: string): Promise<ReportDetail> {
    this.reader(principal);
    const template = reportTemplate(id);
    if (template) {
      const pins = await this.pins(principal);
      return { ...this.templateSummary(id, pins.has(id)), body: template.body, shares: [] };
    }
    if (!UUID.test(id)) throw notFound();
    const [row] = await this.rows(principal, id);
    if (!row) throw notFound();
    const summary = this.summary(principal, row);
    return { ...summary, body: row.body, shares: summary.canShare || summary.mine ? await this.shares(principal, id) : [] };
  }

  async create(principal: TenantUserPrincipal, input: unknown): Promise<ReportDetail> {
    this.reader(principal);
    if (!reportCapabilities(principal).canCreate) throw forbidden('Bạn chưa được tạo báo cáo.');
    const report = normalizeReport(input);
    const id = randomUUID();
    const db = await this.databases.pool(principal.tenantId);
    await db.query(
      `INSERT INTO core_schema.reports (id, name, description, category, body, owner_id, updated_by)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $6)`,
      [id, report.name, report.description ?? '', report.category, JSON.stringify(report.body), principal.userId],
    );
    return this.detail(principal, id);
  }

  async update(principal: TenantUserPrincipal, id: string, input: unknown): Promise<ReportDetail> {
    const current = await this.detail(principal, id);
    if (!current.canEdit) throw forbidden(current.isTemplate ? 'Mẫu hệ thống không sửa được, hãy nhân bản để chỉnh.' : 'Bạn không được sửa báo cáo này.');
    const report = normalizeReport(input);
    const db = await this.databases.pool(principal.tenantId);
    await db.query(
      `UPDATE core_schema.reports SET name = $2, description = $3, category = $4, body = $5::jsonb, updated_by = $6, updated_at = now()
       WHERE id = $1::uuid AND deleted_at IS NULL`,
      [id, report.name, report.description ?? '', report.category, JSON.stringify(report.body), principal.userId],
    );
    return this.detail(principal, id);
  }

  async remove(principal: TenantUserPrincipal, id: string): Promise<{ id: string }> {
    const current = await this.detail(principal, id);
    if (!current.canDelete) throw forbidden('Bạn không được xoá báo cáo này.');
    const db = await this.databases.pool(principal.tenantId);
    await db.query(`UPDATE core_schema.reports SET deleted_at = now(), updated_by = $2 WHERE id = $1::uuid`, [id, principal.userId]);
    await db.query(`DELETE FROM core_schema.report_pins WHERE report_id = $1`, [id]);
    return { id };
  }

  async pin(principal: TenantUserPrincipal, id: string, pinned: boolean): Promise<{ pinned: boolean }> {
    await this.detail(principal, id);
    const db = await this.databases.pool(principal.tenantId);
    if (pinned)
      await db.query(`INSERT INTO core_schema.report_pins (user_id, report_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [principal.userId, id]);
    else await db.query(`DELETE FROM core_schema.report_pins WHERE user_id = $1 AND report_id = $2`, [principal.userId, id]);
    return { pinned };
  }

  private async shares(principal: TenantUserPrincipal, id: string): Promise<ReportShare[]> {
    const db = await this.databases.pool(principal.tenantId);
    const { rows } = await db.query<{
      target_type: ReportShareTarget;
      target_id: string;
      include_children: boolean;
      can_edit: boolean;
      target_name: string | null;
    }>(
      `SELECT s.target_type, s.target_id::text, s.include_children, s.can_edit,
              CASE s.target_type
                WHEN 'user' THEN (SELECT full_name FROM core_schema.users WHERE id = s.target_id)
                WHEN 'role' THEN (SELECT name FROM core_schema.roles WHERE id = s.target_id)
                ELSE (SELECT name FROM core_schema.organization_nodes WHERE id = s.target_id)
              END AS target_name
       FROM core_schema.report_shares s WHERE s.report_id = $1::uuid ORDER BY s.target_type, s.created_at`,
      [id],
    );
    return rows.map((r) => ({
      targetType: r.target_type,
      targetId: r.target_id,
      targetName: r.target_name ?? '(đã xoá)',
      includeChildren: r.include_children,
      canEdit: r.can_edit,
    }));
  }

  /** Thay toàn bộ danh sách chia sẻ. Chỉ chủ báo cáo có `report.share`, hoặc người có `report.manage`. */
  async setShares(principal: TenantUserPrincipal, id: string, input: unknown): Promise<ReportShare[]> {
    const current = await this.detail(principal, id);
    if (!current.canShare) throw forbidden('Bạn không được chia sẻ báo cáo này.');
    const list = (input as { shares?: unknown })?.shares;
    if (!Array.isArray(list) || list.length > 200) throw bad('Danh sách chia sẻ không hợp lệ.');
    const shares = list.map((raw) => {
      const s = raw as Record<string, unknown>;
      if (!['user', 'unit', 'role'].includes(String(s.targetType)) || typeof s.targetId !== 'string' || !UUID.test(s.targetId))
        throw bad('Người, đơn vị hoặc vai trò được chia sẻ không hợp lệ.');
      return {
        targetType: s.targetType as ReportShareTarget,
        targetId: s.targetId,
        includeChildren: s.includeChildren !== false,
        canEdit: s.canEdit === true,
      };
    });
    const db = await this.databases.pool(principal.tenantId);
    for (const share of shares) {
      const table = share.targetType === 'user' ? 'users' : share.targetType === 'role' ? 'roles' : 'organization_nodes';
      const extra = share.targetType === 'unit' ? ` AND category = 'unit' AND deleted_at IS NULL` : '';
      const { rows } = await db.query(`SELECT 1 FROM core_schema.${table} WHERE id = $1::uuid${extra}`, [share.targetId]);
      if (!rows.length) throw bad('Có người, đơn vị hoặc vai trò được chia sẻ không còn tồn tại.');
    }
    await db.query(`DELETE FROM core_schema.report_shares WHERE report_id = $1::uuid`, [id]);
    for (const share of shares)
      await db.query(
        `INSERT INTO core_schema.report_shares (report_id, target_type, target_id, include_children, can_edit, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
        [id, share.targetType, share.targetId, share.includeChildren, share.canEdit, principal.userId],
      );
    return this.shares(principal, id);
  }

  /** Danh mục cho bộ lọc trang và hộp chia sẻ: đơn vị (kèm đường dẫn), người, vai trò. */
  async options(principal: TenantUserPrincipal) {
    this.reader(principal);
    const db = await this.databases.pool(principal.tenantId);
    const [units, people, roles] = await Promise.all([
      db.query<{ id: string; name: string; parent_id: string | null }>(
        `SELECT id::text, name, parent_id::text FROM core_schema.organization_nodes
         WHERE category = 'unit' AND deleted_at IS NULL ORDER BY sort_order, name`,
      ),
      db.query<{ user_id: string; employee_id: string | null; name: string; unit_id: string | null }>(
        `SELECT u.id::text AS user_id, e.id::text AS employee_id, COALESCE(NULLIF(btrim(u.full_name), ''), u.email) AS name,
                (SELECT pos.parent_id::text FROM core_schema.organization_node_assignments a
                   JOIN core_schema.organization_nodes pos ON pos.id = a.node_id AND pos.category = 'position'
                  WHERE (a.user_id = u.id OR a.employee_id = e.id) AND a.deleted_at IS NULL AND a.status = 'active'
                  ORDER BY a.is_primary DESC LIMIT 1) AS unit_id
         FROM core_schema.users u
         LEFT JOIN core_schema.employees e ON e.user_id = u.id AND e.deleted_at IS NULL
         WHERE u.status = 'active' AND u.is_active = true AND (u.username IS NULL OR u.username NOT IN ('admin', 'superadmin'))
         ORDER BY u.full_name`,
      ),
      db.query<{ id: string; name: string }>(`SELECT id::text, name FROM core_schema.roles WHERE key <> 'tenant-admin' ORDER BY name`),
    ]);
    const byId = new Map(units.rows.map((u) => [u.id, u]));
    const path = (id: string) => {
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
      units: units.rows.map((u) => ({ id: u.id, name: u.name, parentId: u.parent_id, path: path(u.id) })),
      people: people.rows.map((p) => ({ userId: p.user_id, employeeId: p.employee_id, name: p.name, unitId: p.unit_id })),
      roles: roles.rows,
    };
  }
}
