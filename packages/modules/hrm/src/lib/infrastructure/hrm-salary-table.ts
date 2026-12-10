import type {
  HrmPayItem,
  HrmPayPolicyLine,
  HrmSalaryColumnConfig,
  HrmSalaryColumnDef,
  HrmPayPolicyMethod,
  HrmSalaryOverviewAmount,
  HrmSalaryTableMeta,
  HrmSalaryTableRow,
  HrmSalaryType,
} from '@enterprise-platform/contracts-hrm';
import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { candidatesOnDate, resolvePayLines, type ResolvedPayLine } from '../domain/pay-policy.js';
import {
  PERSONAL_POLICY_MARK,
  buildSalaryAllowances,
  computeSalaryColumnValues,
  defaultSalaryColumns,
  evaluateSalaryFormula,
  insuranceBaseOf,
  validateSalaryColumns,
} from '../domain/salary-table.js';
import { lifecycleAudit } from './hrm-lifecycle.js';
import {
  addPayPolicyVersion,
  createPayPolicy,
  createPayPolicyAssignment,
  loadEmployeePayFacts,
  loadPayFactsForEmployees,
  updatePayPolicyVersion,
} from './hrm-pay-policies.js';
import { displayDate, isoDate } from './hrm-time.js';

type Db = Pick<PoolClient, 'query'> | Pool;

/** Số dòng tối đa một lần trả; vượt thì cắt và báo `truncated`. */
export const SALARY_TABLE_LIMIT = 2000;

export interface SalaryTableQuery {
  /** null: toàn công ty; danh sách: chỉ những nhân viên này. */
  readonly employeeIds: readonly string[] | null;
  readonly today: string;
}

const amountOf = (prefix: string, row: Record<string, unknown>): HrmSalaryOverviewAmount | null => {
  if (!row[`${prefix}_id`]) return null;
  return {
    profileId: String(row[`${prefix}_id`]),
    baseSalary: Number(row[`${prefix}_base_salary`]),
    salaryType: row[`${prefix}_salary_type`] as HrmSalaryType,
    currency: String(row[`${prefix}_currency`] || 'VND'),
    effectiveFrom: isoDate(row[`${prefix}_effective_from`]),
    effectiveTo: row[`${prefix}_effective_to`] ? isoDate(row[`${prefix}_effective_to`]) : null,
  };
};

const pick = (alias: string, where: string, order: string) => `LEFT JOIN LATERAL (
        SELECT p.id, p.base_salary, p.salary_type, p.currency, p.effective_from, p.effective_to
          FROM hrm_schema.employee_salary_profiles p
         WHERE p.tenant_id = d.tenant_id AND p.employee_id = d.employee_id AND ${where}
         ORDER BY ${order} LIMIT 1
      ) ${alias} ON true`;

// ---- Mẫu cột (lưu theo tenant ở hrm_schema.policies loại GENERAL + policy_versions, mỗi lần lưu là một phiên bản) ----

const COLUMN_POLICY_CODE = 'SALARY_TABLE_COLUMNS';

/** Mẫu cột hiện hành; chưa lưu lần nào thì sinh mặc định từ các khoản phụ cấp đang dùng. */
export async function loadSalaryColumnConfig(
  db: Db,
  tenantId: string,
  items: readonly HrmPayItem[],
): Promise<HrmSalaryColumnConfig> {
  const { rows } = await db.query(
    `SELECT v.version_no, v.config_json, v.created_at
       FROM hrm_schema.policy_versions v JOIN hrm_schema.policies p ON p.id = v.policy_id
      WHERE p.tenant_id=$1 AND p.code=$2 AND v.status='ACTIVE'
      ORDER BY v.version_no DESC LIMIT 1`,
    [tenantId, COLUMN_POLICY_CODE],
  );
  const saved = rows[0] as { version_no: number; config_json: { columns?: HrmSalaryColumnDef[] }; created_at: string | Date } | undefined;
  if (saved && Array.isArray(saved.config_json?.columns) && saved.config_json.columns.length)
    return {
      version: Number(saved.version_no),
      isDefault: false,
      updatedAt: new Date(saved.created_at).toISOString(),
      columns: saved.config_json.columns,
    };
  return {
    version: 0,
    isDefault: true,
    updatedAt: null,
    columns: defaultSalaryColumns(items.filter((item) => item.status === 'ACTIVE' && item.category === 'ALLOWANCE')),
  };
}

/** Lưu mẫu cột thành phiên bản mới (phiên bản trước chuyển SUPERSEDED), ghi nhật ký. Chạy trong transaction của bên gọi. */
export async function saveSalaryColumnConfig(
  db: PoolClient,
  tenantId: string,
  actorId: string,
  input: unknown,
  items: readonly HrmPayItem[],
): Promise<HrmSalaryColumnConfig> {
  let columns: HrmSalaryColumnDef[];
  try {
    columns = validateSalaryColumns(input, new Map(items.map((item) => [item.id, item])));
  } catch (error) {
    throw new BadRequestException({ code: 'HRM_INVALID_INPUT', message: error instanceof Error ? error.message : 'Mẫu cột không hợp lệ' });
  }
  const policy = await db.query(
    `INSERT INTO hrm_schema.policies (tenant_id, code, name, policy_type, created_by)
     VALUES ($1,$2,'Mẫu cột bảng mức lương','GENERAL',$3)
     ON CONFLICT (tenant_id, code) DO UPDATE SET updated_at=now() RETURNING id`,
    [tenantId, COLUMN_POLICY_CODE, actorId],
  );
  const policyId = policy.rows[0].id as string;
  const latest = await db.query(
    'SELECT coalesce(max(version_no),0)::int AS n FROM hrm_schema.policy_versions WHERE policy_id=$1',
    [policyId],
  );
  const version = Number(latest.rows[0].n) + 1;
  await db.query(`UPDATE hrm_schema.policy_versions SET status='SUPERSEDED' WHERE policy_id=$1 AND status='ACTIVE'`, [policyId]);
  await db.query(
    `INSERT INTO hrm_schema.policy_versions (policy_id, version_no, effective_from, config_json, status, created_by)
     VALUES ($1,$2,CURRENT_DATE,$3::jsonb,'ACTIVE',$4)`,
    [policyId, version, JSON.stringify({ columns }), actorId],
  );
  await lifecycleAudit(db, tenantId, actorId, 'SALARY_TABLE_COLUMNS_SAVED', policyId, { after: { version, columns } });
  return { version, isDefault: false, updatedAt: new Date().toISOString(), columns };
}

/** Thử một công thức với số mẫu bằng đúng engine dùng để tính cột. */
export function testSalaryFormula(
  formula: unknown,
  variables: unknown,
): { value: number | null; error: string | null } {
  if (typeof formula !== 'string' || !formula.trim()) return { value: null, error: 'Nhập công thức.' };
  const vars = variables && typeof variables === 'object' && !Array.isArray(variables) ? (variables as Record<string, unknown>) : {};
  try {
    return {
      value: evaluateSalaryFormula(formula, (name) => {
        const v = vars[name];
        if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`Chưa có số mẫu cho từ khoá "${name}".`);
        return v;
      }),
      error: null,
    };
  } catch (error) {
    return { value: null, error: error instanceof Error ? error.message : 'Công thức không hợp lệ' };
  }
}

/**
 * Bảng "Mức lương nhân viên": mỗi nhân viên một dòng với mức lương hôm nay, thay đổi sắp tới, phụ cấp đang áp (gộp chính sách
 * theo thứ tự ưu tiên của engine chính sách lương), cơ sở đóng bảo hiểm, số người phụ thuộc. Tất cả trong phạm vi quyền xem.
 */
export async function listSalaryTable(
  db: Db,
  tenantId: string,
  query: SalaryTableQuery,
): Promise<{ rows: HrmSalaryTableRow[]; meta: Omit<HrmSalaryTableMeta, 'scope'> }> {
  const scope = query.employeeIds ? [...query.employeeIds] : null;
  const { rows } = await db.query(
    `SELECT d.employee_id, d.employee_code, d.full_name, d.department_id, d.department_name, d.position_name,
            d.employment_status,
            cur.id AS cur_id, cur.base_salary AS cur_base_salary, cur.salary_type AS cur_salary_type,
            cur.currency AS cur_currency, cur.effective_from AS cur_effective_from, cur.effective_to AS cur_effective_to,
            nxt.id AS nxt_id, nxt.base_salary AS nxt_base_salary, nxt.salary_type AS nxt_salary_type,
            nxt.currency AS nxt_currency, nxt.effective_from AS nxt_effective_from, nxt.effective_to AS nxt_effective_to,
            (SELECT max(p.created_at) FROM hrm_schema.employee_salary_profiles p
              WHERE p.tenant_id = d.tenant_id AND p.employee_id = d.employee_id AND p.status <> 'CANCELLED') AS last_changed_at,
            (SELECT count(*)::int FROM hrm_schema.employee_dependents x
              WHERE x.tenant_id = d.tenant_id AND x.employee_id = d.employee_id
                AND x.effective_from <= $3::date AND (x.effective_to IS NULL OR x.effective_to >= $3::date)) AS dependent_count
       FROM hrm_schema.employee_directory d
       ${pick(
         'cur',
         `p.status <> 'CANCELLED' AND p.effective_from <= $3::date AND (p.effective_to IS NULL OR p.effective_to >= $3::date)`,
         'p.effective_from DESC, p.created_at DESC',
       )}
       ${pick('nxt', `p.status <> 'CANCELLED' AND p.effective_from > $3::date`, 'p.effective_from ASC, p.created_at DESC')}
      WHERE d.tenant_id=$1 AND d.deleted_at IS NULL AND ($2::uuid[] IS NULL OR d.employee_id = ANY($2::uuid[]))
      ORDER BY d.full_name ASC, d.employee_id ASC
      LIMIT $4`,
    [tenantId, scope, query.today, SALARY_TABLE_LIMIT + 1],
  );
  const list = (rows as Record<string, unknown>[]).slice(0, SALARY_TABLE_LIMIT);
  const ids = list.map((row) => String(row.employee_id));
  const { facts, items, personalPolicyIds } = await loadPayFactsForEmployees(db as PoolClient, tenantId, ids, query.today);
  const categories = new Map(items.map((item) => [item.id, item.category]));
  const defs = new Map(items.map((item) => [item.id, item]));
  const used = new Set<string>();
  const config = await loadSalaryColumnConfig(db, tenantId, items);
  let policyMode = false;
  const out: HrmSalaryTableRow[] = list.map((row) => {
    const id = String(row.employee_id);
    const current = amountOf('cur', row);
    const base = current ? current.baseSalary : null;
    const own = facts.get(id);
    let lines: readonly ResolvedPayLine[] = [];
    let ownLocked = false;
    if (own) {
      lines = resolvePayLines(candidatesOnDate(own, query.today).levels, query.today, defs).lines;
      if (own.assignments.some((a) => !personalPolicyIds.has(a.policyId))) policyMode = true;
      ownLocked = own.assignments.some(
        (a) => a.scopeType === 'EMPLOYEE' && a.scopeRef === id && !personalPolicyIds.has(a.policyId),
      );
    }
    const { allowances, fixedTotal } = buildSalaryAllowances(lines, categories, base, personalPolicyIds);
    for (const a of allowances) used.add(a.payItemId);
    const changed = row.last_changed_at;
    const dependentCount = Number(row.dependent_count ?? 0);
    const insuranceBase = insuranceBaseOf(lines, base);
    const computed = computeSalaryColumnValues(config.columns, {
      base,
      fixedAllowanceTotal: fixedTotal,
      insuranceBase,
      dependentCount,
      allowances,
    });
    return {
      employeeId: id,
      employeeCode: (row.employee_code as string | null) ?? null,
      fullName: String(row.full_name ?? ''),
      departmentId: (row.department_id as string | null) ?? null,
      departmentName: (row.department_name as string | null) ?? null,
      positionName: (row.position_name as string | null) ?? null,
      employmentStatus: (row.employment_status as string | null) ?? null,
      current,
      upcoming: amountOf('nxt', row),
      allowances,
      fixedAllowanceTotal: fixedTotal,
      insuranceBase,
      dependentCount,
      lastChangedAt: changed ? new Date(changed as string | Date).toISOString() : null,
      ownLocked,
      values: computed.values,
      ...(Object.keys(computed.errors).length ? { valueErrors: computed.errors } : {}),
    };
  });
  const allowanceItems = items
    .filter((item) => (item.status === 'ACTIVE' && item.category === 'ALLOWANCE') || used.has(item.id))
    .map((item) => ({ id: item.id, name: item.name }));
  const units = new Map<string, string>();
  for (const row of out) if (row.departmentId) units.set(row.departmentId, row.departmentName ?? 'Chưa đặt tên');
  return {
    rows: out,
    meta: {
      total: out.length,
      truncated: (rows as unknown[]).length > SALARY_TABLE_LIMIT,
      asOf: query.today,
      units: [...units].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'vi')),
      allowanceItems,
      policyMode,
      columns: config,
    },
  };
}

// ---- Ghi: nhập phụ cấp ngay trong bảng ----

const AMOUNT_METHODS: readonly HrmPayPolicyMethod[] = ['FIXED_MONTHLY', 'PER_WORKDAY', 'PER_HOUR', 'KPI', 'ATTENDANCE_RULE'];
const MAX_MONEY = 9_000_000_000_000;

const fail = (message: string) => new ConflictException({ code: 'HRM_SALARY_TABLE_CONFLICT', message });

/** Dòng mới của một khoản khi nhập số `amount`: giữ cách tính hiện có (theo công, theo giờ...), chỉ thay số tiền. */
export function lineWithAmount(
  payItemId: string,
  amount: number,
  existing: Pick<HrmPayPolicyLine, 'method' | 'params'> | undefined,
): HrmPayPolicyLine {
  if (existing && AMOUNT_METHODS.includes(existing.method))
    return { payItemId, method: existing.method, params: { ...(existing.params as Record<string, unknown>), amount } };
  return { payItemId, method: 'FIXED_MONTHLY', params: { amount, prorate: 'NONE' } };
}

/** Áp các thay đổi phụ cấp của MỘT nhân viên (trong transaction của bên gọi). Trả kết quả theo từng khoản. */
export async function applySalaryTableAllowances(
  db: PoolClient,
  tenantId: string,
  actorId: string,
  employeeId: string,
  changes: readonly { payItemId: string; amount: number | null }[],
  effectiveFrom: string,
): Promise<Map<string, 'SAVED' | 'UNCHANGED'>> {
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`hrm-pay-policy:${tenantId}`]);
  const result = new Map<string, 'SAVED' | 'UNCHANGED'>();
  const personal = await db.query('SELECT id FROM hrm_schema.pay_policies WHERE tenant_id=$1 AND description=$2', [
    tenantId,
    PERSONAL_POLICY_MARK,
  ]);
  const personalIds = new Set<string>(personal.rows.map((r) => r.id as string));
  // Công ty đã dùng chính sách lương: số nhập là một dòng chính sách cấp Nhân viên. Chưa dùng (công thức cũ): vẫn lưu cùng cách, nhưng
  // phân công cá nhân KHÔNG bật chế độ chính sách (xem payrollPolicyModeEnabled) và bảng lương cộng riêng phần phụ cấp của người này.
  const anyStandard = await db.query(
    `SELECT 1 FROM hrm_schema.pay_policy_assignments a JOIN hrm_schema.pay_policies p ON p.id=a.policy_id AND p.tenant_id=a.tenant_id
      WHERE a.tenant_id=$1 AND a.status='ACTIVE' AND p.description IS DISTINCT FROM $2 LIMIT 1`,
    [tenantId, PERSONAL_POLICY_MARK],
  );
  const policyMode = Boolean(anyStandard.rowCount);
  const { facts, items } = await loadEmployeePayFacts(db, tenantId, employeeId, effectiveFrom, effectiveFrom);
  const itemById = new Map(items.map((item) => [item.id, item]));
  for (const change of changes) {
    const item = itemById.get(change.payItemId);
    if (!item || (item.category !== 'ALLOWANCE' && item.category !== 'EARNING'))
      throw new BadRequestException({ code: 'HRM_INVALID_INPUT', message: 'Khoản phụ cấp không hợp lệ.' });
    if (change.amount !== null && (!Number.isFinite(change.amount) || change.amount < 0 || change.amount > MAX_MONEY))
      throw new BadRequestException({ code: 'HRM_INVALID_INPUT', message: `Số tiền "${item.name}" không hợp lệ.` });
  }
  // Chính sách chung (không tính phần nhập riêng) phải có dòng cho nhân viên: không thì phần nhập riêng thành chính sách duy nhất.
  const shared = { ...facts, assignments: facts.assignments.filter((a) => !personalIds.has(a.policyId)) };
  const sharedLines = resolvePayLines(candidatesOnDate(shared, effectiveFrom).levels, effectiveFrom).lines;
  if (policyMode && !sharedLines.length)
    throw fail('Nhân viên chưa có chính sách lương nào áp dụng nên chưa nhập phụ cấp được.');
  const foreign = shared.assignments.some(
    (a) => a.scopeType === 'EMPLOYEE' && a.scopeRef === employeeId && (a.effectiveTo === null || a.effectiveTo >= effectiveFrom),
  );
  const own = (
    await db.query(
      `SELECT a.id, a.policy_id, a.effective_from, a.effective_to, p.description
         FROM hrm_schema.pay_policy_assignments a JOIN hrm_schema.pay_policies p ON p.id=a.policy_id AND p.tenant_id=a.tenant_id
        WHERE a.tenant_id=$1 AND a.scope_type='EMPLOYEE' AND a.scope_ref=$2 AND a.status='ACTIVE' AND p.status='ACTIVE'
          AND (a.effective_to IS NULL OR a.effective_to >= $3::date)
        ORDER BY a.effective_from DESC`,
      [tenantId, employeeId, effectiveFrom],
    )
  ).rows as { id: string; policy_id: string; description: string | null }[];
  if (foreign || own.some((a) => a.description !== PERSONAL_POLICY_MARK))
    throw fail('Nhân viên này có ngoại lệ riêng ở mục chính sách lương nâng cao; chỉnh ở đó.');
  const personalAssignment = own[0];
  let latest: { id: string; version_no: number; effective_from: string; lines: HrmPayPolicyLine[] } | undefined;
  if (personalAssignment) {
    const v = (
      await db.query(
        'SELECT id, version_no, effective_from, lines FROM hrm_schema.pay_policy_versions WHERE tenant_id=$1 AND policy_id=$2 ORDER BY version_no DESC LIMIT 1',
        [tenantId, personalAssignment.policy_id],
      )
    ).rows[0];
    if (v) latest = { id: v.id, version_no: Number(v.version_no), effective_from: isoDate(v.effective_from), lines: Array.isArray(v.lines) ? v.lines : [] };
  }
  const before = latest?.lines ?? [];
  const lines = before.map((l) => ({ ...l }));
  for (const change of changes) {
    const index = lines.findIndex((l) => l.payItemId === change.payItemId);
    if (change.amount === null) {
      if (index >= 0) lines.splice(index, 1);
      continue;
    }
    const fromShared = sharedLines.find((l) => l.payItemId === change.payItemId);
    const next = lineWithAmount(change.payItemId, Math.round(change.amount), index >= 0 ? lines[index] : fromShared);
    if (index >= 0) lines[index] = next;
    else lines.push(next);
  }
  const key = (list: readonly HrmPayPolicyLine[]) =>
    JSON.stringify([...list].sort((a, b) => a.payItemId.localeCompare(b.payItemId)));
  const changed = key(before) !== key(lines);
  for (const change of changes) {
    const was = before.find((l) => l.payItemId === change.payItemId);
    const now = lines.find((l) => l.payItemId === change.payItemId);
    result.set(change.payItemId, JSON.stringify(was) === JSON.stringify(now) ? 'UNCHANGED' : 'SAVED');
  }
  if (!changed) return result;
  if (!personalAssignment || !latest) {
    const code = (
      await db.query('SELECT employee_code FROM hrm_schema.employee_directory WHERE tenant_id=$1 AND employee_id=$2', [tenantId, employeeId])
    ).rows[0]?.employee_code;
    const policy = await createPayPolicy(db, tenantId, actorId, {
      name: `Nhập trong bảng lương · ${code ?? employeeId}`,
      description: PERSONAL_POLICY_MARK,
      effectiveFrom,
      lines,
    });
    await createPayPolicyAssignment(db, tenantId, actorId, {
      policyId: policy.id,
      scopeType: 'EMPLOYEE',
      scopeRef: employeeId,
      effectiveFrom,
      note: 'Nhập trong bảng Mức lương nhân viên',
    });
    return result;
  }
  if (effectiveFrom < latest.effective_from)
    throw fail(`Đã có thay đổi từ ngày ${displayDate(latest.effective_from)}; chọn ngày áp dụng từ ngày đó trở đi.`);
  if (effectiveFrom === latest.effective_from)
    await updatePayPolicyVersion(db, tenantId, actorId, personalAssignment.policy_id, latest.id, { lines });
  else await addPayPolicyVersion(db, tenantId, actorId, personalAssignment.policy_id, { effectiveFrom, lines });
  return result;
}
