import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type {
  HrmSecondmentHistoryAction,
  HrmSecondmentHistoryEntry,
  HrmSecondmentOrder,
  HrmSecondmentProject,
  HrmSecondmentSettings,
  HrmSecondmentStatus,
} from '@enterprise-platform/contracts-hrm';
import { HRM_SECONDMENT_STATUS_LABELS } from '@enterprise-platform/contracts-hrm';
import { createIntegrationEvent } from '@enterprise-platform/contracts-integration';
import type { Pool, PoolClient } from 'pg';
import {
  assertCanCancel,
  assertCanChangeDates,
  assertDateRange,
  BLOCKING_STATUSES,
  displayStatusOf,
  endEarlyDate,
  isUuid,
  isValidDate,
  parseProjects,
  parseSecondmentInput,
  sameProjects,
  SecondmentRuleError,
  statusFromProcedure,
} from '../domain/secondment.js';
import { HRM_REQUEST_DATE_SQL, loadOrgFacts, managerUserIdsOf, vietnamToday } from './hrm-chief-fallback.js';
import {
  cancelProcedureInstanceForService,
  fetchProcedureStatuses,
  refreshInitiatorManagersForService,
  startProcedureInstanceForService,
} from './hrm-procedure-api.js';
import { HRM_REQUEST_TABLES } from './hrm-procedure-links.js';
import { hrmTransaction } from './hrm-transaction.js';

type Queryable = Pick<PoolClient, 'query'>;

export const SECONDMENT_SOURCE_TYPE = 'hrm_secondment';

export interface SecondmentActor {
  readonly userId: string;
  readonly name: string;
}

/** Ghi quản lý trực tiếp tạm thời sang Core (`POST .../acting-managers`); Core là nơi duy nhất ghi bảng đó. */
export interface HrmActingManagerPort {
  apply(
    tenantId: string,
    command: {
      sourceType: string;
      sourceId: string;
      userId: string;
      managerUserId: string;
      fromDate: string;
      toDate: string;
      status: 'active' | 'cancelled';
      note?: string | null;
      actorUserId?: string | null;
    },
  ): Promise<void>;
}

/** Mở / huỷ / đối soát hồ sơ Quy trình; tách để test không gọi mạng. */
export interface SecondmentProcedurePort {
  start(tenantId: string, body: Record<string, unknown>): Promise<{ id: string; code: string }>;
  cancel(tenantId: string, instanceId: string, input: { reason: string; actorUserId?: string; actorName?: string }): Promise<void>;
  statuses(tenantId: string, instanceIds: readonly string[]): Promise<{ instanceId: string; status: string }[]>;
  /** Giao lại bước "quản lý trực tiếp" đang chờ của hồ sơ do người này khởi tạo (quản lý của họ vừa đổi). */
  refreshManagers?(tenantId: string, userId: string): Promise<string[]>;
}

export interface SecondmentDeps {
  readonly core: HrmActingManagerPort;
  readonly procedure: SecondmentProcedurePort;
  readonly today?: () => string;
}

export class HttpHrmActingManagerPort implements HrmActingManagerPort {
  constructor(
    private readonly baseUrl: string = process.env['TENANT_CORE_ORGANIZATION_CONTEXT_URL'] ??
      'http://localhost:3333/api/platform/internal/v1/organization-contexts',
  ) {}

  async apply(tenantId: string, command: Parameters<HrmActingManagerPort['apply']>[1]): Promise<void> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/${encodeURIComponent(tenantId)}/acting-managers`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-service-token': process.env['INTERNAL_SERVICE_TOKEN'] ?? '' },
        body: JSON.stringify(command),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new Error('Không kết nối được Core để cập nhật quản lý tạm thời. Bấm "Đồng bộ" để thử lại.');
    }
    if (!response.ok) {
      let message = `Core từ chối cập nhật quản lý tạm thời (HTTP ${response.status}).`;
      try {
        const body = (await response.json()) as { message?: string | string[] };
        const text = Array.isArray(body.message) ? body.message.join('; ') : body.message;
        if (text) message = text;
      } catch {
        // giữ thông điệp mặc định
      }
      throw new Error(message);
    }
  }
}

export const httpSecondmentProcedurePort: SecondmentProcedurePort = {
  start: startProcedureInstanceForService,
  cancel: cancelProcedureInstanceForService,
  statuses: async (tenantId, ids) =>
    (await fetchProcedureStatuses(tenantId, ids)).map((entry) => ({ instanceId: entry.instanceId, status: entry.status })),
  refreshManagers: refreshInitiatorManagersForService,
};

let defaultDeps: SecondmentDeps | undefined;
export function defaultSecondmentDeps(): SecondmentDeps {
  defaultDeps ??= { core: new HttpHrmActingManagerPort(), procedure: httpSecondmentProcedurePort };
  return defaultDeps;
}

/** Đổi lỗi quy tắc thuần sang HTTP. */
function rule<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error instanceof SecondmentRuleError)
      throw error.kind === 'conflict' ? new ConflictException(error.message) : new BadRequestException(error.message);
    throw error;
  }
}

export async function secondmentSchemaReady(db: Queryable): Promise<boolean> {
  const result = await db.query(`SELECT to_regclass('hrm_schema.secondment_orders') IS NOT NULL AS ready`);
  return result.rows[0]?.ready === true;
}

let projectsColumnSeen = false;

/**
 * Bảng đã có cột `projects` (migration HRM 0096) chưa. Chưa có thì đọc/ghi lùi về `project_id` / `project_label` (một dự án,
 * dự án đầu), đổi danh sách dự án báo 503 tiếng Việt. Đã thấy một lần thì không hỏi lại (cột không biến mất).
 */
export async function secondmentProjectsReady(db: Queryable): Promise<boolean> {
  if (projectsColumnSeen) return true;
  const result = await db.query(
    `SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'hrm_schema' AND table_name = 'secondment_orders' AND column_name = 'projects'`,
  );
  projectsColumnSeen = (result.rowCount ?? 0) > 0;
  return projectsColumnSeen;
}

/** Chỉ dùng trong test: quên kết quả đã nhớ của `secondmentProjectsReady`. */
export function resetSecondmentProjectsProbe(): void {
  projectsColumnSeen = false;
}

async function requireSchema(db: Queryable): Promise<void> {
  if (!(await secondmentSchemaReady(db)))
    throw new ServiceUnavailableException({
      code: 'HRM_SECONDMENT_NOT_READY',
      message: 'Hệ thống chưa cập nhật dữ liệu cho lệnh điều động (thiếu migration HRM 0095). Liên hệ quản trị.',
    });
}

// ------------------------------------------------------------------ Đọc

interface OrderRow {
  id: string;
  code: string;
  employee_id: string;
  employee_user_id: string;
  employee_name: string | null;
  employee_code: string | null;
  destination: string;
  project_id: string | null;
  project_label: string | null;
  /** `to_jsonb(o)->'projects'`: null khi chưa có cột (migration 0096). */
  projects_json: unknown;
  from_date: string;
  to_date: string;
  acting_manager_user_id: string;
  acting_manager_name: string | null;
  reason: string | null;
  status: HrmSecondmentStatus;
  definition_id: string | null;
  procedure_instance_id: string | null;
  procedure_instance_code: string | null;
  procedure_error: string | null;
  core_synced_at: Date | string | null;
  core_sync_error: string | null;
  cancel_reason: string | null;
  created_by: string;
  created_by_name: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

const iso = (value: Date | string | null): string | undefined =>
  value === null ? undefined : value instanceof Date ? value.toISOString() : String(value);

const SELECT_ORDER = `SELECT o.id, o.code, o.employee_id, o.employee_user_id, e.full_name AS employee_name,
                             ep.employee_code, o.destination, o.project_id, o.project_label,
                             to_jsonb(o) -> 'projects' AS projects_json,
                             to_char(o.from_date, 'YYYY-MM-DD') AS from_date, to_char(o.to_date, 'YYYY-MM-DD') AS to_date,
                             o.acting_manager_user_id, m.full_name AS acting_manager_name, o.reason, o.status,
                             o.definition_id, o.procedure_instance_id, o.procedure_instance_code, o.procedure_error,
                             o.core_synced_at, o.core_sync_error, o.cancel_reason, o.created_by, o.created_by_name,
                             o.created_at, o.updated_at
                        FROM hrm_schema.secondment_orders o
                        LEFT JOIN core_schema.employees e ON e.tenant_id = o.tenant_id AND e.id = o.employee_id
                        LEFT JOIN hrm_schema.employee_profiles ep
                               ON ep.tenant_id = o.tenant_id AND ep.employee_id = o.employee_id AND ep.deleted_at IS NULL
                        LEFT JOIN core_schema.users m ON m.id = o.acting_manager_user_id`;

/** Dự án liên quan của một dòng: cột `projects` nếu có dữ liệu, không thì cặp cũ project_id / project_label. */
function projectsOfRow(row: Pick<OrderRow, 'project_id' | 'project_label' | 'projects_json'>): HrmSecondmentProject[] {
  if (Array.isArray(row.projects_json)) {
    const parsed = (row.projects_json as unknown[]).flatMap((entry): HrmSecondmentProject[] => {
      const record = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
      return typeof record['id'] === 'string'
        ? [{ id: record['id'], label: typeof record['label'] === 'string' ? record['label'] : '' }]
        : [];
    });
    if (parsed.length > 0) return parsed;
  }
  return row.project_id ? [{ id: row.project_id, label: row.project_label ?? '' }] : [];
}

function mapOrder(row: OrderRow, today: string, history?: HrmSecondmentHistoryEntry[]): HrmSecondmentOrder {
  const projects = projectsOfRow(row);
  return {
    id: row.id,
    code: row.code,
    employeeId: row.employee_id,
    employeeUserId: row.employee_user_id,
    employeeName: row.employee_name ?? undefined,
    employeeCode: row.employee_code ?? undefined,
    destination: row.destination,
    projectId: projects[0]?.id,
    projectLabel: projects[0]?.label || undefined,
    projects,
    fromDate: row.from_date,
    toDate: row.to_date,
    actingManagerUserId: row.acting_manager_user_id,
    actingManagerName: row.acting_manager_name ?? undefined,
    reason: row.reason ?? undefined,
    status: row.status,
    displayStatus: displayStatusOf(row.status, row.to_date, today),
    definitionId: row.definition_id ?? undefined,
    procedureInstanceId: row.procedure_instance_id ?? undefined,
    procedureInstanceCode: row.procedure_instance_code ?? undefined,
    procedureError: row.procedure_error ?? undefined,
    coreSyncError: row.core_sync_error ?? undefined,
    coreSyncedAt: iso(row.core_synced_at),
    cancelReason: row.cancel_reason ?? undefined,
    createdBy: row.created_by,
    createdByName: row.created_by_name ?? undefined,
    createdAt: iso(row.created_at) as string,
    updatedAt: iso(row.updated_at) as string,
    ...(history ? { history } : {}),
  };
}

async function findOrder(db: Queryable, tenantId: string, id: string, lock = false): Promise<OrderRow> {
  if (!isUuid(id)) throw new NotFoundException('Không tìm thấy lệnh điều động.');
  const result = await db.query(`${SELECT_ORDER} WHERE o.tenant_id = $1 AND o.id = $2${lock ? ' FOR UPDATE OF o' : ''}`, [
    tenantId,
    id,
  ]);
  const row = result.rows[0] as OrderRow | undefined;
  if (!row) throw new NotFoundException('Không tìm thấy lệnh điều động.');
  return row;
}

async function loadHistory(db: Queryable, tenantId: string, orderId: string): Promise<HrmSecondmentHistoryEntry[]> {
  const result = await db.query(
    `SELECT id, action, to_char(old_from, 'YYYY-MM-DD') AS old_from, to_char(old_to, 'YYYY-MM-DD') AS old_to,
            to_char(new_from, 'YYYY-MM-DD') AS new_from, to_char(new_to, 'YYYY-MM-DD') AS new_to,
            note, actor_id, actor_name, created_at
       FROM hrm_schema.secondment_order_history WHERE tenant_id = $1 AND order_id = $2 ORDER BY created_at, id`,
    [tenantId, orderId],
  );
  return (result.rows as Record<string, unknown>[]).map((row) => ({
    id: String(row['id']),
    action: row['action'] as HrmSecondmentHistoryAction,
    oldFromDate: (row['old_from'] as string | null) ?? undefined,
    oldToDate: (row['old_to'] as string | null) ?? undefined,
    newFromDate: (row['new_from'] as string | null) ?? undefined,
    newToDate: (row['new_to'] as string | null) ?? undefined,
    note: (row['note'] as string | null) ?? undefined,
    actorId: (row['actor_id'] as string | null) ?? undefined,
    actorName: (row['actor_name'] as string | null) ?? undefined,
    createdAt: iso(row['created_at'] as Date | string) as string,
  }));
}

async function addHistory(
  db: Queryable,
  tenantId: string,
  orderId: string,
  action: HrmSecondmentHistoryAction,
  actor: SecondmentActor | null,
  extra: { oldFrom?: string; oldTo?: string; newFrom?: string; newTo?: string; note?: string | null } = {},
): Promise<void> {
  await db.query(
    `INSERT INTO hrm_schema.secondment_order_history
       (tenant_id, order_id, action, old_from, old_to, new_from, new_to, note, actor_id, actor_name)
     VALUES ($1, $2, $3, $4::date, $5::date, $6::date, $7::date, $8, $9, $10)`,
    [
      tenantId,
      orderId,
      action,
      extra.oldFrom ?? null,
      extra.oldTo ?? null,
      extra.newFrom ?? null,
      extra.newTo ?? null,
      extra.note ?? null,
      actor?.userId ?? null,
      actor?.name ?? null,
    ],
  );
}

export interface SecondmentListFilter {
  readonly status?: string;
  readonly employeeId?: string;
  readonly q?: string;
}

/** Danh sách lệnh (tối đa 500, mới nhất trước); lệnh chờ duyệt được đối soát với Quy trình trước khi trả. */
export async function listSecondments(
  pool: Pool,
  tenantId: string,
  filter: SecondmentListFilter,
  deps: SecondmentDeps,
): Promise<HrmSecondmentOrder[]> {
  await requireSchema(pool);
  await reconcileWithProcedure(pool, tenantId, deps).catch(() => undefined);
  const today = deps.today?.() ?? vietnamToday();
  const conditions = ['o.tenant_id = $1'];
  const values: unknown[] = [tenantId];
  if (filter.employeeId && isUuid(filter.employeeId)) {
    values.push(filter.employeeId);
    conditions.push(`o.employee_id = $${values.length}`);
  }
  if (filter.status === 'EXPIRED') {
    values.push(today);
    conditions.push(`o.status = 'EFFECTIVE' AND o.to_date < $${values.length}::date`);
  } else if (filter.status === 'EFFECTIVE') {
    values.push(today);
    conditions.push(`o.status = 'EFFECTIVE' AND o.to_date >= $${values.length}::date`);
  } else if (filter.status && ['DRAFT', 'PENDING', 'REJECTED', 'CANCELLED'].includes(filter.status)) {
    values.push(filter.status);
    conditions.push(`o.status = $${values.length}`);
  }
  if (filter.q?.trim()) {
    values.push(`%${filter.q.trim().toLowerCase()}%`);
    conditions.push(
      `(lower(o.code) LIKE $${values.length} OR lower(coalesce(e.full_name, '')) LIKE $${values.length}
        OR lower(o.destination) LIKE $${values.length} OR lower(coalesce(o.project_label, '')) LIKE $${values.length}
        OR lower(coalesce(to_jsonb(o) ->> 'projects', '')) LIKE $${values.length}
        OR lower(coalesce(m.full_name, '')) LIKE $${values.length})`,
    );
  }
  const result = await pool.query(`${SELECT_ORDER} WHERE ${conditions.join(' AND ')} ORDER BY o.created_at DESC LIMIT 500`, values);
  return (result.rows as OrderRow[]).map((row) => mapOrder(row, today));
}

export async function getSecondment(pool: Pool, tenantId: string, id: string, deps: SecondmentDeps): Promise<HrmSecondmentOrder> {
  await requireSchema(pool);
  await reconcileWithProcedure(pool, tenantId, deps, id).catch(() => undefined);
  const row = await findOrder(pool, tenantId, id);
  return mapOrder(row, deps.today?.() ?? vietnamToday(), await loadHistory(pool, tenantId, id));
}

// ------------------------------------------------------------------ Cài đặt

export async function getSecondmentSettings(db: Queryable, tenantId: string): Promise<HrmSecondmentSettings> {
  if (!(await secondmentSchemaReady(db))) return { definitionIds: [] };
  const row = (
    await db.query(
      `SELECT definition_ids::text[] AS ids, default_definition_id::text AS def FROM hrm_schema.secondment_settings WHERE tenant_id = $1`,
      [tenantId],
    )
  ).rows[0] as { ids: string[] | null; def: string | null } | undefined;
  return { definitionIds: row?.ids ?? [], ...(row?.def ? { defaultDefinitionId: row.def } : {}) };
}

export async function saveSecondmentSettings(
  pool: Pool,
  tenantId: string,
  actorUserId: string,
  input: { definitionIds?: unknown; defaultDefinitionId?: unknown },
  publishedIds: readonly string[],
): Promise<HrmSecondmentSettings> {
  await requireSchema(pool);
  const ids = Array.isArray(input.definitionIds) ? [...new Set(input.definitionIds.filter(isUuid))] : [];
  const unknown = ids.filter((id) => !publishedIds.includes(id));
  if (unknown.length) throw new BadRequestException('Chỉ chọn được quy trình đã công bố.');
  const def = isUuid(input.defaultDefinitionId) ? input.defaultDefinitionId : null;
  if (def && !ids.includes(def)) throw new BadRequestException('Quy trình mặc định phải nằm trong danh sách được chọn.');
  await pool.query(
    `INSERT INTO hrm_schema.secondment_settings (tenant_id, definition_ids, default_definition_id, updated_by, updated_at)
     VALUES ($1, $2::uuid[], $3, $4, now())
     ON CONFLICT (tenant_id) DO UPDATE SET definition_ids = EXCLUDED.definition_ids,
       default_definition_id = EXCLUDED.default_definition_id, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [tenantId, ids, def, actorUserId],
  );
  return getSecondmentSettings(pool, tenantId);
}

// ------------------------------------------------------------------ Tạo, gửi duyệt

async function assertNoOverlap(
  db: Queryable,
  tenantId: string,
  employeeId: string,
  range: { fromDate: string; toDate: string },
  exceptId?: string,
): Promise<void> {
  const result = await db.query(
    `SELECT code FROM hrm_schema.secondment_orders
      WHERE tenant_id = $1 AND employee_id = $2 AND status = ANY($3::text[])
        AND from_date <= $5::date AND to_date >= $4::date ${exceptId ? 'AND id <> $6' : ''}
      LIMIT 1`,
    exceptId
      ? [tenantId, employeeId, BLOCKING_STATUSES, range.fromDate, range.toDate, exceptId]
      : [tenantId, employeeId, BLOCKING_STATUSES, range.fromDate, range.toDate],
  );
  const hit = result.rows[0] as { code: string } | undefined;
  if (hit)
    throw new ConflictException(
      `Nhân viên đã có lệnh điều động ${hit.code} (chờ duyệt hoặc có hiệu lực) chồng ngày. Sửa ngày hoặc huỷ lệnh đó trước.`,
    );
}

async function nextCode(db: Queryable, tenantId: string, year: string): Promise<string> {
  const result = await db.query(
    `SELECT COUNT(*)::int AS n FROM hrm_schema.secondment_orders WHERE tenant_id = $1 AND code LIKE $2`,
    [tenantId, `DD-${year}-%`],
  );
  const n = Number((result.rows[0] as { n: number }).n) + 1;
  return `DD-${year}-${String(n).padStart(4, '0')}`;
}

/** Lập lệnh điều động (nháp), rồi gửi duyệt nếu `submit` khác false. */
export async function createSecondment(
  pool: Pool,
  tenantId: string,
  actor: SecondmentActor,
  body: Record<string, unknown> | null | undefined,
  deps: SecondmentDeps,
  allowedDefinitionIds: () => Promise<readonly string[]>,
): Promise<HrmSecondmentOrder> {
  await requireSchema(pool);
  const input = rule(() => parseSecondmentInput(body));
  const id = randomUUID();
  await hrmTransaction(pool, async (db) => {
    const employee = (
      await db.query(
        `SELECT e.id, e.user_id, ep.employment_status
           FROM core_schema.employees e
           LEFT JOIN hrm_schema.employee_profiles ep ON ep.tenant_id = e.tenant_id AND ep.employee_id = e.id AND ep.deleted_at IS NULL
          WHERE e.tenant_id = $1 AND e.id = $2 AND e.deleted_at IS NULL`,
        [tenantId, input.employeeId],
      )
    ).rows[0] as { id: string; user_id: string | null; employment_status: string | null } | undefined;
    if (!employee) throw new BadRequestException('Không tìm thấy nhân viên.');
    if (!employee.user_id) throw new BadRequestException('Nhân viên chưa có tài khoản đăng nhập nên chưa điều động được.');
    if (['RESIGNED', 'TERMINATED'].includes(employee.employment_status ?? ''))
      throw new BadRequestException('Nhân viên đã nghỉ việc.');
    if (employee.user_id === input.actingManagerUserId)
      throw new BadRequestException('Quản lý trực tiếp tạm thời không thể là chính nhân viên.');
    const manager = (
      await db.query(`SELECT id FROM core_schema.users WHERE id = $1 AND status = 'active' AND is_active = true`, [
        input.actingManagerUserId,
      ])
    ).rows[0];
    if (!manager) throw new BadRequestException('Quản lý trực tiếp tạm thời phải là tài khoản đang hoạt động.');
    await assertNoOverlap(db, tenantId, input.employeeId, input);
    // Khoá theo tenant để hai người lập cùng lúc không trùng mã.
    await db.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`hrm-secondment-code:${tenantId}`]);
    const code = await nextCode(db, tenantId, input.fromDate.slice(0, 4));
    // Chưa có cột `projects` (migration 0096): chỉ lưu dự án đầu ở cột cũ, lệnh vẫn lập được.
    const withProjects = await secondmentProjectsReady(db);
    await db.query(
      `INSERT INTO hrm_schema.secondment_orders
         (id, tenant_id, code, employee_id, employee_user_id, destination, project_id, project_label, from_date, to_date,
          acting_manager_user_id, reason, status, definition_id, created_by, created_by_name${withProjects ? ', projects' : ''})
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::date, $10::date, $11, $12, 'DRAFT', $13, $14, $15${withProjects ? ', $16::jsonb' : ''})`,
      [
        id,
        tenantId,
        code,
        input.employeeId,
        employee.user_id,
        input.destination,
        input.projectId,
        input.projectLabel,
        input.fromDate,
        input.toDate,
        input.actingManagerUserId,
        input.reason,
        input.definitionId,
        actor.userId,
        actor.name,
        ...(withProjects ? [JSON.stringify(input.projects)] : []),
      ],
    );
    await addHistory(db, tenantId, id, 'CREATED', actor, { newFrom: input.fromDate, newTo: input.toDate });
  });
  if (input.submit) return submitSecondment(pool, tenantId, actor, id, { definitionId: input.definitionId }, deps, allowedDefinitionIds);
  return getSecondment(pool, tenantId, id, deps);
}

/**
 * Gửi duyệt: mở hồ sơ Quy trình THAY nhân viên được điều động (người khởi tạo = nhân viên; HCNS là người tạo thay; bước vai
 * S hoàn thành ngay). Lỗi mở hồ sơ được lưu vào lệnh để HCNS thấy và gửi lại.
 */
export async function submitSecondment(
  pool: Pool,
  tenantId: string,
  actor: SecondmentActor,
  id: string,
  input: { definitionId?: string | null },
  deps: SecondmentDeps,
  allowedDefinitionIds: () => Promise<readonly string[]>,
): Promise<HrmSecondmentOrder> {
  await requireSchema(pool);
  const order = await findOrder(pool, tenantId, id);
  if (order.status !== 'DRAFT') throw new ConflictException('Lệnh đã được gửi duyệt.');
  const settings = await getSecondmentSettings(pool, tenantId);
  const definitionId = (isUuid(input.definitionId) ? input.definitionId : null) ?? order.definition_id ?? settings.defaultDefinitionId ?? null;
  if (!definitionId) throw new BadRequestException('Chọn quy trình duyệt cho lệnh điều động (hoặc đặt quy trình mặc định trong cài đặt).');
  const allowed = await allowedDefinitionIds();
  if (!allowed.includes(definitionId)) throw new BadRequestException('Quy trình đã chọn không được phép dùng cho lệnh điều động.');
  await hrmTransaction(pool, async (db) => {
    await assertNoOverlap(db, tenantId, order.employee_id, { fromDate: order.from_date, toDate: order.to_date }, id);
  });
  let instance: { id: string; code: string };
  try {
    instance = await deps.procedure.start(tenantId, {
      definitionId,
      title: `Lệnh điều động ${order.code} · ${order.employee_name ?? 'nhân viên'} → ${order.destination}`,
      sourceType: SECONDMENT_SOURCE_TYPE,
      sourceId: id,
      // Mỗi lần gửi (kể cả gửi lại sau khi hồ sơ bị huỷ hiệu lực) một khoá riêng.
      idempotencyKey: `${id}:${randomUUID()}`,
      initiatedBy: order.employee_user_id,
      initiatedByName: order.employee_name ?? undefined,
      autoCompleteInitiatorStep: true,
      createdOnBehalfBy: { userId: actor.userId, name: actor.name },
      sourceSummary: {
        title: `Lệnh điều động ${order.code}`,
        items: [
          { label: 'Nhân viên', value: order.employee_name ?? '' },
          { label: 'Nơi đến', value: order.destination },
          ...(projectsOfRow(order).length
            ? [{ label: 'Dự án liên quan', value: projectsOfRow(order).map((project) => project.label || project.id).join('; ') }]
            : []),
          { label: 'Thời gian', value: `${order.from_date} → ${order.to_date}` },
          { label: 'Quản lý trực tiếp tạm thời', value: order.acting_manager_name ?? '' },
          ...(order.reason ? [{ label: 'Lý do', value: order.reason }] : []),
        ].filter((row) => row.value),
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Không mở được hồ sơ duyệt.';
    await pool.query(
      `UPDATE hrm_schema.secondment_orders SET procedure_error = $3, definition_id = $4, updated_at = now() WHERE tenant_id = $1 AND id = $2`,
      [tenantId, id, message.slice(0, 1000), definitionId],
    );
    throw new ConflictException(`Không gửi duyệt được: ${message}`);
  }
  await hrmTransaction(pool, async (db) => {
    await db.query(
      `UPDATE hrm_schema.secondment_orders
          SET status = 'PENDING', definition_id = $3, procedure_instance_id = $4, procedure_instance_code = $5,
              procedure_error = NULL, updated_at = now()
        WHERE tenant_id = $1 AND id = $2`,
      [tenantId, id, definitionId, instance.id, instance.code || null],
    );
    await addHistory(db, tenantId, id, 'SUBMITTED', actor, { note: instance.code ? `Hồ sơ ${instance.code}` : null });
  });
  return getSecondment(pool, tenantId, id, deps);
}

// ------------------------------------------------------------------ Hiệu lực, Core, thông báo

async function oldManagerUserIds(db: Queryable, tenantId: string, employeeId: string): Promise<string[]> {
  try {
    const facts = await loadOrgFacts(db, tenantId);
    return managerUserIdsOf({ ...facts, actingManagers: [] }, employeeId);
  } catch {
    return [];
  }
}

async function notify(
  db: Queryable,
  tenantId: string,
  order: OrderRow,
  actorUserId: string | null,
  title: string,
  summary: string,
): Promise<void> {
  const recipients = [
    order.employee_user_id,
    order.acting_manager_user_id,
    order.created_by,
    ...(await oldManagerUserIds(db, tenantId, order.employee_id)),
  ];
  const event = createIntegrationEvent({
    id: randomUUID(),
    type: 'hrm.secondment.updated',
    version: 1,
    tenantId,
    source: 'hrm',
    correlationId: order.id,
    payload: {
      orderId: order.id,
      orderCode: order.code,
      actorUserId,
      recipientUserIds: [...new Set(recipients)].filter((userId) => userId && userId !== actorUserId),
      title,
      summary,
      deepLink: `/modules/hrm/secondments?order=${encodeURIComponent(order.id)}`,
    },
  });
  await db.query(
    `INSERT INTO integration_schema.outbox_events (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
     VALUES ($1, 'hrm-secondment', $2, $3, $4, $5::jsonb, $6)`,
    [event.id, order.id, event.type, event.version, JSON.stringify(event), event.occurredAt],
  );
}

const describe = (order: OrderRow) =>
  `${order.employee_name ?? 'Nhân viên'} điều động tới ${order.destination}, ${order.from_date} → ${order.to_date}; QLTT: ${
    order.acting_manager_name ?? ''
  }.`;

/**
 * Đơn từ ĐANG CHỜ duyệt trực tiếp (không qua Quy trình) của nhân viên có ngày nằm trong khoảng điều động: nay do QLTT duyệt
 * (người duyệt tính theo ngày của đơn). Đơn đã duyệt / từ chối giữ nguyên. Báo QLTT một lần cho cả nhóm đơn vừa chuyển sang.
 */
async function notifyMovedRequests(db: Queryable, tenantId: string, order: OrderRow, actorUserId: string | null): Promise<number> {
  let total = 0;
  for (const table of Object.values(HRM_REQUEST_TABLES)) {
    try {
      const result = await db.query(
        `SELECT COUNT(*)::int AS n FROM hrm_schema.${table} r
          WHERE r.tenant_id = $1 AND r.employee_id = $2 AND r.status IN ('PENDING', 'PEER_CONFIRMED')
            AND ${HRM_REQUEST_DATE_SQL} BETWEEN $3 AND $4
            AND NOT EXISTS (SELECT 1 FROM hrm_schema.procedure_links pl
                             WHERE pl.tenant_id = r.tenant_id AND pl.request_id = r.id AND pl.sync_status = 'RUNNING')`,
        [tenantId, order.employee_id, order.from_date, order.to_date],
      );
      total += Number((result.rows[0] as { n: number } | undefined)?.n ?? 0);
    } catch {
      // Bảng thiếu cột (tenant cũ): bỏ qua loại đơn đó.
    }
  }
  if (!total) return 0;
  const event = createIntegrationEvent({
    id: randomUUID(),
    type: 'hrm.secondment.updated',
    version: 1,
    tenantId,
    source: 'hrm',
    correlationId: order.id,
    payload: {
      orderId: order.id,
      orderCode: order.code,
      actorUserId,
      recipientUserIds: [order.acting_manager_user_id].filter((userId) => userId !== actorUserId),
      title: 'Đơn chờ duyệt chuyển sang bạn',
      summary: `${total} đơn đang chờ duyệt của ${order.employee_name ?? 'nhân viên'} (ngày trong thời gian điều động ${
        order.from_date
      } → ${order.to_date}) nay do bạn duyệt với tư cách quản lý trực tiếp tạm thời.`,
      deepLink: '/modules/hrm/requests',
    },
  });
  await db.query(
    `INSERT INTO integration_schema.outbox_events (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
     VALUES ($1, 'hrm-secondment', $2, $3, $4, $5::jsonb, $6)`,
    [event.id, order.id, event.type, event.version, JSON.stringify(event), event.occurredAt],
  );
  return total;
}

/** Ghi trạng thái QLTT hiện tại của lệnh sang Core; lỗi được lưu (không ném) để HCNS bấm "Đồng bộ" thử lại. */
async function syncCore(
  pool: Pool,
  tenantId: string,
  id: string,
  deps: SecondmentDeps,
  actorUserId: string | null,
  announce = false,
): Promise<void> {
  const order = await findOrder(pool, tenantId, id);
  const active = order.status === 'EFFECTIVE';
  try {
    await deps.core.apply(tenantId, {
      sourceType: SECONDMENT_SOURCE_TYPE,
      sourceId: order.id,
      userId: order.employee_user_id,
      managerUserId: order.acting_manager_user_id,
      fromDate: order.from_date,
      toDate: order.to_date,
      status: active ? 'active' : 'cancelled',
      note: `Lệnh điều động ${order.code}`,
      actorUserId,
    });
    await pool.query(
      `UPDATE hrm_schema.secondment_orders SET core_synced_at = now(), core_sync_error = NULL WHERE tenant_id = $1 AND id = $2`,
      [tenantId, id],
    );
    // Hồ sơ Quy trình đang chờ ở bước "quản lý trực tiếp" của nhân viên: giao lại theo quản lý mới (không chặn nếu lỗi).
    await deps.procedure.refreshManagers?.(tenantId, order.employee_user_id).catch(() => []);
    if (announce && active) await notifyMovedRequests(pool, tenantId, order, actorUserId).catch(() => 0);
  } catch (error) {
    // Lệnh chưa từng có hiệu lực mà gỡ QLTT lỗi (Core chưa có bảng/dòng): không phải lỗi cần báo.
    if (!active && !order.core_synced_at) return;
    await pool.query(`UPDATE hrm_schema.secondment_orders SET core_sync_error = $3 WHERE tenant_id = $1 AND id = $2`, [
      tenantId,
      id,
      (error instanceof Error ? error.message : 'Lỗi không rõ').slice(0, 1000),
    ]);
  }
}

/** Áp kết quả hồ sơ Quy trình lên lệnh (dùng chung cho sự kiện và đối soát). Idempotent. */
export async function applyProcedureStatus(
  pool: Pool,
  tenantId: string,
  orderId: string,
  instanceId: string,
  procedureStatus: string,
  deps: SecondmentDeps,
  actorUserId: string | null = null,
): Promise<boolean> {
  let changed: { next: HrmSecondmentStatus; order: OrderRow } | null = null;
  await hrmTransaction(pool, async (db) => {
    const order = await findOrder(db, tenantId, orderId, true);
    if (order.procedure_instance_id !== instanceId) return;
    const next = statusFromProcedure(order.status, procedureStatus);
    if (!next || next === order.status) return;
    await db.query(
      `UPDATE hrm_schema.secondment_orders
          SET status = $3, updated_at = now()
              ${next === 'DRAFT' ? ', procedure_instance_id = NULL, procedure_instance_code = NULL' : ''}
        WHERE tenant_id = $1 AND id = $2`,
      [tenantId, orderId, next],
    );
    const action: HrmSecondmentHistoryAction =
      next === 'EFFECTIVE' ? 'EFFECTIVE' : next === 'REJECTED' ? 'REJECTED' : next === 'CANCELLED' ? 'CANCELLED' : 'REOPENED';
    const note =
      procedureStatus === 'reversed'
        ? `Hồ sơ ${order.procedure_instance_code ?? ''} bị huỷ hiệu lực: lệnh về nháp, cần gửi duyệt lại.`
        : procedureStatus === 'running'
          ? `Hồ sơ ${order.procedure_instance_code ?? ''} được mở lại: lệnh quay về chờ duyệt.`
          : `Theo hồ sơ ${order.procedure_instance_code ?? ''}.`;
    await addHistory(db, tenantId, orderId, action, null, { note });
    const after = { ...order, status: next };
    await notify(
      db,
      tenantId,
      after,
      actorUserId,
      `Lệnh điều động ${order.code}: ${HRM_SECONDMENT_STATUS_LABELS[next].toLowerCase()}`,
      describe(after),
    );
    changed = { next, order: after };
  });
  if (!changed) return false;
  await syncCore(pool, tenantId, orderId, deps, actorUserId, true);
  return true;
}

/**
 * Đối soát lệnh đang chờ duyệt (và lệnh có hiệu lực có hồ sơ) với trạng thái hồ sơ Quy trình. Chạy khi mở danh sách hoặc
 * chi tiết, nên trên môi trường không có worker (localhost) lệnh vẫn đổi trạng thái đúng; worker có sự kiện thì nhanh hơn.
 * Lệnh có hiệu lực mà QLTT chưa ghi được sang Core thì thử lại.
 */
export async function reconcileWithProcedure(pool: Pool, tenantId: string, deps: SecondmentDeps, onlyId?: string): Promise<void> {
  const rows = (
    await pool.query(
      `SELECT id, procedure_instance_id, status, core_sync_error, core_synced_at
         FROM hrm_schema.secondment_orders
        WHERE tenant_id = $1 AND procedure_instance_id IS NOT NULL AND status IN ('PENDING', 'EFFECTIVE')
          ${onlyId ? 'AND id = $2' : ''}
        ORDER BY updated_at DESC LIMIT 100`,
      onlyId ? [tenantId, onlyId] : [tenantId],
    )
  ).rows as { id: string; procedure_instance_id: string; status: HrmSecondmentStatus; core_sync_error: string | null; core_synced_at: unknown }[];
  if (!rows.length) return;
  const statuses = await deps.procedure.statuses(tenantId, rows.map((row) => row.procedure_instance_id));
  const byInstance = new Map(statuses.map((entry) => [entry.instanceId, entry.status]));
  for (const row of rows) {
    const status = byInstance.get(row.procedure_instance_id);
    const applied = status ? await applyProcedureStatus(pool, tenantId, row.id, row.procedure_instance_id, status, deps) : false;
    if (!applied && row.status === 'EFFECTIVE' && (row.core_sync_error || !row.core_synced_at))
      await syncCore(pool, tenantId, row.id, deps, null);
  }
}

/** Sự kiện Quy trình (worker): hồ sơ kết thúc / huỷ hiệu lực / mở lại của lệnh điều động. */
export async function handleSecondmentProcedureEvent(
  pool: Pool,
  tenantId: string,
  event: { type: string; payload: unknown },
  deps: SecondmentDeps,
): Promise<void> {
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  if (payload['sourceType'] !== SECONDMENT_SOURCE_TYPE) return;
  const orderId = payload['sourceId'];
  const instanceId = payload['instanceId'];
  if (!isUuid(orderId) || !isUuid(instanceId)) return;
  if (!(await secondmentSchemaReady(pool))) return;
  const status =
    event.type === 'procedure.instance.completed'
      ? payload['status']
      : event.type === 'procedure.instance.reversed'
        ? 'reversed'
        : event.type === 'procedure.instance.reopened'
          ? 'running'
          : null;
  if (typeof status !== 'string') return;
  const actor = typeof payload['actorId'] === 'string' && isUuid(payload['actorId']) ? payload['actorId'] : null;
  await applyProcedureStatus(pool, tenantId, orderId, instanceId, status, deps, actor);
}

// ------------------------------------------------------------------ Sửa ngày, kết thúc sớm, huỷ

/**
 * Đổi ngày: nháp / chờ duyệt / có hiệu lực. Sau khi duyệt KHÔNG cần duyệt lại; ghi lịch sử, cập nhật QLTT ở Core ngay (người
 * duyệt các đơn đang chờ tự theo vì quản lý được tính theo ngày của đơn) và báo nhân viên, QLTT, quản lý cũ.
 */
export async function changeSecondmentDates(
  pool: Pool,
  tenantId: string,
  actor: SecondmentActor,
  id: string,
  body: { fromDate?: unknown; toDate?: unknown; reason?: unknown },
  deps: SecondmentDeps,
  action: 'DATES_CHANGED' | 'ENDED_EARLY' = 'DATES_CHANGED',
): Promise<HrmSecondmentOrder> {
  await requireSchema(pool);
  const range = rule(() => assertDateRange(body.fromDate, body.toDate));
  const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 1000) : null;
  let status = 'DRAFT' as HrmSecondmentStatus;
  await hrmTransaction(pool, async (db) => {
    const order = await findOrder(db, tenantId, id, true);
    rule(() => assertCanChangeDates(order.status));
    if (order.from_date === range.fromDate && order.to_date === range.toDate) return;
    await assertNoOverlap(db, tenantId, order.employee_id, range, id);
    await db.query(
      `UPDATE hrm_schema.secondment_orders SET from_date = $3::date, to_date = $4::date, updated_at = now() WHERE tenant_id = $1 AND id = $2`,
      [tenantId, id, range.fromDate, range.toDate],
    );
    await addHistory(db, tenantId, id, action, actor, {
      oldFrom: order.from_date,
      oldTo: order.to_date,
      newFrom: range.fromDate,
      newTo: range.toDate,
      note: reason,
    });
    status = order.status;
    if (order.status === 'EFFECTIVE') {
      const after = { ...order, from_date: range.fromDate, to_date: range.toDate };
      await notify(
        db,
        tenantId,
        after,
        actor.userId,
        action === 'ENDED_EARLY' ? `Lệnh điều động ${order.code} kết thúc sớm` : `Lệnh điều động ${order.code} đổi thời gian`,
        `${describe(after)} (trước: ${order.from_date} → ${order.to_date})${reason ? ` Lý do: ${reason}` : ''}`,
      );
    }
  });
  if (status === 'EFFECTIVE') await syncCore(pool, tenantId, id, deps, actor.userId, true);
  return getSecondment(pool, tenantId, id, deps);
}

/**
 * Đổi danh sách dự án liên quan (thông tin lưu trữ): mọi trạng thái, không cần duyệt lại, không ảnh hưởng quyền / người duyệt /
 * QLTT, nên không báo ai và không đụng Core; chỉ ghi lịch sử "Đổi dự án liên quan" (trước → sau, kèm lý do nếu có).
 */
export async function changeSecondmentProjects(
  pool: Pool,
  tenantId: string,
  actor: SecondmentActor,
  id: string,
  body: { projects?: unknown; reason?: unknown },
  deps: SecondmentDeps,
): Promise<HrmSecondmentOrder> {
  await requireSchema(pool);
  const projects = rule(() => parseProjects(body.projects ?? []));
  const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 1000) : null;
  await hrmTransaction(pool, async (db) => {
    if (!(await secondmentProjectsReady(db)))
      throw new ServiceUnavailableException({
        code: 'HRM_SECONDMENT_PROJECTS_NOT_READY',
        message: 'Hệ thống chưa cập nhật dữ liệu cho nhiều dự án liên quan (thiếu migration HRM 0096). Liên hệ quản trị.',
      });
    const order = await findOrder(db, tenantId, id, true);
    const before = projectsOfRow(order);
    if (sameProjects(before, projects)) return;
    await db.query(
      `UPDATE hrm_schema.secondment_orders
          SET projects = $3::jsonb, project_id = $4, project_label = $5, updated_at = now()
        WHERE tenant_id = $1 AND id = $2`,
      [tenantId, id, JSON.stringify(projects), projects[0]?.id ?? null, projects[0] ? projects[0].label || null : null],
    );
    const names = (list: readonly HrmSecondmentProject[]) => (list.length ? list.map((p) => p.label || p.id).join('; ') : 'không có');
    await addHistory(db, tenantId, id, 'PROJECTS_CHANGED', actor, {
      note: `Dự án liên quan: ${names(before)} → ${names(projects)}${reason ? `. Lý do: ${reason}` : ''}`.slice(0, 2000),
    });
  });
  return getSecondment(pool, tenantId, id, deps);
}

export async function endSecondmentEarly(
  pool: Pool,
  tenantId: string,
  actor: SecondmentActor,
  id: string,
  body: { endDate?: unknown; reason?: unknown },
  deps: SecondmentDeps,
): Promise<HrmSecondmentOrder> {
  await requireSchema(pool);
  const order = await findOrder(pool, tenantId, id);
  const today = deps.today?.() ?? vietnamToday();
  const endDate = isValidDate(body.endDate) ? body.endDate : today;
  rule(() => endEarlyDate({ status: order.status, fromDate: order.from_date, toDate: order.to_date }, endDate));
  return changeSecondmentDates(
    pool,
    tenantId,
    actor,
    id,
    { fromDate: order.from_date, toDate: endDate, reason: body.reason },
    deps,
    'ENDED_EARLY',
  );
}

/** Huỷ lệnh: nháp / chờ duyệt (huỷ luôn hồ sơ Quy trình đang chạy) / có hiệu lực (gỡ QLTT ở Core ngay). */
export async function cancelSecondment(
  pool: Pool,
  tenantId: string,
  actor: SecondmentActor,
  id: string,
  body: { reason?: unknown },
  deps: SecondmentDeps,
): Promise<HrmSecondmentOrder> {
  await requireSchema(pool);
  const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 1000) : null;
  if (!reason) throw new BadRequestException('Nhập lý do huỷ lệnh điều động.');
  const order = await findOrder(pool, tenantId, id);
  rule(() => assertCanCancel(order.status));
  if (order.status === 'PENDING' && order.procedure_instance_id)
    await deps.procedure.cancel(tenantId, order.procedure_instance_id, {
      reason: `Huỷ lệnh điều động ${order.code}: ${reason}`,
      actorUserId: actor.userId,
      actorName: actor.name,
    });
  const wasEffective = order.status === 'EFFECTIVE';
  await hrmTransaction(pool, async (db) => {
    const current = await findOrder(db, tenantId, id, true);
    if (current.status === 'CANCELLED') return;
    await db.query(
      `UPDATE hrm_schema.secondment_orders SET status = 'CANCELLED', cancel_reason = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2`,
      [tenantId, id, reason],
    );
    await addHistory(db, tenantId, id, 'CANCELLED', actor, { note: reason });
    if (current.status !== 'DRAFT')
      await notify(db, tenantId, { ...current, status: 'CANCELLED' }, actor.userId, `Lệnh điều động ${current.code} đã huỷ`, `${describe(current)} Lý do: ${reason}`);
  });
  if (wasEffective || order.core_synced_at) await syncCore(pool, tenantId, id, deps, actor.userId);
  return getSecondment(pool, tenantId, id, deps);
}

/** Thử ghi lại QLTT sang Core và đối soát với Quy trình (nút "Đồng bộ"). */
export async function syncSecondment(pool: Pool, tenantId: string, actorUserId: string, id: string, deps: SecondmentDeps) {
  await requireSchema(pool);
  await findOrder(pool, tenantId, id);
  await reconcileWithProcedure(pool, tenantId, deps, id);
  await syncCore(pool, tenantId, id, deps, actorUserId);
  return getSecondment(pool, tenantId, id, deps);
}

/** Chỉ HCNS được thao tác (quyền `hrm.secondment.manage`); kiểm ở controller, đây là chốt chặn phụ cho dịch vụ khác. */
export function assertManage(canManage: boolean): void {
  if (!canManage) throw new ForbiddenException('Bạn không có quyền lập lệnh điều động.');
}
