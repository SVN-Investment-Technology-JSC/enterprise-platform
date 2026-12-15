/**
 * Chính sách lương chọn sẵn: đọc/ghi bảng hrm 0102 (khoản lương, chính sách, phiên bản, phân công, nhóm nhân viên)
 * và xem thử chính sách áp cho một nhân viên trong một tháng.
 *
 * - Mọi thao tác ghi chạy trong transaction của controller, khoá theo tenant (advisory lock) để kiểm tra chồng ngày
 *   không bị chạy đua, ghi audit_log, và gọi `invalidatePayrollRange` cho khoảng ngày bị ảnh hưởng: chạm kỳ lương đã
 *   chốt (LOCKED/PAID, run FINALIZED) thì từ chối; lần tính chưa chốt trong khoảng đó về DRAFT.
 * - Chức vụ, đơn vị đọc từ core_schema (CHỈ ĐỌC), giống cách tra lịch làm việc theo đơn vị.
 */
import {
  HRM_PAY_ITEM_CATEGORIES,
  HRM_PAY_POLICY_METHOD_LABELS,
  HRM_PAY_POLICY_SCOPE_LABELS,
  HRM_PAY_POLICY_SCOPE_TYPES,
  HRM_PAY_POLICY_TEMPLATE_LEGAL_NOTE,
  type CreateHrmPayItemPayload,
  type CreateHrmPayPolicyAssignmentPayload,
  type CreateHrmPayPolicyPayload,
  type CreateHrmPayPolicyTemplatePayload,
  type CreateHrmPayPolicyVersionPayload,
  type CreateHrmPayrollEmployeeGroupPayload,
  type AddHrmPayrollEmployeeGroupMemberPayload,
  type HrmPayItem,
  type HrmPayItemCategory,
  type HrmPayPolicy,
  type HrmPayPolicyAssignment,
  type HrmPayPolicyLine,
  type HrmPayPolicyPreview,
  type HrmPayPolicyPreviewLine,
  type HrmPayPolicyScopeOptions,
  type HrmPayPolicyScopeType,
  type HrmPayPolicyStatus,
  type HrmPayPolicyTemplateResult,
  type HrmPayPolicyVersion,
  type HrmPayrollEmployeeGroup,
  type UpdateHrmPayItemPayload,
  type UpdateHrmPayPolicyAssignmentPayload,
  type UpdateHrmPayPolicyPayload,
  type UpdateHrmPayPolicyVersionPayload,
  type UpdateHrmPayrollEmployeeGroupMemberPayload,
  type UpdateHrmPayrollEmployeeGroupPayload,
} from '@enterprise-platform/contracts-hrm';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  addDays,
  explainPayLine,
  isPayItemCategory,
  monthRange,
  resolveEmployeePaySegments,
  suggestPayItemCode,
  validatePayPolicyLines,
  type EmployeePayFacts,
  type OrgUnitFact,
  type PayAssignmentCandidate,
  type PayItemDef,
  type PayLine,
  type PayPolicyVersionFacts,
  type ResolvedPayLine,
} from '../domain/pay-policy.js';
import { PERSONAL_POLICY_MARK } from '../domain/salary-table.js';
import { lifecycleAudit, timestamp } from './hrm-lifecycle.js';
import { invalidatePayrollRange } from './hrm-payroll-lifecycle.js';
import { displayDate, isoDate } from './hrm-time.js';
import { optionalText, requireDate, requireText, requireUuid } from './hrm-validation.js';

export type PayDb = Pick<PoolClient, 'query'>;

const invalid = (message: string) => new BadRequestException({ code: 'HRM_INVALID_INPUT', message });

/** Lỗi của domain (Error thường, tiếng Việt) thành 400; lỗi HTTP giữ nguyên. */
export function asBadRequest<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (error instanceof HttpException || !(error instanceof Error)) throw error;
    throw invalid(error.message);
  }
}

/** Khoá ghi chính sách lương của tenant: kiểm tra chồng ngày và số phiên bản không chạy đua. */
export async function lockPayPolicies(db: PayDb, tenantId: string) {
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`hrm-pay-policy:${tenantId}`]);
}

const dateOrNull = (value: unknown) => (value === null || value === undefined ? null : isoDate(value));
const optionalDate = (value: unknown, field: string) =>
  value === undefined || value === null || value === '' ? null : requireDate(value, field);
const until = (to: string | null) => (to ? ` đến ${displayDate(to)}` : '');
const assertRange = (from: string, to: string | null) => {
  if (to !== null && to < from) throw invalid('Ngày kết thúc phải từ ngày bắt đầu trở về sau');
};
/** Khoảng bao hai khoảng ngày (null = không thời hạn). */
const span = (aFrom: string, aTo: string | null, bFrom: string, bTo: string | null) => ({
  from: aFrom < bFrom ? aFrom : bFrom,
  to: aTo === null || bTo === null ? null : aTo > bTo ? aTo : bTo,
});

// ---- Ánh xạ ----

export function mapPayItem(row: Record<string, any>): HrmPayItem {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    category: row.category,
    taxable: Boolean(row.taxable),
    insurable: Boolean(row.insurable),
    sortOrder: Number(row.sort_order ?? 0),
    status: row.status,
    systemKey: row.system_key ?? null,
    createdAt: timestamp(row.created_at),
    updatedAt: timestamp(row.updated_at),
  };
}

const toDef = (item: HrmPayItem): PayItemDef => ({
  id: item.id,
  code: item.code,
  name: item.name,
  category: item.category,
  taxable: item.taxable,
  insurable: item.insurable,
});

const storedLines = (value: unknown): PayLine[] => (Array.isArray(value) ? (value as PayLine[]) : []);

function mapVersion(row: Record<string, any>, items: ReadonlyMap<string, PayItemDef>): HrmPayPolicyVersion {
  const lines = storedLines(row.lines);
  return {
    id: row.id,
    policyId: row.policy_id,
    versionNo: Number(row.version_no),
    effectiveFrom: isoDate(row.effective_from),
    effectiveTo: dateOrNull(row.effective_to),
    lines: lines as HrmPayPolicyLine[],
    explanations: lines.map((line) => explainPayLine(line, items)),
    status: row.status,
    createdAt: timestamp(row.created_at),
    updatedAt: timestamp(row.updated_at),
  };
}

export function mapAssignment(row: Record<string, any>): HrmPayPolicyAssignment {
  return {
    id: row.id,
    policyId: row.policy_id,
    policyName: row.policy_name ?? '',
    scopeType: row.scope_type,
    scopeRef: row.scope_ref ?? null,
    scopeLabel: row.scope_label ?? (row.scope_type === 'COMPANY' ? HRM_PAY_POLICY_SCOPE_LABELS.COMPANY : 'Đối tượng không còn tồn tại'),
    effectiveFrom: isoDate(row.effective_from),
    effectiveTo: dateOrNull(row.effective_to),
    status: row.status,
    note: row.note ?? null,
    createdAt: timestamp(row.created_at),
    updatedAt: timestamp(row.updated_at),
  };
}

/** Tên đối tượng phân công: tên nhóm, đơn vị/chức vụ trên Core (chỉ đọc), hoặc "Mã · Họ tên" nhân viên. */
const SCOPE_LABEL_SQL = `CASE a.scope_type
    WHEN 'COMPANY' THEN 'Toàn công ty'
    WHEN 'GROUP' THEN (SELECT g.name FROM hrm_schema.payroll_employee_groups g WHERE g.tenant_id=a.tenant_id AND g.id=a.scope_ref)
    WHEN 'EMPLOYEE' THEN (SELECT ed.employee_code||' · '||ed.full_name FROM hrm_schema.employee_directory ed WHERE ed.tenant_id=a.tenant_id AND ed.employee_id=a.scope_ref)
    ELSE (SELECT n.name FROM core_schema.organization_nodes n WHERE n.id=a.scope_ref)
  END`;

export const ASSIGNMENT_SELECT = `SELECT a.*, p.name AS policy_name, ${SCOPE_LABEL_SQL} AS scope_label
  FROM hrm_schema.pay_policy_assignments a JOIN hrm_schema.pay_policies p ON p.id=a.policy_id AND p.tenant_id=a.tenant_id`;

const SCOPE_ORDER = `array_position(ARRAY['EMPLOYEE','POSITION','UNIT','GROUP','COMPANY']::text[], a.scope_type::text)`;

// ---- Đọc ----

export async function listPayItems(db: PayDb, tenantId: string): Promise<HrmPayItem[]> {
  const { rows } = await db.query(
    'SELECT * FROM hrm_schema.pay_items WHERE tenant_id=$1 ORDER BY sort_order, name, id',
    [tenantId],
  );
  return rows.map(mapPayItem);
}

async function itemDefs(db: PayDb, tenantId: string) {
  const items = await listPayItems(db, tenantId);
  return { items, defs: new Map(items.map((item) => [item.id, toDef(item)])) };
}

export async function listPayPolicies(db: PayDb, tenantId: string, policyId?: string): Promise<HrmPayPolicy[]> {
  // Chính sách cá nhân do bảng "Mức lương nhân viên" tự tạo (mỗi người một cái) không hiện ở danh sách chính sách.
  const filter = policyId ? ' AND id=$2' : ` AND description IS DISTINCT FROM '${PERSONAL_POLICY_MARK}'`;
  const args = policyId ? [tenantId, policyId] : [tenantId];
  const policies = await db.query(
    `SELECT * FROM hrm_schema.pay_policies WHERE tenant_id=$1${filter} ORDER BY status, name, id`,
    args,
  );
  if (!policies.rowCount) return [];
  const ids = policies.rows.map((row) => row.id);
  const [{ defs }, versions, assignments] = await Promise.all([
    itemDefs(db, tenantId),
    db.query(
      'SELECT * FROM hrm_schema.pay_policy_versions WHERE tenant_id=$1 AND policy_id=ANY($2::uuid[]) ORDER BY policy_id, version_no DESC',
      [tenantId, ids],
    ),
    db.query(
      `${ASSIGNMENT_SELECT} WHERE a.tenant_id=$1 AND a.policy_id=ANY($2::uuid[]) ORDER BY ${SCOPE_ORDER}, a.effective_from DESC, a.id`,
      [tenantId, ids],
    ),
  ]);
  return policies.rows.map((row) => {
    const own = versions.rows.filter((v) => v.policy_id === row.id).map((v) => mapVersion(v, defs));
    const assigned = assignments.rows.filter((a) => a.policy_id === row.id).map(mapAssignment);
    return {
      id: row.id,
      name: row.name,
      description: row.description ?? null,
      status: row.status,
      itemCount: own[0]?.lines.filter((line) => line.method !== 'NONE').length ?? 0,
      assignmentCount: assigned.filter((a) => a.status === 'ACTIVE').length,
      versions: own,
      assignments: assigned,
      createdAt: timestamp(row.created_at),
      updatedAt: timestamp(row.updated_at),
    };
  });
}

export async function getPayPolicy(db: PayDb, tenantId: string, policyId: string): Promise<HrmPayPolicy> {
  const [policy] = await listPayPolicies(db, tenantId, requireUuid(policyId, 'Chính sách'));
  if (!policy) throw new NotFoundException('Không tìm thấy chính sách lương');
  return policy;
}

export async function listPayPolicyAssignments(db: PayDb, tenantId: string): Promise<HrmPayPolicyAssignment[]> {
  const { rows } = await db.query(
    `${ASSIGNMENT_SELECT} WHERE a.tenant_id=$1 AND p.description IS DISTINCT FROM '${PERSONAL_POLICY_MARK}' ORDER BY (a.status='ACTIVE') DESC, ${SCOPE_ORDER}, a.effective_from DESC, a.id`,
    [tenantId],
  );
  return rows.map(mapAssignment);
}

export async function listPayrollEmployeeGroups(db: PayDb, tenantId: string): Promise<HrmPayrollEmployeeGroup[]> {
  const [groups, members] = await Promise.all([
    db.query('SELECT * FROM hrm_schema.payroll_employee_groups WHERE tenant_id=$1 ORDER BY status, name, id', [tenantId]),
    db.query(
      `SELECT m.*, ed.employee_code, ed.full_name
         FROM hrm_schema.payroll_employee_group_members m
         LEFT JOIN hrm_schema.employee_directory ed ON ed.tenant_id=m.tenant_id AND ed.employee_id=m.employee_id
        WHERE m.tenant_id=$1 ORDER BY ed.full_name, m.effective_from`,
      [tenantId],
    ),
  ]);
  return groups.rows.map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description ?? null,
    status: row.status,
    members: members.rows
      .filter((m) => m.group_id === row.id)
      .map((m) => ({
        employeeId: m.employee_id,
        employeeCode: m.employee_code ?? null,
        fullName: m.full_name ?? null,
        effectiveFrom: isoDate(m.effective_from),
        effectiveTo: dateOrNull(m.effective_to),
      })),
    createdAt: timestamp(row.created_at),
    updatedAt: timestamp(row.updated_at),
  }));
}

/**
 * Lựa chọn đối tượng để phân công: đơn vị và chức vụ trên Core (chỉ đọc), nhân viên đang làm việc.
 * Dùng quyền chính sách nên người cấu hình không cần quyền xem hồ sơ hay phân ca.
 */
export async function listPayPolicyScopeOptions(db: PayDb, tenantId: string): Promise<HrmPayPolicyScopeOptions> {
  const [nodes, employees] = await Promise.all([
    db.query(
      `SELECT n.id, n.name, n.category, p.name AS parent_name
         FROM core_schema.organization_nodes n
         LEFT JOIN core_schema.organization_nodes p ON p.id = n.parent_id AND p.deleted_at IS NULL
        WHERE n.deleted_at IS NULL AND COALESCE(n.status, 'active') = 'active'
        ORDER BY n.name, n.id`,
    ),
    db.query(
      `SELECT employee_id, employee_code, full_name, department_name FROM hrm_schema.employee_directory
        WHERE tenant_id=$1 AND deleted_at IS NULL AND COALESCE(employment_status,'') NOT IN ('RESIGNED','TERMINATED')
        ORDER BY full_name, employee_code`,
      [tenantId],
    ),
  ]);
  return {
    units: nodes.rows
      .filter((row) => row.category !== 'position')
      .map((row) => ({ id: row.id, name: row.name, parentName: row.parent_name ?? null })),
    positions: nodes.rows
      .filter((row) => row.category === 'position')
      .map((row) => ({ id: row.id, name: row.name, unitName: row.parent_name ?? null })),
    employees: employees.rows.map((row) => ({
      id: row.employee_id,
      code: row.employee_code ?? '',
      name: row.full_name ?? '',
      unitName: row.department_name ?? null,
    })),
  };
}

// ---- Khoản lương ----

const EARNING_LIKE: readonly HrmPayItemCategory[] = ['EARNING', 'ALLOWANCE', 'OVERTIME'];

function optionalBool(value: unknown, field: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw invalid(`${field}: chọn có hoặc không`);
  return value;
}
function optionalInt(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 100_000)
    throw invalid(`${field}: số nguyên từ 0 đến 100000`);
  return value;
}
function optionalStatus(value: unknown): HrmPayPolicyStatus | undefined {
  if (value === undefined) return undefined;
  if (value !== 'ACTIVE' && value !== 'INACTIVE') throw invalid('Trạng thái không hợp lệ');
  return value;
}

export async function createPayItem(
  db: PayDb,
  tenantId: string,
  actorId: string,
  body: CreateHrmPayItemPayload,
  systemKey: string | null = null,
): Promise<HrmPayItem> {
  const name = requireText(body?.name, 'Tên khoản lương', 200);
  if (!isPayItemCategory(body.category))
    throw invalid(`Loại khoản không hợp lệ (chọn ${HRM_PAY_ITEM_CATEGORIES.join(', ')})`);
  const taxable = optionalBool(body.taxable, 'Chịu thuế') ?? EARNING_LIKE.includes(body.category);
  const insurable = optionalBool(body.insurable, 'Đóng bảo hiểm') ?? false;
  await lockPayPolicies(db, tenantId);
  const existing = await db.query('SELECT code, sort_order FROM hrm_schema.pay_items WHERE tenant_id=$1', [tenantId]);
  const code = asBadRequest(() =>
    suggestPayItemCode(name, new Set(existing.rows.map((r) => String(r.code))), systemKey ?? undefined),
  );
  const sortOrder =
    optionalInt(body.sortOrder, 'Thứ tự') ??
    existing.rows.reduce((max, r) => Math.max(max, Number(r.sort_order) || 0), 0) + 10;
  const { rows } = await db.query(
    `INSERT INTO hrm_schema.pay_items (tenant_id,code,name,category,taxable,insurable,sort_order,system_key,created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [tenantId, code, name, body.category, taxable, insurable, sortOrder, systemKey, actorId],
  );
  const item = mapPayItem(rows[0]);
  await lifecycleAudit(db, tenantId, actorId, 'PAY_ITEM_CREATED', item.id, { after: item });
  return item;
}

/**
 * Khoảng ngày khoản lương đang được dùng ở phiên bản của chính sách có phân công ACTIVE (từ ngày sớm nhất).
 * Đổi cờ chịu thuế/đóng bảo hiểm làm đổi kết quả trong khoảng này.
 */
async function itemUsedFrom(db: PayDb, tenantId: string, itemId: string): Promise<string | null> {
  const { rows } = await db.query(
    `SELECT to_char(min(GREATEST(v.effective_from, a.effective_from)),'YYYY-MM-DD') AS from_date
       FROM hrm_schema.pay_policy_versions v
       JOIN hrm_schema.pay_policy_assignments a ON a.tenant_id=v.tenant_id AND a.policy_id=v.policy_id AND a.status='ACTIVE'
        AND (v.effective_to IS NULL OR a.effective_from<=v.effective_to) AND (a.effective_to IS NULL OR v.effective_from<=a.effective_to)
      WHERE v.tenant_id=$1 AND EXISTS (SELECT 1 FROM jsonb_array_elements(v.lines) l WHERE l->>'payItemId'=$2)`,
    [tenantId, itemId],
  );
  return rows[0]?.from_date ?? null;
}

export async function updatePayItem(
  db: PayDb,
  tenantId: string,
  actorId: string,
  id: string,
  body: UpdateHrmPayItemPayload,
): Promise<HrmPayItem> {
  requireUuid(id, 'Khoản lương');
  await lockPayPolicies(db, tenantId);
  const found = await db.query('SELECT * FROM hrm_schema.pay_items WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [tenantId, id]);
  if (!found.rowCount) throw new NotFoundException('Không tìm thấy khoản lương');
  const before = mapPayItem(found.rows[0]);
  if ((body as { category?: unknown }).category !== undefined && (body as { category?: unknown }).category !== before.category)
    throw invalid('Không đổi loại của khoản đã tạo; tạo khoản mới với loại cần dùng');
  const next = {
    name: body.name === undefined ? before.name : requireText(body.name, 'Tên khoản lương', 200),
    taxable: optionalBool(body.taxable, 'Chịu thuế') ?? before.taxable,
    insurable: optionalBool(body.insurable, 'Đóng bảo hiểm') ?? before.insurable,
    sortOrder: optionalInt(body.sortOrder, 'Thứ tự') ?? before.sortOrder,
    status: optionalStatus(body.status) ?? before.status,
  };
  if (next.taxable !== before.taxable || next.insurable !== before.insurable) {
    const from = await itemUsedFrom(db, tenantId, id);
    if (from) await invalidatePayrollRange(db as PoolClient, tenantId, from, null);
  }
  const { rows } = await db.query(
    `UPDATE hrm_schema.pay_items SET name=$3,taxable=$4,insurable=$5,sort_order=$6,status=$7,updated_at=now()
      WHERE tenant_id=$1 AND id=$2 RETURNING *`,
    [tenantId, id, next.name, next.taxable, next.insurable, next.sortOrder, next.status],
  );
  const after = mapPayItem(rows[0]);
  await lifecycleAudit(db, tenantId, actorId, 'PAY_ITEM_UPDATED', id, { before, after });
  return after;
}

// ---- Chính sách và phiên bản ----

/** Kiểm dòng; khoản ngừng dùng chỉ được giữ lại nếu đã có ở phiên bản trước. */
function checkLines(lines: unknown, items: HrmPayItem[], keepInactive: ReadonlySet<string> = new Set()): PayLine[] {
  const usable = new Map(
    items.filter((item) => item.status === 'ACTIVE' || keepInactive.has(item.id)).map((item) => [item.id, toDef(item)]),
  );
  return asBadRequest(() => validatePayPolicyLines(lines, usable));
}

export async function createPayPolicy(
  db: PayDb,
  tenantId: string,
  actorId: string,
  body: CreateHrmPayPolicyPayload,
): Promise<HrmPayPolicy> {
  const name = requireText(body?.name, 'Tên chính sách', 200);
  const description = optionalText(body.description, 'Mô tả', 2000);
  const effectiveFrom = requireDate(body.effectiveFrom, 'Ngày hiệu lực');
  await lockPayPolicies(db, tenantId);
  const { items } = await itemDefs(db, tenantId);
  const lines = checkLines(body.lines, items);
  const policy = await db.query(
    `INSERT INTO hrm_schema.pay_policies (tenant_id,name,description,created_by) VALUES ($1,$2,$3,$4) RETURNING *`,
    [tenantId, name, description, actorId],
  );
  const id = policy.rows[0].id;
  const version = await db.query(
    `INSERT INTO hrm_schema.pay_policy_versions (tenant_id,policy_id,version_no,effective_from,lines,created_by)
     VALUES ($1,$2,1,$3,$4,$5) RETURNING *`,
    [tenantId, id, effectiveFrom, JSON.stringify(lines), actorId],
  );
  await lifecycleAudit(db, tenantId, actorId, 'PAY_POLICY_CREATED', id, {
    after: { name, description, versionId: version.rows[0].id, effectiveFrom, lines },
  });
  return getPayPolicy(db, tenantId, id);
}

async function lockPolicy(db: PayDb, tenantId: string, policyId: string) {
  requireUuid(policyId, 'Chính sách');
  const found = await db.query('SELECT * FROM hrm_schema.pay_policies WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [
    tenantId,
    policyId,
  ]);
  if (!found.rowCount) throw new NotFoundException('Không tìm thấy chính sách lương');
  return found.rows[0];
}

export async function updatePayPolicy(
  db: PayDb,
  tenantId: string,
  actorId: string,
  policyId: string,
  body: UpdateHrmPayPolicyPayload,
): Promise<HrmPayPolicy> {
  await lockPayPolicies(db, tenantId);
  const before = await lockPolicy(db, tenantId, policyId);
  const name = body.name === undefined ? before.name : requireText(body.name, 'Tên chính sách', 200);
  const description = body.description === undefined ? before.description : optionalText(body.description, 'Mô tả', 2000);
  const status = optionalStatus(body.status) ?? before.status;
  if (status === 'INACTIVE' && before.status !== 'INACTIVE') {
    const active = await db.query(
      `SELECT count(*)::int AS n FROM hrm_schema.pay_policy_assignments WHERE tenant_id=$1 AND policy_id=$2 AND status='ACTIVE'`,
      [tenantId, policyId],
    );
    if (active.rows[0].n > 0)
      throw new ConflictException('Chính sách đang được áp dụng; huỷ hoặc kết thúc các phân công trước khi ngừng dùng');
  }
  await db.query(
    'UPDATE hrm_schema.pay_policies SET name=$3,description=$4,status=$5,updated_at=now() WHERE tenant_id=$1 AND id=$2',
    [tenantId, policyId, name, description, status],
  );
  await lifecycleAudit(db, tenantId, actorId, 'PAY_POLICY_UPDATED', policyId, {
    before: { name: before.name, description: before.description, status: before.status },
    after: { name, description, status },
  });
  return getPayPolicy(db, tenantId, policyId);
}

/**
 * Thêm phiên bản từ `effectiveFrom`: phiên bản mới nhất đang mở được đóng ở ngày liền trước.
 * Phiên bản cũ đã dùng cho kỳ đã chốt giữ nguyên; khoảng từ `effectiveFrom` chạm kỳ đã chốt thì từ chối.
 */
export async function addPayPolicyVersion(
  db: PayDb,
  tenantId: string,
  actorId: string,
  policyId: string,
  body: CreateHrmPayPolicyVersionPayload,
): Promise<HrmPayPolicy> {
  const effectiveFrom = requireDate(body?.effectiveFrom, 'Ngày hiệu lực');
  await lockPayPolicies(db, tenantId);
  await lockPolicy(db, tenantId, policyId);
  const latest = (
    await db.query(
      'SELECT * FROM hrm_schema.pay_policy_versions WHERE tenant_id=$1 AND policy_id=$2 ORDER BY version_no DESC LIMIT 1 FOR UPDATE',
      [tenantId, policyId],
    )
  ).rows[0];
  const { items } = await itemDefs(db, tenantId);
  const lines = checkLines(body.lines, items, new Set(storedLines(latest?.lines).map((l) => l.payItemId)));
  if (latest && effectiveFrom <= isoDate(latest.effective_from))
    throw invalid(
      `Phiên bản mới phải có hiệu lực sau ngày bắt đầu của phiên bản ${latest.version_no} (${displayDate(latest.effective_from)})`,
    );
  await invalidatePayrollRange(db as PoolClient, tenantId, effectiveFrom, null);
  if (latest && (latest.effective_to === null || isoDate(latest.effective_to) >= effectiveFrom))
    await db.query(
      `UPDATE hrm_schema.pay_policy_versions SET effective_to=$3::date - 1,status='SUPERSEDED',updated_at=now() WHERE tenant_id=$1 AND id=$2`,
      [tenantId, latest.id, effectiveFrom],
    );
  const version = await db.query(
    `INSERT INTO hrm_schema.pay_policy_versions (tenant_id,policy_id,version_no,effective_from,lines,created_by)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [tenantId, policyId, Number(latest?.version_no ?? 0) + 1, effectiveFrom, JSON.stringify(lines), actorId],
  );
  await lifecycleAudit(db, tenantId, actorId, 'PAY_POLICY_VERSION_CREATED', version.rows[0].id, {
    after: { policyId, versionNo: Number(latest?.version_no ?? 0) + 1, effectiveFrom, lines },
    closedVersionId: latest?.id ?? null,
  });
  await db.query('UPDATE hrm_schema.pay_policies SET updated_at=now() WHERE tenant_id=$1 AND id=$2', [tenantId, policyId]);
  return getPayPolicy(db, tenantId, policyId);
}

/** Sửa dòng của phiên bản (giữ ngày hiệu lực). Khoảng của phiên bản chạm kỳ lương đã chốt thì từ chối. */
export async function updatePayPolicyVersion(
  db: PayDb,
  tenantId: string,
  actorId: string,
  policyId: string,
  versionId: string,
  body: UpdateHrmPayPolicyVersionPayload,
): Promise<HrmPayPolicy> {
  requireUuid(versionId, 'Phiên bản');
  await lockPayPolicies(db, tenantId);
  await lockPolicy(db, tenantId, policyId);
  const found = await db.query(
    'SELECT * FROM hrm_schema.pay_policy_versions WHERE tenant_id=$1 AND policy_id=$2 AND id=$3 FOR UPDATE',
    [tenantId, policyId, versionId],
  );
  const before = found.rows[0];
  if (!before) throw new NotFoundException('Không tìm thấy phiên bản chính sách');
  const { items } = await itemDefs(db, tenantId);
  const lines = checkLines(body?.lines, items, new Set(storedLines(before.lines).map((l) => l.payItemId)));
  try {
    await invalidatePayrollRange(db as PoolClient, tenantId, isoDate(before.effective_from), dateOrNull(before.effective_to));
  } catch (error) {
    if (error instanceof ConflictException)
      throw new ConflictException(
        'Phiên bản đã áp cho kỳ lương đã chốt; thêm phiên bản mới với ngày hiệu lực sau kỳ đó để giữ lịch sử',
      );
    throw error;
  }
  await db.query(
    'UPDATE hrm_schema.pay_policy_versions SET lines=$3,updated_at=now() WHERE tenant_id=$1 AND id=$2',
    [tenantId, versionId, JSON.stringify(lines)],
  );
  await lifecycleAudit(db, tenantId, actorId, 'PAY_POLICY_VERSION_UPDATED', versionId, {
    before: { lines: before.lines },
    after: { policyId, lines },
  });
  await db.query('UPDATE hrm_schema.pay_policies SET updated_at=now() WHERE tenant_id=$1 AND id=$2', [tenantId, policyId]);
  return getPayPolicy(db, tenantId, policyId);
}

// ---- Phân công ----

function scopeTypeOf(value: unknown): HrmPayPolicyScopeType {
  if (typeof value !== 'string' || !HRM_PAY_POLICY_SCOPE_TYPES.includes(value as HrmPayPolicyScopeType))
    throw invalid('Chọn đối tượng áp dụng: Toàn công ty, Nhóm, Phòng ban, Chức vụ hoặc Nhân viên');
  return value as HrmPayPolicyScopeType;
}

/** Đối tượng phải tồn tại: nhóm của tenant, đơn vị/chức vụ trên Core (chỉ đọc), nhân viên có hồ sơ HRM. */
async function assertScopeRef(db: PayDb, tenantId: string, scopeType: HrmPayPolicyScopeType, scopeRef: unknown) {
  if (scopeType === 'COMPANY') {
    if (scopeRef !== undefined && scopeRef !== null && scopeRef !== '')
      throw invalid('Toàn công ty không chọn đối tượng');
    return null;
  }
  const ref = requireUuid(scopeRef, HRM_PAY_POLICY_SCOPE_LABELS[scopeType]);
  const sql: Record<Exclude<HrmPayPolicyScopeType, 'COMPANY'>, string> = {
    GROUP: `SELECT 1 FROM hrm_schema.payroll_employee_groups WHERE tenant_id=$1 AND id=$2 AND status='ACTIVE'`,
    EMPLOYEE: `SELECT 1 FROM hrm_schema.employee_profiles WHERE tenant_id=$1 AND employee_id=$2`,
    POSITION: `SELECT 1 FROM core_schema.organization_nodes WHERE $1::uuid IS NOT NULL AND id=$2 AND category='position' AND deleted_at IS NULL`,
    UNIT: `SELECT 1 FROM core_schema.organization_nodes WHERE $1::uuid IS NOT NULL AND id=$2 AND category<>'position' AND deleted_at IS NULL`,
  };
  const found = await db.query(sql[scopeType], [tenantId, ref]);
  if (!found.rowCount) throw invalid(`Không tìm thấy ${HRM_PAY_POLICY_SCOPE_LABELS[scopeType].toLowerCase()} được chọn`);
  return ref;
}

/** Không cho hai phân công ACTIVE cùng đối tượng chồng ngày. */
async function assertNoOverlap(
  db: PayDb,
  tenantId: string,
  scopeType: HrmPayPolicyScopeType,
  scopeRef: string | null,
  from: string,
  to: string | null,
  exceptId: string | null,
) {
  const { rows } = await db.query(
    `${ASSIGNMENT_SELECT}
      WHERE a.tenant_id=$1 AND a.status='ACTIVE' AND a.scope_type=$2 AND a.scope_ref IS NOT DISTINCT FROM $3::uuid
        AND ($6::uuid IS NULL OR a.id<>$6::uuid)
        AND ($5::date IS NULL OR a.effective_from<=$5::date) AND (a.effective_to IS NULL OR a.effective_to>=$4::date)
      ORDER BY a.effective_from LIMIT 1`,
    [tenantId, scopeType, scopeRef, from, to, exceptId],
  );
  const clash = rows[0];
  if (clash)
    throw new ConflictException({
      code: 'HRM_PAY_POLICY_ASSIGNMENT_OVERLAP',
      message: `${clash.scope_label ?? HRM_PAY_POLICY_SCOPE_LABELS[scopeType]} đã có chính sách "${clash.policy_name}" áp dụng từ ${displayDate(clash.effective_from)}${until(dateOrNull(clash.effective_to))}; chọn khoảng ngày không chồng nhau hoặc kết thúc phân công đó trước`,
    });
}

async function activePolicy(db: PayDb, tenantId: string, policyId: unknown) {
  const id = requireUuid(policyId, 'Chính sách');
  const { rows } = await db.query('SELECT * FROM hrm_schema.pay_policies WHERE tenant_id=$1 AND id=$2', [tenantId, id]);
  if (!rows[0]) throw new NotFoundException('Không tìm thấy chính sách lương');
  if (rows[0].status !== 'ACTIVE') throw invalid('Chính sách đã ngừng dùng');
  return rows[0];
}

async function loadAssignment(db: PayDb, tenantId: string, id: string): Promise<HrmPayPolicyAssignment> {
  const { rows } = await db.query(`${ASSIGNMENT_SELECT} WHERE a.tenant_id=$1 AND a.id=$2`, [tenantId, id]);
  if (!rows[0]) throw new NotFoundException('Không tìm thấy phân công chính sách');
  return mapAssignment(rows[0]);
}

export async function createPayPolicyAssignment(
  db: PayDb,
  tenantId: string,
  actorId: string,
  body: CreateHrmPayPolicyAssignmentPayload,
): Promise<HrmPayPolicyAssignment> {
  const scopeType = scopeTypeOf(body?.scopeType);
  const from = requireDate(body.effectiveFrom, 'Ngày bắt đầu');
  const to = optionalDate(body.effectiveTo, 'Ngày kết thúc');
  assertRange(from, to);
  const note = optionalText(body.note, 'Ghi chú', 2000);
  await lockPayPolicies(db, tenantId);
  const policy = await activePolicy(db, tenantId, body.policyId);
  const scopeRef = await assertScopeRef(db, tenantId, scopeType, body.scopeRef);
  await assertNoOverlap(db, tenantId, scopeType, scopeRef, from, to, null);
  await invalidatePayrollRange(db as PoolClient, tenantId, from, to);
  const { rows } = await db.query(
    `INSERT INTO hrm_schema.pay_policy_assignments (tenant_id,policy_id,scope_type,scope_ref,effective_from,effective_to,note,created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [tenantId, policy.id, scopeType, scopeRef, from, to, note, actorId],
  );
  const assignment = await loadAssignment(db, tenantId, rows[0].id);
  await lifecycleAudit(db, tenantId, actorId, 'PAY_POLICY_ASSIGNED', assignment.id, {
    after: { ...assignment, name: `${assignment.policyName} · ${assignment.scopeLabel}` },
  });
  return assignment;
}

export async function updatePayPolicyAssignment(
  db: PayDb,
  tenantId: string,
  actorId: string,
  id: string,
  body: UpdateHrmPayPolicyAssignmentPayload,
): Promise<HrmPayPolicyAssignment> {
  requireUuid(id, 'Phân công');
  await lockPayPolicies(db, tenantId);
  const locked = await db.query(
    'SELECT id FROM hrm_schema.pay_policy_assignments WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
    [tenantId, id],
  );
  if (!locked.rowCount) throw new NotFoundException('Không tìm thấy phân công chính sách');
  const before = await loadAssignment(db, tenantId, id);
  if (before.status !== 'ACTIVE') throw new ConflictException('Phân công đã huỷ, không sửa được');
  const policyId = body?.policyId === undefined ? before.policyId : (await activePolicy(db, tenantId, body.policyId)).id;
  const from = body.effectiveFrom === undefined ? before.effectiveFrom : requireDate(body.effectiveFrom, 'Ngày bắt đầu');
  const to = body.effectiveTo === undefined ? before.effectiveTo : optionalDate(body.effectiveTo, 'Ngày kết thúc');
  assertRange(from, to);
  const note = body.note === undefined ? before.note : optionalText(body.note, 'Ghi chú', 2000);
  await assertNoOverlap(db, tenantId, before.scopeType, before.scopeRef, from, to, id);
  if (policyId !== before.policyId) {
    const all = span(before.effectiveFrom, before.effectiveTo, from, to);
    await invalidatePayrollRange(db as PoolClient, tenantId, all.from, all.to);
  } else {
    // Chỉ phần ngày thay đổi: đầu khoảng và cuối khoảng.
    if (from !== before.effectiveFrom)
      await invalidatePayrollRange(
        db as PoolClient,
        tenantId,
        from < before.effectiveFrom ? from : before.effectiveFrom,
        addDays(from < before.effectiveFrom ? before.effectiveFrom : from, -1),
      );
    if (to !== before.effectiveTo) {
      const earlier = to === null ? before.effectiveTo : before.effectiveTo === null ? to : to < before.effectiveTo ? to : before.effectiveTo;
      const later = to === null || before.effectiveTo === null ? null : to > before.effectiveTo ? to : before.effectiveTo;
      await invalidatePayrollRange(db as PoolClient, tenantId, addDays(earlier!, 1), later);
    }
  }
  await db.query(
    `UPDATE hrm_schema.pay_policy_assignments SET policy_id=$3,effective_from=$4,effective_to=$5,note=$6,updated_at=now()
      WHERE tenant_id=$1 AND id=$2`,
    [tenantId, id, policyId, from, to, note],
  );
  const after = await loadAssignment(db, tenantId, id);
  await lifecycleAudit(db, tenantId, actorId, 'PAY_POLICY_ASSIGNMENT_UPDATED', id, {
    before,
    after: { ...after, name: `${after.policyName} · ${after.scopeLabel}` },
  });
  return after;
}

export async function cancelPayPolicyAssignment(
  db: PayDb,
  tenantId: string,
  actorId: string,
  id: string,
  reason: unknown,
): Promise<HrmPayPolicyAssignment> {
  requireUuid(id, 'Phân công');
  const note = optionalText(reason, 'Lý do', 2000);
  await lockPayPolicies(db, tenantId);
  const locked = await db.query(
    'SELECT id FROM hrm_schema.pay_policy_assignments WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
    [tenantId, id],
  );
  if (!locked.rowCount) throw new NotFoundException('Không tìm thấy phân công chính sách');
  const before = await loadAssignment(db, tenantId, id);
  if (before.status !== 'ACTIVE') throw new ConflictException('Phân công đã huỷ trước đó');
  await invalidatePayrollRange(db as PoolClient, tenantId, before.effectiveFrom, before.effectiveTo);
  await db.query(
    `UPDATE hrm_schema.pay_policy_assignments SET status='CANCELLED',updated_at=now() WHERE tenant_id=$1 AND id=$2`,
    [tenantId, id],
  );
  const after = await loadAssignment(db, tenantId, id);
  await lifecycleAudit(db, tenantId, actorId, 'PAY_POLICY_ASSIGNMENT_CANCELLED', id, {
    before: { ...before, name: `${before.policyName} · ${before.scopeLabel}` },
    reason: note,
  });
  return after;
}

// ---- Nhóm nhân viên ----

async function lockGroup(db: PayDb, tenantId: string, groupId: string) {
  requireUuid(groupId, 'Nhóm nhân viên');
  const { rows } = await db.query(
    'SELECT * FROM hrm_schema.payroll_employee_groups WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
    [tenantId, groupId],
  );
  if (!rows[0]) throw new NotFoundException('Không tìm thấy nhóm nhân viên');
  return rows[0];
}

async function assertGroupNameFree(db: PayDb, tenantId: string, name: string, exceptId: string | null) {
  const { rowCount } = await db.query(
    `SELECT 1 FROM hrm_schema.payroll_employee_groups WHERE tenant_id=$1 AND lower(name)=lower($2) AND status='ACTIVE' AND ($3::uuid IS NULL OR id<>$3::uuid)`,
    [tenantId, name, exceptId],
  );
  if (rowCount) throw new ConflictException(`Đã có nhóm nhân viên tên "${name}"`);
}

export async function createPayrollEmployeeGroup(
  db: PayDb,
  tenantId: string,
  actorId: string,
  body: CreateHrmPayrollEmployeeGroupPayload,
): Promise<HrmPayrollEmployeeGroup> {
  const name = requireText(body?.name, 'Tên nhóm', 200);
  const description = optionalText(body.description, 'Mô tả', 2000);
  await lockPayPolicies(db, tenantId);
  await assertGroupNameFree(db, tenantId, name, null);
  const { rows } = await db.query(
    `INSERT INTO hrm_schema.payroll_employee_groups (tenant_id,name,description,created_by) VALUES ($1,$2,$3,$4) RETURNING id`,
    [tenantId, name, description, actorId],
  );
  await lifecycleAudit(db, tenantId, actorId, 'PAYROLL_GROUP_CREATED', rows[0].id, { after: { name, description } });
  return groupById(db, tenantId, rows[0].id);
}

async function groupById(db: PayDb, tenantId: string, id: string) {
  const group = (await listPayrollEmployeeGroups(db, tenantId)).find((g) => g.id === id);
  if (!group) throw new NotFoundException('Không tìm thấy nhóm nhân viên');
  return group;
}

export async function updatePayrollEmployeeGroup(
  db: PayDb,
  tenantId: string,
  actorId: string,
  id: string,
  body: UpdateHrmPayrollEmployeeGroupPayload,
): Promise<HrmPayrollEmployeeGroup> {
  await lockPayPolicies(db, tenantId);
  const before = await lockGroup(db, tenantId, id);
  const name = body?.name === undefined ? before.name : requireText(body.name, 'Tên nhóm', 200);
  const description = body.description === undefined ? before.description : optionalText(body.description, 'Mô tả', 2000);
  const status = optionalStatus(body.status) ?? before.status;
  if (status === 'ACTIVE') await assertGroupNameFree(db, tenantId, name, id);
  if (status === 'INACTIVE' && before.status !== 'INACTIVE') {
    const used = await db.query(
      `SELECT 1 FROM hrm_schema.pay_policy_assignments WHERE tenant_id=$1 AND scope_type='GROUP' AND scope_ref=$2 AND status='ACTIVE' LIMIT 1`,
      [tenantId, id],
    );
    if (used.rowCount) throw new ConflictException('Nhóm đang được áp chính sách lương; huỷ phân công trước khi ngừng dùng nhóm');
  }
  await db.query(
    'UPDATE hrm_schema.payroll_employee_groups SET name=$3,description=$4,status=$5,updated_at=now() WHERE tenant_id=$1 AND id=$2',
    [tenantId, id, name, description, status],
  );
  await lifecycleAudit(db, tenantId, actorId, 'PAYROLL_GROUP_UPDATED', id, {
    before: { name: before.name, description: before.description, status: before.status },
    after: { name, description, status },
  });
  return groupById(db, tenantId, id);
}

/** Đổi thành viên nhóm chỉ ảnh hưởng lương khi nhóm có phân công ACTIVE giao khoảng ngày đó. */
async function invalidateGroupRange(db: PayDb, tenantId: string, groupId: string, from: string, to: string | null) {
  const { rowCount } = await db.query(
    `SELECT 1 FROM hrm_schema.pay_policy_assignments
      WHERE tenant_id=$1 AND scope_type='GROUP' AND scope_ref=$2 AND status='ACTIVE'
        AND ($4::date IS NULL OR effective_from<=$4::date) AND (effective_to IS NULL OR effective_to>=$3::date) LIMIT 1`,
    [tenantId, groupId, from, to],
  );
  if (rowCount) await invalidatePayrollRange(db as PoolClient, tenantId, from, to);
}

async function assertMembershipFree(
  db: PayDb,
  tenantId: string,
  groupId: string,
  employeeId: string,
  from: string,
  to: string | null,
  exceptFrom: string | null,
) {
  const { rowCount } = await db.query(
    `SELECT 1 FROM hrm_schema.payroll_employee_group_members
      WHERE tenant_id=$1 AND group_id=$2 AND employee_id=$3 AND ($6::date IS NULL OR effective_from<>$6::date)
        AND ($5::date IS NULL OR effective_from<=$5::date) AND (effective_to IS NULL OR effective_to>=$4::date) LIMIT 1`,
    [tenantId, groupId, employeeId, from, to, exceptFrom],
  );
  if (rowCount) throw new ConflictException('Nhân viên đã là thành viên của nhóm trong khoảng ngày này');
}

export async function addPayrollEmployeeGroupMember(
  db: PayDb,
  tenantId: string,
  actorId: string,
  groupId: string,
  body: AddHrmPayrollEmployeeGroupMemberPayload,
): Promise<HrmPayrollEmployeeGroup> {
  const employeeId = requireUuid(body?.employeeId, 'Nhân viên');
  const from = requireDate(body.effectiveFrom, 'Ngày bắt đầu');
  const to = optionalDate(body.effectiveTo, 'Ngày kết thúc');
  assertRange(from, to);
  await lockPayPolicies(db, tenantId);
  const group = await lockGroup(db, tenantId, groupId);
  if (group.status !== 'ACTIVE') throw invalid('Nhóm đã ngừng dùng');
  const employee = await db.query('SELECT 1 FROM hrm_schema.employee_profiles WHERE tenant_id=$1 AND employee_id=$2', [
    tenantId,
    employeeId,
  ]);
  if (!employee.rowCount) throw new NotFoundException('Không tìm thấy nhân viên');
  await assertMembershipFree(db, tenantId, groupId, employeeId, from, to, null);
  await invalidateGroupRange(db, tenantId, groupId, from, to);
  await db.query(
    `INSERT INTO hrm_schema.payroll_employee_group_members (tenant_id,group_id,employee_id,effective_from,effective_to,created_by)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [tenantId, groupId, employeeId, from, to, actorId],
  );
  await lifecycleAudit(db, tenantId, actorId, 'PAYROLL_GROUP_MEMBER_ADDED', groupId, {
    after: { name: group.name, employeeId, effectiveFrom: from, effectiveTo: to },
  });
  return groupById(db, tenantId, groupId);
}

async function lockMember(db: PayDb, tenantId: string, groupId: string, employeeId: unknown, effectiveFrom: unknown) {
  const id = requireUuid(employeeId, 'Nhân viên');
  const from = requireDate(effectiveFrom, 'Ngày bắt đầu');
  const { rows } = await db.query(
    `SELECT * FROM hrm_schema.payroll_employee_group_members WHERE tenant_id=$1 AND group_id=$2 AND employee_id=$3 AND effective_from=$4 FOR UPDATE`,
    [tenantId, groupId, id, from],
  );
  if (!rows[0]) throw new NotFoundException('Không tìm thấy thành viên nhóm');
  return { employeeId: id, from, to: dateOrNull(rows[0].effective_to) };
}

export async function updatePayrollEmployeeGroupMember(
  db: PayDb,
  tenantId: string,
  actorId: string,
  groupId: string,
  body: UpdateHrmPayrollEmployeeGroupMemberPayload,
): Promise<HrmPayrollEmployeeGroup> {
  await lockPayPolicies(db, tenantId);
  const group = await lockGroup(db, tenantId, groupId);
  const member = await lockMember(db, tenantId, groupId, body?.employeeId, body?.effectiveFrom);
  const to = optionalDate(body.effectiveTo, 'Ngày kết thúc');
  assertRange(member.from, to);
  if (to !== member.to) {
    await assertMembershipFree(db, tenantId, groupId, member.employeeId, member.from, to, member.from);
    const earlier = to === null ? member.to! : member.to === null ? to : to < member.to ? to : member.to;
    const later = to === null || member.to === null ? null : to > member.to ? to : member.to;
    await invalidateGroupRange(db, tenantId, groupId, addDays(earlier, 1), later);
    await db.query(
      `UPDATE hrm_schema.payroll_employee_group_members SET effective_to=$5 WHERE tenant_id=$1 AND group_id=$2 AND employee_id=$3 AND effective_from=$4`,
      [tenantId, groupId, member.employeeId, member.from, to],
    );
  }
  await lifecycleAudit(db, tenantId, actorId, 'PAYROLL_GROUP_MEMBER_UPDATED', groupId, {
    before: { name: group.name, employeeId: member.employeeId, effectiveFrom: member.from, effectiveTo: member.to },
    after: { name: group.name, employeeId: member.employeeId, effectiveFrom: member.from, effectiveTo: to },
  });
  return groupById(db, tenantId, groupId);
}

export async function removePayrollEmployeeGroupMember(
  db: PayDb,
  tenantId: string,
  actorId: string,
  groupId: string,
  employeeId: unknown,
  effectiveFrom: unknown,
): Promise<HrmPayrollEmployeeGroup> {
  await lockPayPolicies(db, tenantId);
  const group = await lockGroup(db, tenantId, groupId);
  const member = await lockMember(db, tenantId, groupId, employeeId, effectiveFrom);
  await invalidateGroupRange(db, tenantId, groupId, member.from, member.to);
  await db.query(
    `DELETE FROM hrm_schema.payroll_employee_group_members WHERE tenant_id=$1 AND group_id=$2 AND employee_id=$3 AND effective_from=$4`,
    [tenantId, groupId, member.employeeId, member.from],
  );
  await lifecycleAudit(db, tenantId, actorId, 'PAYROLL_GROUP_MEMBER_REMOVED', groupId, {
    before: { name: group.name, employeeId: member.employeeId, effectiveFrom: member.from, effectiveTo: member.to },
  });
  return groupById(db, tenantId, groupId);
}

// ---- Tạo nhanh từ mẫu ----

const TEMPLATE_ITEMS: readonly {
  key: string;
  name: string;
  category: HrmPayItemCategory;
  taxable: boolean;
  insurable: boolean;
}[] = [
  { key: 'BASE_PAY', name: 'Lương theo công', category: 'EARNING', taxable: true, insurable: true },
  { key: 'LUNCH', name: 'Phụ cấp ăn trưa theo ngày công', category: 'ALLOWANCE', taxable: true, insurable: false },
  { key: 'DILIGENCE', name: 'Chuyên cần', category: 'ALLOWANCE', taxable: true, insurable: false },
  { key: 'OT_PAY', name: 'Tăng ca', category: 'OVERTIME', taxable: true, insurable: false },
  { key: 'SOCIAL_INSURANCE', name: 'BHXH, BHYT, BHTN (người lao động)', category: 'INSURANCE', taxable: false, insurable: false },
  { key: 'BHXH', name: 'BHXH (người lao động)', category: 'INSURANCE', taxable: false, insurable: false },
  { key: 'BHYT', name: 'BHYT (người lao động)', category: 'INSURANCE', taxable: false, insurable: false },
  { key: 'BHTN', name: 'BHTN (người lao động)', category: 'INSURANCE', taxable: false, insurable: false },
  { key: 'LATE_PENALTY', name: 'Phạt đi muộn', category: 'DEDUCTION', taxable: false, insurable: false },
  { key: 'MISSING_PUNCH_PENALTY', name: 'Phạt quên chấm công', category: 'DEDUCTION', taxable: false, insurable: false },
  { key: 'DECISION_BONUS', name: 'Khen thưởng (theo quyết định)', category: 'EARNING', taxable: true, insurable: false },
  { key: 'DECISION_PENALTY', name: 'Kỷ luật (theo quyết định)', category: 'DEDUCTION', taxable: false, insurable: false },
  { key: 'PIT', name: 'Thuế TNCN', category: 'TAX', taxable: false, insurable: false },
];

/**
 * Tạo khoản mẫu (dùng lại khoản đã có cùng `system_key`), một chính sách "Chính sách chung" và phân công Toàn công ty.
 * Số thuế, bảo hiểm, giảm trừ là tham số người dùng nhập, kiểm như mọi dòng chính sách; không coi là luật.
 */
export async function createPayPolicyFromTemplate(
  db: PayDb,
  tenantId: string,
  actorId: string,
  body: CreateHrmPayPolicyTemplatePayload,
): Promise<HrmPayPolicyTemplateResult> {
  const effectiveFrom = requireDate(body?.effectiveFrom, 'Ngày hiệu lực');
  const policyName = body.policyName === undefined ? 'Chính sách chung' : requireText(body.policyName, 'Tên chính sách', 200);
  await lockPayPolicies(db, tenantId);
  const existing = await listPayItems(db, tenantId);
  const insurance = (percent: number) => ({ percent, base: 'BASE_SALARY', cap: body.insuranceCap });
  const planned: { key: string; method: HrmPayPolicyLine['method']; params: Record<string, unknown> }[] = [
    { key: 'BASE_PAY', method: 'SALARY_PROFILE', params: { prorate: 'WORKED' } },
    ...(body.lunchPerWorkday > 0
      ? [{ key: 'LUNCH', method: 'PER_WORKDAY' as const, params: { amount: body.lunchPerWorkday, basis: body.mealBasis ?? 'WORKDAY_UNITS' } }]
      : []),
    ...(body.diligenceAmount > 0
      ? [
          {
            key: 'DILIGENCE',
            method: 'ATTENDANCE_RULE' as const,
            params: {
              amount: body.diligenceAmount,
              maxLateTimes: body.diligenceMaxLateTimes,
              maxUnpaidLeaveDays: body.diligenceMaxUnpaidLeaveDays,
            },
          },
        ]
      : []),
    { key: 'OT_PAY', method: 'OT_PAY', params: { hourly: 'FROM_SALARY', ...(body.otRates ? { rates: body.otRates } : {}) } },
    ...(body.latePenaltyTiers?.length
      ? [{ key: 'LATE_PENALTY', method: 'ATTENDANCE_PENALTY' as const, params: { basis: 'LATE_TIERED', tiers: body.latePenaltyTiers } }]
      : []),
    ...(body.missingPunchAmounts?.length
      ? [
          {
            key: 'MISSING_PUNCH_PENALTY',
            method: 'ATTENDANCE_PENALTY' as const,
            params: { basis: 'MISSING_PUNCH_TIERED', amounts: body.missingPunchAmounts },
          },
        ]
      : []),
    // Tiền thưởng / phạt của quyết định khen thưởng, kỷ luật "cộng vào kỳ lương" (0 khi trong kỳ không có quyết định).
    { key: 'DECISION_BONUS', method: 'FORMULA', params: { expression: 'BONUS_AMOUNT' } },
    { key: 'DECISION_PENALTY', method: 'FORMULA', params: { expression: 'PENALTY_AMOUNT' } },
    ...(body.insuranceSplit
      ? [
          { key: 'BHXH', method: 'INSURANCE' as const, params: insurance(body.insuranceSplit.social) },
          { key: 'BHYT', method: 'INSURANCE' as const, params: insurance(body.insuranceSplit.health) },
          { key: 'BHTN', method: 'INSURANCE' as const, params: insurance(body.insuranceSplit.unemployment) },
        ]
      : [{ key: 'SOCIAL_INSURANCE', method: 'INSURANCE' as const, params: insurance(body.insurancePercent) }]),
    {
      key: 'PIT',
      method: 'PIT_PROGRESSIVE',
      params: {
        personalDeduction: body.personalDeduction,
        dependentDeduction: body.dependentDeduction,
        brackets: body.brackets as unknown as Record<string, unknown>[],
        ...(body.otPremiumExempt ? { otPremiumExempt: true } : {}),
      },
    },
  ];
  const items: HrmPayItem[] = [];
  for (const plan of planned) {
    const template = TEMPLATE_ITEMS.find((t) => t.key === plan.key)!;
    const found = existing.find((item) => item.systemKey === template.key && item.status === 'ACTIVE');
    items.push(
      found ??
        (await createPayItem(
          db,
          tenantId,
          actorId,
          { name: template.name, category: template.category, taxable: template.taxable, insurable: template.insurable },
          template.key,
        )),
    );
  }
  const lines: HrmPayPolicyLine[] = planned.map((plan, index) => ({
    payItemId: items[index].id,
    method: plan.method,
    params: plan.params,
  }));
  const policy = await createPayPolicy(db, tenantId, actorId, {
    name: policyName,
    description: `Tạo nhanh từ mẫu. ${HRM_PAY_POLICY_TEMPLATE_LEGAL_NOTE}`,
    effectiveFrom,
    lines,
  });
  const assignment =
    body.assignCompany === false
      ? null
      : await createPayPolicyAssignment(db, tenantId, actorId, {
          policyId: policy.id,
          scopeType: 'COMPANY',
          effectiveFrom,
          note: 'Tạo nhanh từ mẫu',
        });
  await lifecycleAudit(db, tenantId, actorId, 'PAY_POLICY_TEMPLATE_CREATED', policy.id, {
    after: { name: policyName, itemIds: items.map((item) => item.id), assignmentId: assignment?.id ?? null },
  });
  return { policy: await getPayPolicy(db, tenantId, policy.id), items, assignment };
}

// ---- Xem thử ----

/**
 * Nạp mọi dữ liệu để gộp chính sách cho một nhân viên trong khoảng ngày: vị trí và đơn vị (Core, chỉ đọc), nhóm,
 * phân công ACTIVE của chính sách ACTIVE, phiên bản. GĐ4 dùng lại hàm này khi tính lương theo chính sách.
 */
export async function loadEmployeePayFacts(
  db: PayDb,
  tenantId: string,
  employeeId: string,
  from: string,
  to: string,
): Promise<{ facts: EmployeePayFacts; items: HrmPayItem[] }> {
  const positions = await db.query(
    `SELECT n.id, n.name, n.category, n.parent_id, a.is_primary,
            to_char(a.start_date,'YYYY-MM-DD') AS start_date, to_char(a.end_date,'YYYY-MM-DD') AS end_date
       FROM core_schema.employees ce
       JOIN core_schema.organization_node_assignments a
         ON (a.employee_id = ce.id OR a.user_id = ce.user_id) AND a.deleted_at IS NULL AND a.status = 'active'
       JOIN core_schema.organization_nodes n ON n.id = a.node_id AND n.deleted_at IS NULL
      WHERE ce.id = $1 AND (a.start_date IS NULL OR a.start_date <= $3::date) AND (a.end_date IS NULL OR a.end_date >= $2::date)
      ORDER BY a.is_primary DESC, a.created_at, a.id`,
    [employeeId, from, to],
  );
  const positionFacts = positions.rows.map((row) => ({
    nodeId: row.id as string,
    name: row.name as string,
    isPosition: row.category === 'position',
    parentId: (row.parent_id as string | null) ?? null,
    isPrimary: Boolean(row.is_primary),
    startDate: (row.start_date as string | null) ?? null,
    endDate: (row.end_date as string | null) ?? null,
  }));
  const startUnits = positionFacts.map((p) => (p.isPosition ? p.parentId : p.nodeId)).filter((id): id is string => Boolean(id));
  const units = startUnits.length
    ? await db.query(
        `WITH RECURSIVE up AS (
           SELECT id, parent_id, name, 0 AS depth FROM core_schema.organization_nodes WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL
           UNION ALL
           SELECT n.id, n.parent_id, n.name, up.depth + 1 FROM core_schema.organization_nodes n JOIN up ON n.id = up.parent_id
            WHERE n.deleted_at IS NULL AND up.depth < 30
         ) SELECT DISTINCT id, parent_id, name FROM up`,
        [startUnits],
      )
    : { rows: [] as Record<string, any>[] };
  const unitMap = new Map<string, OrgUnitFact>(
    units.rows.map((row) => [row.id, { id: row.id, parentId: row.parent_id ?? null, name: row.name }]),
  );
  const groups = await db.query(
    `SELECT m.group_id, to_char(m.effective_from,'YYYY-MM-DD') AS effective_from, to_char(m.effective_to,'YYYY-MM-DD') AS effective_to
       FROM hrm_schema.payroll_employee_group_members m
       JOIN hrm_schema.payroll_employee_groups g ON g.id = m.group_id AND g.tenant_id = m.tenant_id AND g.status = 'ACTIVE'
      WHERE m.tenant_id = $1 AND m.employee_id = $2 AND m.effective_from <= $4::date AND (m.effective_to IS NULL OR m.effective_to >= $3::date)`,
    [tenantId, employeeId, from, to],
  );
  const groupFacts = groups.rows.map((row) => ({
    groupId: row.group_id as string,
    effectiveFrom: row.effective_from as string,
    effectiveTo: (row.effective_to as string | null) ?? null,
  }));
  const positionIds = positionFacts.filter((p) => p.isPosition).map((p) => p.nodeId);
  const assignments = await db.query(
    `${ASSIGNMENT_SELECT}
      WHERE a.tenant_id = $1 AND a.status = 'ACTIVE' AND p.status = 'ACTIVE'
        AND a.effective_from <= $4::date AND (a.effective_to IS NULL OR a.effective_to >= $3::date)
        AND (a.scope_type = 'COMPANY'
          OR (a.scope_type = 'EMPLOYEE' AND a.scope_ref = $2::uuid)
          OR (a.scope_type = 'GROUP' AND a.scope_ref = ANY($5::uuid[]))
          OR (a.scope_type = 'UNIT' AND a.scope_ref = ANY($6::uuid[]))
          OR (a.scope_type = 'POSITION' AND a.scope_ref = ANY($7::uuid[])))`,
    [tenantId, employeeId, from, to, groupFacts.map((g) => g.groupId), [...unitMap.keys()], positionIds],
  );
  const policyIds = [...new Set(assignments.rows.map((row) => row.policy_id as string))];
  const versions = policyIds.length
    ? await db.query(
        `SELECT * FROM hrm_schema.pay_policy_versions
          WHERE tenant_id = $1 AND policy_id = ANY($2::uuid[]) AND effective_from <= $4::date AND (effective_to IS NULL OR effective_to >= $3::date)
          ORDER BY version_no`,
        [tenantId, policyIds, from, to],
      )
    : { rows: [] as Record<string, any>[] };
  const versionsOf = (policyId: string): PayPolicyVersionFacts[] =>
    versions.rows
      .filter((v) => v.policy_id === policyId)
      .map((v) => ({
        id: v.id,
        versionNo: Number(v.version_no),
        effectiveFrom: isoDate(v.effective_from),
        effectiveTo: dateOrNull(v.effective_to),
        lines: storedLines(v.lines),
      }));
  const candidates: PayAssignmentCandidate[] = assignments.rows.map((row) => {
    const a = mapAssignment(row);
    return {
      assignmentId: a.id,
      policyId: a.policyId,
      policyName: a.policyName,
      scopeType: a.scopeType,
      scopeRef: a.scopeRef,
      scopeLabel: a.scopeLabel,
      effectiveFrom: a.effectiveFrom,
      effectiveTo: a.effectiveTo,
      versions: versionsOf(a.policyId),
    };
  });
  return {
    facts: { employeeId, positions: positionFacts, units: unitMap, groups: groupFacts, assignments: candidates },
    items: await listPayItems(db, tenantId),
  };
}

export async function previewPayPolicy(
  db: PayDb,
  tenantId: string,
  employeeId: unknown,
  month: unknown,
): Promise<HrmPayPolicyPreview> {
  const id = requireUuid(employeeId, 'Nhân viên');
  if (typeof month !== 'string') throw invalid('Chọn tháng (YYYY-MM)');
  const { from, to } = asBadRequest(() => monthRange(month));
  const employee = (
    await db.query(
      'SELECT employee_code, full_name FROM hrm_schema.employee_directory WHERE tenant_id=$1 AND employee_id=$2',
      [tenantId, id],
    )
  ).rows[0];
  if (!employee) throw new NotFoundException('Không tìm thấy nhân viên');
  const { facts, items } = await loadEmployeePayFacts(db, tenantId, id, from, to);
  const defs = new Map(items.map((item) => [item.id, item]));
  const segments = resolveEmployeePaySegments(facts, from, to, defs);
  const toLine = (line: ResolvedPayLine): HrmPayPolicyPreviewLine => {
    const item = defs.get(line.payItemId);
    return {
      payItemId: line.payItemId,
      payItemName: item?.name ?? 'Khoản đã xoá',
      category: item?.category ?? 'EARNING',
      method: line.method,
      methodLabel: HRM_PAY_POLICY_METHOD_LABELS[line.method],
      params: line.params as HrmPayPolicyLine['params'],
      explanation: explainPayLine(line, defs),
      source: line.source,
    };
  };
  const order = (a: HrmPayPolicyPreviewLine, b: HrmPayPolicyPreviewLine) =>
    (defs.get(a.payItemId)?.sortOrder ?? 0) - (defs.get(b.payItemId)?.sortOrder ?? 0) || a.payItemName.localeCompare(b.payItemName);
  const warnings = new Set<string>();
  for (const segment of segments) {
    if (!segment.value.lines.length)
      warnings.add(
        `Từ ${displayDate(segment.from)} đến ${displayDate(segment.to)} nhân viên không có chính sách lương hiệu lực; bảng lương sẽ báo lỗi, không tự lấy số.`,
      );
    for (const conflict of segment.value.conflicts) warnings.add(conflict);
  }
  if (segments.length > 1)
    warnings.add('Chính sách, chức vụ hoặc đơn vị đổi trong tháng: mỗi đoạn ngày tính theo dòng của đoạn đó.');
  return {
    employeeId: id,
    employeeName: `${employee.employee_code} · ${employee.full_name}`,
    month,
    from,
    to,
    segments: segments.map((segment) => ({
      from: segment.from,
      to: segment.to,
      positionName: segment.value.positionName,
      unitName: segment.value.unitName,
      lines: segment.value.lines.map(toLine).sort(order),
      excluded: segment.value.excluded.map(toLine).sort(order),
    })),
    warnings: [...warnings],
  };
}

/**
 * Như `loadEmployeePayFacts` nhưng cho nhiều nhân viên trong MỘT ngày bằng một loạt truy vấn chung (không truy vấn theo từng
 * người). Dùng cho danh sách mức lương: gộp chính sách của ngày `date` cho mọi nhân viên bằng `candidatesOnDate`.
 */
export async function loadPayFactsForEmployees(
  db: PayDb,
  tenantId: string,
  employeeIds: readonly string[],
  date: string,
): Promise<{ facts: Map<string, EmployeePayFacts>; items: HrmPayItem[]; personalPolicyIds: ReadonlySet<string> }> {
  const items = await listPayItems(db, tenantId);
  const personal = await db.query('SELECT id FROM hrm_schema.pay_policies WHERE tenant_id=$1 AND description=$2', [
    tenantId,
    PERSONAL_POLICY_MARK,
  ]);
  const personalPolicyIds = new Set<string>(personal.rows.map((row) => row.id as string));
  const facts = new Map<string, EmployeePayFacts>();
  if (!employeeIds.length) return { facts, items, personalPolicyIds };
  const positions = await db.query(
    `SELECT ce.id AS employee_id, n.id, n.name, n.category, n.parent_id, a.is_primary,
            to_char(a.start_date,'YYYY-MM-DD') AS start_date, to_char(a.end_date,'YYYY-MM-DD') AS end_date
       FROM core_schema.employees ce
       JOIN core_schema.organization_node_assignments a
         ON (a.employee_id = ce.id OR a.user_id = ce.user_id) AND a.deleted_at IS NULL AND a.status = 'active'
       JOIN core_schema.organization_nodes n ON n.id = a.node_id AND n.deleted_at IS NULL
      WHERE ce.id = ANY($1::uuid[]) AND (a.start_date IS NULL OR a.start_date <= $2::date) AND (a.end_date IS NULL OR a.end_date >= $2::date)
      ORDER BY a.is_primary DESC, a.created_at, a.id`,
    [employeeIds, date],
  );
  const positionsBy = new Map<string, EmployeePayFacts['positions'][number][]>();
  for (const row of positions.rows) {
    const list = positionsBy.get(row.employee_id as string) ?? [];
    list.push({
      nodeId: row.id as string,
      name: row.name as string,
      isPosition: row.category === 'position',
      parentId: (row.parent_id as string | null) ?? null,
      isPrimary: Boolean(row.is_primary),
      startDate: (row.start_date as string | null) ?? null,
      endDate: (row.end_date as string | null) ?? null,
    });
    positionsBy.set(row.employee_id as string, list);
  }
  const startUnits = [
    ...new Set(
      [...positionsBy.values()].flat().map((p) => (p.isPosition ? p.parentId : p.nodeId)).filter((id): id is string => Boolean(id)),
    ),
  ];
  const units = startUnits.length
    ? await db.query(
        `WITH RECURSIVE up AS (
           SELECT id, parent_id, name, 0 AS depth FROM core_schema.organization_nodes WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL
           UNION ALL
           SELECT n.id, n.parent_id, n.name, up.depth + 1 FROM core_schema.organization_nodes n JOIN up ON n.id = up.parent_id
            WHERE n.deleted_at IS NULL AND up.depth < 30
         ) SELECT DISTINCT id, parent_id, name FROM up`,
        [startUnits],
      )
    : { rows: [] as Record<string, any>[] };
  const unitMap = new Map<string, OrgUnitFact>(
    units.rows.map((row) => [row.id, { id: row.id, parentId: row.parent_id ?? null, name: row.name }]),
  );
  const groups = await db.query(
    `SELECT m.employee_id, m.group_id, to_char(m.effective_from,'YYYY-MM-DD') AS effective_from, to_char(m.effective_to,'YYYY-MM-DD') AS effective_to
       FROM hrm_schema.payroll_employee_group_members m
       JOIN hrm_schema.payroll_employee_groups g ON g.id = m.group_id AND g.tenant_id = m.tenant_id AND g.status = 'ACTIVE'
      WHERE m.tenant_id = $1 AND m.employee_id = ANY($2::uuid[]) AND m.effective_from <= $3::date AND (m.effective_to IS NULL OR m.effective_to >= $3::date)`,
    [tenantId, employeeIds, date],
  );
  const groupsBy = new Map<string, EmployeePayFacts['groups'][number][]>();
  for (const row of groups.rows) {
    const list = groupsBy.get(row.employee_id as string) ?? [];
    list.push({
      groupId: row.group_id as string,
      effectiveFrom: row.effective_from as string,
      effectiveTo: (row.effective_to as string | null) ?? null,
    });
    groupsBy.set(row.employee_id as string, list);
  }
  const assignments = await db.query(
    `${ASSIGNMENT_SELECT}
      WHERE a.tenant_id = $1 AND a.status = 'ACTIVE' AND p.status = 'ACTIVE'
        AND a.effective_from <= $2::date AND (a.effective_to IS NULL OR a.effective_to >= $2::date)`,
    [tenantId, date],
  );
  const policyIds = [...new Set(assignments.rows.map((row) => row.policy_id as string))];
  const versions = policyIds.length
    ? await db.query(
        `SELECT * FROM hrm_schema.pay_policy_versions
          WHERE tenant_id = $1 AND policy_id = ANY($2::uuid[]) AND effective_from <= $3::date AND (effective_to IS NULL OR effective_to >= $3::date)
          ORDER BY version_no`,
        [tenantId, policyIds, date],
      )
    : { rows: [] as Record<string, any>[] };
  const versionsOf = (policyId: string): PayPolicyVersionFacts[] =>
    versions.rows
      .filter((v) => v.policy_id === policyId)
      .map((v) => ({
        id: v.id,
        versionNo: Number(v.version_no),
        effectiveFrom: isoDate(v.effective_from),
        effectiveTo: dateOrNull(v.effective_to),
        lines: storedLines(v.lines),
      }));
  const candidates: PayAssignmentCandidate[] = assignments.rows.map((row) => {
    const a = mapAssignment(row);
    return {
      assignmentId: a.id,
      policyId: a.policyId,
      policyName: a.policyName,
      scopeType: a.scopeType,
      scopeRef: a.scopeRef,
      scopeLabel: a.scopeLabel,
      effectiveFrom: a.effectiveFrom,
      effectiveTo: a.effectiveTo,
      versions: versionsOf(a.policyId),
    };
  });
  for (const id of employeeIds)
    facts.set(id, {
      employeeId: id,
      positions: positionsBy.get(id) ?? [],
      units: unitMap,
      groups: groupsBy.get(id) ?? [],
      assignments: candidates,
    });
  return { facts, items, personalPolicyIds };
}
