/**
 * Số nhập theo THÁNG cho khoản lương của chính sách (%KPI, số tiền thực tế): bảng `payroll_variable_inputs` (hrm 0103).
 *
 * - Tháng của kỳ lương là tháng của ngày cuối kỳ (`payroll_periods.to_date`).
 * - Nhập được cả trước khi lập bảng lương. Sửa bị chặn khi tháng đã có lần lương chốt (`assertMonthInputsEditable`,
 *   một chỗ duy nhất), trừ khi kỳ của tháng đang có lần điều chỉnh sau chốt chưa chốt (`openAdjustment`, GĐ5).
 * - Sửa thì các lần tính chưa chốt của tháng về DRAFT (phải tính lại). Lần đã chốt giữ số đã dùng trong
 *   `payroll_employee_totals.input_snapshot`.
 */
import type {
  HrmEmployeeVariableInput,
  HrmPayrollVariableInputCell,
  HrmPayrollVariableInputItem,
  HrmPayrollVariableInputKind,
  HrmPayrollVariableInputRow,
  HrmPayrollVariableInputSheet,
  HrmPayrollVariableInputsSaveResult,
} from '@enterprise-platform/contracts-hrm';
import { BadRequestException, ConflictException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { compilePayPolicy, type PayVariableInput } from '../domain/pay-policy-compiler.js';
import { monthRange, resolveEmployeePaySegments, type EmployeePaySegmentValue, type PaySegment } from '../domain/pay-policy.js';
import { lifecycleAudit } from './hrm-lifecycle.js';
import { loadEmployeePayFacts, type PayDb } from './hrm-pay-policies.js';
import { hasOpenAdjustmentRun } from './hrm-payroll-adjustment-state.js';
import { requireUuid } from './hrm-validation.js';

const MAX_ROWS = 5000;
const MAX_VALUE = 9_000_000_000_000;

export const invalidInput = (message: string) =>
  new BadRequestException({ statusCode: 400, code: 'HRM_INVALID_INPUT', message });

/** Tháng `YYYY-MM` hợp lệ, trả về ngày đầu/cuối tháng. */
export function requireMonth(value: unknown): { month: string; from: string; to: string } {
  if (typeof value !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value))
    throw invalidInput('Tháng không hợp lệ (định dạng YYYY-MM)');
  return { month: value, ...monthRange(value) };
}

/** Tháng của kỳ lương: tháng của ngày cuối kỳ. */
export const PAYROLL_PERIOD_MONTH_SQL = `to_char(p.to_date,'YYYY-MM')`;

export interface PayrollMonthState {
  readonly month: string;
  readonly periodIds: readonly string[];
  /** Có lần lương (thường) đã chốt trong tháng. */
  readonly finalizedRegular: boolean;
  /**
   * Có lần điều chỉnh sau chốt chưa chốt (run_kind = 'ADJUSTMENT', chưa FINALIZED/CANCELLED) ở một kỳ của tháng
   * (`hasOpenAdjustmentRun` theo từng kỳ). Khi đó `assertMonthInputsEditable` cho sửa lại số nhập của tháng đã chốt.
   */
  readonly openAdjustment: boolean;
  /** Lần tính chưa chốt, chưa huỷ của tháng (sẽ về DRAFT khi số nhập đổi). */
  readonly openRunIds: readonly string[];
}

/** Trạng thái chốt lương của các tháng. `lock`: khoá kỳ và lần tính (FOR UPDATE) để không chạy đua với bước chốt. */
export async function payrollMonthStates(
  db: PayDb,
  tenantId: string,
  months: readonly string[],
  lock = false,
): Promise<Map<string, PayrollMonthState>> {
  const unique = [...new Set(months)];
  const periods = unique.length
    ? await db.query(
        `SELECT p.id, ${PAYROLL_PERIOD_MONTH_SQL} AS month FROM hrm_schema.payroll_periods p
          WHERE p.tenant_id=$1 AND ${PAYROLL_PERIOD_MONTH_SQL} = ANY($2::text[]) ORDER BY p.id${lock ? ' FOR UPDATE' : ''}`,
        [tenantId, unique],
      )
    : { rows: [] as Record<string, any>[] };
  const periodIds = periods.rows.map((row) => row.id as string);
  const runs = periodIds.length
    ? await db.query(
        `SELECT id, payroll_period_id, status FROM hrm_schema.payroll_runs
          WHERE tenant_id=$1 AND payroll_period_id = ANY($2::uuid[]) ORDER BY id${lock ? ' FOR UPDATE' : ''}`,
        [tenantId, periodIds],
      )
    : { rows: [] as Record<string, any>[] };
  const monthOfPeriod = new Map(periods.rows.map((row) => [row.id as string, row.month as string]));
  const states = new Map<string, PayrollMonthState>();
  for (const month of unique) {
    const ids = periods.rows.filter((row) => row.month === month).map((row) => row.id as string);
    const monthRuns = runs.rows.filter((run) => monthOfPeriod.get(run.payroll_period_id) === month);
    states.set(month, {
      month,
      periodIds: ids,
      finalizedRegular: monthRuns.some((run) => run.status === 'FINALIZED'),
      openAdjustment: monthRuns.some((run) => run.status === 'FINALIZED') && (await anyOpenAdjustment(db, tenantId, ids)),
      openRunIds: monthRuns.filter((run) => !['FINALIZED', 'CANCELLED'].includes(run.status)).map((run) => run.id),
    });
  }
  return states;
}

/** Một trong các kỳ có lần điều chỉnh chưa chốt (cùng quy tắc với bước mở điều chỉnh của GĐ5). */
async function anyOpenAdjustment(db: PayDb, tenantId: string, periodIds: readonly string[]): Promise<boolean> {
  for (const periodId of periodIds) if (await hasOpenAdjustmentRun(db, tenantId, periodId)) return true;
  return false;
}

const lockedMessage = (month: string) =>
  `Tháng ${month.slice(5, 7)}/${month.slice(0, 4)} đã chốt lương; số nhập đã dùng được giữ nguyên. Muốn sửa cần mở lần điều chỉnh sau chốt.`;

/** Lý do không sửa được số nhập của tháng, hoặc null nếu sửa được. */
export function monthInputsLockReason(state: PayrollMonthState | undefined): string | null {
  return state && state.finalizedRegular && !state.openAdjustment ? lockedMessage(state.month) : null;
}

/**
 * Chặn sửa số nhập của tháng đã chốt lương (409), trừ khi đang có lần điều chỉnh chưa chốt (GĐ5).
 * Khoá kỳ lương của tháng trong transaction hiện tại; trả về trạng thái để đưa lần tính chưa chốt về DRAFT.
 */
export async function assertMonthInputsEditable(db: PayDb, tenantId: string, month: string): Promise<PayrollMonthState> {
  const state = (await payrollMonthStates(db, tenantId, [month], true)).get(month)!;
  const reason = monthInputsLockReason(state);
  if (reason) throw new ConflictException({ statusCode: 409, code: 'HRM_PAYROLL_MONTH_FINALIZED', message: reason });
  return state;
}

/** Đưa các lần tính chưa chốt của tháng về DRAFT (đầu vào đổi thì phải tính lại). Trả về số lần bị đưa về. */
export async function invalidateMonthPayrollRuns(db: PayDb, tenantId: string, state: PayrollMonthState): Promise<number> {
  if (!state.openRunIds.length) return 0;
  const res = await db.query(
    `UPDATE hrm_schema.payroll_runs SET status='DRAFT',calculated_at=NULL,updated_at=GREATEST(clock_timestamp(),updated_at+interval '1 millisecond')
      WHERE tenant_id=$1 AND id = ANY($2::uuid[]) AND status NOT IN ('DRAFT','FINALIZED','CANCELLED')`,
    [tenantId, state.openRunIds],
  );
  return res.rowCount ?? 0;
}

export interface StoredVariableInput {
  readonly value: number;
  readonly note: string | null;
  readonly updatedAt: string;
}

/** Số đã nhập của tháng: nhân viên → khoản → số. */
export async function loadMonthVariableInputs(
  db: PayDb,
  tenantId: string,
  month: string,
  employeeIds?: readonly string[],
): Promise<Map<string, Map<string, StoredVariableInput>>> {
  const res = await db.query(
    `SELECT employee_id, pay_item_id, value, note, updated_at FROM hrm_schema.payroll_variable_inputs
      WHERE tenant_id=$1 AND month=$2 AND ($3::uuid[] IS NULL OR employee_id = ANY($3::uuid[]))`,
    [tenantId, month, employeeIds ? [...employeeIds] : null],
  );
  const result = new Map<string, Map<string, StoredVariableInput>>();
  for (const row of res.rows) {
    const map = result.get(row.employee_id) ?? new Map<string, StoredVariableInput>();
    map.set(row.pay_item_id, {
      value: Number(row.value),
      note: row.note ?? null,
      updatedAt: new Date(row.updated_at).toISOString(),
    });
    result.set(row.employee_id, map);
  }
  return result;
}

// ---- Khoản cần nhập theo chính sách ----

export interface VariableInputNeed {
  readonly payItemId: string;
  readonly kind: HrmPayrollVariableInputKind;
  readonly required: boolean;
}

/**
 * Khoản cần nhập của một nhân viên trong khoảng ngày, theo đúng cách bộ dịch chính sách sinh biến KPI_/INPUT_
 * (`compilePayPolicy(...).variableInputs`). Chính sách lỗi cấu hình thì quét thẳng dòng KPI / ACTUAL_INPUT.
 */
export function variableInputNeeds(
  segments: readonly PaySegment<EmployeePaySegmentValue>[],
  items: Parameters<typeof compilePayPolicy>[0]['items'],
): VariableInputNeed[] {
  let variables: readonly PayVariableInput[];
  try {
    variables = compilePayPolicy({
      items,
      segments: segments.map((s) => ({ from: s.from, to: s.to, lines: s.value.lines })),
      tripAllowanceAmount: 0,
      advanceDue: 0,
    }).variableInputs;
  } catch {
    const needs = new Map<string, VariableInputNeed>();
    for (const segment of segments)
      for (const line of segment.value.lines)
        if (line.method === 'KPI') needs.set(line.payItemId, { payItemId: line.payItemId, kind: 'KPI', required: true });
        else if (line.method === 'ACTUAL_INPUT')
          needs.set(line.payItemId, {
            payItemId: line.payItemId,
            kind: 'ACTUAL',
            required: (line.params as Record<string, unknown>)['required'] === true,
          });
    return [...needs.values()];
  }
  return variables.map((v) => ({ payItemId: v.payItemId, kind: v.kind, required: v.required }));
}

/** Có phiên bản chính sách hiệu lực trong khoảng ngày có dòng KPI / nhập số thực tế (để bỏ qua việc gộp khi không cần). */
async function anyVariablePolicy(db: PayDb, tenantId: string, from: string, to: string): Promise<boolean> {
  const res = await db.query(
    `SELECT 1 FROM hrm_schema.pay_policy_versions v
       JOIN hrm_schema.pay_policies p ON p.id = v.policy_id AND p.tenant_id = v.tenant_id AND p.status = 'ACTIVE'
      WHERE v.tenant_id=$1 AND v.effective_from <= $3::date AND (v.effective_to IS NULL OR v.effective_to >= $2::date)
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v.lines)='array' THEN v.lines ELSE '[]'::jsonb END) l
                     WHERE l->>'method' IN ('KPI','ACTUAL_INPUT'))
        AND EXISTS (SELECT 1 FROM hrm_schema.pay_policy_assignments a WHERE a.tenant_id = v.tenant_id AND a.policy_id = v.policy_id
                     AND a.status = 'ACTIVE' AND a.effective_from <= $3::date AND (a.effective_to IS NULL OR a.effective_to >= $2::date))
      LIMIT 1`,
    [tenantId, from, to],
  );
  return Boolean(res.rowCount);
}

/** Khoản cần nhập của từng nhân viên trong tháng. */
export async function monthVariableInputNeeds(
  db: PayDb,
  tenantId: string,
  employeeIds: readonly string[],
  from: string,
  to: string,
): Promise<Map<string, VariableInputNeed[]>> {
  const result = new Map<string, VariableInputNeed[]>();
  if (!employeeIds.length || !(await anyVariablePolicy(db, tenantId, from, to))) return result;
  for (const employeeId of employeeIds) {
    const { facts, items } = await loadEmployeePayFacts(db, tenantId, employeeId, from, to);
    const defs = new Map(items.map((item) => [item.id, item]));
    const needs = variableInputNeeds(resolveEmployeePaySegments(facts, from, to, defs), items);
    if (needs.length) result.set(employeeId, needs);
  }
  return result;
}

// ---- Bảng nhập của tháng ----

export async function getVariableInputSheet(db: PayDb, tenantId: string, monthValue: unknown): Promise<HrmPayrollVariableInputSheet> {
  const { month, from, to } = requireMonth(monthValue);
  const employees = await db.query(
    `SELECT d.employee_id, d.employee_code, d.full_name, d.department_name
       FROM hrm_schema.employee_directory d
       JOIN hrm_schema.employee_profiles p ON p.tenant_id = d.tenant_id AND p.employee_id = d.employee_id
      WHERE d.tenant_id=$1 AND d.deleted_at IS NULL AND (p.join_date IS NULL OR p.join_date <= $3::date)
        AND (p.inactive_from IS NULL OR p.inactive_from > $2::date)
      ORDER BY d.employee_code, d.employee_id`,
    [tenantId, from, to],
  );
  const stored = await loadMonthVariableInputs(db, tenantId, month);
  // Nhân viên đã có số nhập nhưng không còn trong danh sách (nghỉ việc) vẫn hiện để xem/xoá.
  const extraIds = [...stored.keys()].filter((id) => !employees.rows.some((row) => row.employee_id === id));
  const extras = extraIds.length
    ? (
        await db.query(
          `SELECT employee_id, employee_code, full_name, department_name FROM hrm_schema.employee_directory WHERE tenant_id=$1 AND employee_id = ANY($2::uuid[])`,
          [tenantId, extraIds],
        )
      ).rows
    : [];
  const people = [...employees.rows, ...extras];
  const needs = await monthVariableInputNeeds(
    db,
    tenantId,
    employees.rows.map((row) => row.employee_id as string),
    from,
    to,
  );
  const itemIds = new Set<string>();
  for (const list of needs.values()) for (const need of list) itemIds.add(need.payItemId);
  for (const map of stored.values()) for (const id of map.keys()) itemIds.add(id);
  const itemRows = itemIds.size
    ? (
        await db.query(
          `SELECT id, name, category, sort_order FROM hrm_schema.pay_items WHERE tenant_id=$1 AND id = ANY($2::uuid[]) ORDER BY sort_order, name`,
          [tenantId, [...itemIds]],
        )
      ).rows
    : [];
  const items: HrmPayrollVariableInputItem[] = itemRows.map((row) => {
    const all = [...needs.values()].flatMap((list) => list.filter((need) => need.payItemId === row.id));
    return {
      payItemId: row.id,
      payItemName: row.name,
      category: row.category,
      kind: all[0]?.kind ?? 'ACTUAL',
      required: all.some((need) => need.required),
    };
  });
  const rows: HrmPayrollVariableInputRow[] = people
    .filter((person) => needs.has(person.employee_id) || stored.has(person.employee_id))
    .map((person) => {
      const own = needs.get(person.employee_id) ?? [];
      const values = stored.get(person.employee_id);
      const cells: HrmPayrollVariableInputCell[] = items
        .map((item) => {
          const need = own.find((n) => n.payItemId === item.payItemId);
          const value = values?.get(item.payItemId);
          if (!need && !value) return null;
          return {
            payItemId: item.payItemId,
            applicable: Boolean(need),
            kind: need?.kind ?? null,
            required: need?.required ?? false,
            value: value?.value ?? null,
            note: value?.note ?? null,
            updatedAt: value?.updatedAt ?? null,
          };
        })
        .filter((cell): cell is HrmPayrollVariableInputCell => cell !== null);
      return {
        employeeId: person.employee_id,
        employeeCode: String(person.employee_code ?? ''),
        employeeName: String(person.full_name ?? ''),
        departmentName: person.department_name ?? null,
        cells,
      };
    });
  const state = (await payrollMonthStates(db, tenantId, [month])).get(month);
  const lockReason = monthInputsLockReason(state);
  return { month, locked: Boolean(lockReason), lockReason, items, rows };
}

// ---- Ghi theo lô ----

interface CleanRow {
  readonly employeeId: string;
  readonly payItemId: string;
  readonly value: number | null;
  readonly note: string | null;
}

function cleanRows(raw: unknown): CleanRow[] {
  if (!Array.isArray(raw) || !raw.length) throw invalidInput('Cần ít nhất một dòng số nhập');
  if (raw.length > MAX_ROWS) throw invalidInput(`Mỗi lần lưu tối đa ${MAX_ROWS} dòng`);
  const seen = new Set<string>();
  return raw.map((entry, index) => {
    const row = (entry ?? {}) as Record<string, unknown>;
    const at = `Dòng ${index + 1}`;
    const employeeId = requireUuid(row['employeeId'], `${at}: nhân viên`);
    const payItemId = requireUuid(row['payItemId'], `${at}: khoản lương`);
    const key = `${employeeId}|${payItemId}`;
    if (seen.has(key)) throw invalidInput(`${at}: trùng nhân viên và khoản lương với dòng trước`);
    seen.add(key);
    let value: number | null = null;
    if (row['value'] !== null && row['value'] !== undefined) {
      const n = typeof row['value'] === 'string' && row['value'].trim() !== '' ? Number(row['value']) : row['value'];
      if (typeof n !== 'number' || !Number.isFinite(n) || Math.abs(n) > MAX_VALUE || Math.round(n * 10_000) !== n * 10_000)
        throw invalidInput(`${at}: số nhập phải là số, tối đa 4 chữ số thập phân`);
      value = n;
    } else if (row['value'] === undefined) throw invalidInput(`${at}: thiếu số nhập (gửi null để xoá)`);
    const note = row['note'];
    if (note !== undefined && note !== null && (typeof note !== 'string' || note.length > 500))
      throw invalidInput(`${at}: ghi chú tối đa 500 ký tự`);
    return { employeeId, payItemId, value, note: typeof note === 'string' && note.trim() ? note.trim() : null };
  });
}

export async function saveVariableInputs(
  db: PoolClient,
  tenantId: string,
  actorId: string,
  body: unknown,
): Promise<HrmPayrollVariableInputsSaveResult> {
  const payload = (body ?? {}) as Record<string, unknown>;
  const { month } = requireMonth(payload['month']);
  const rows = cleanRows(payload['rows']);
  const itemIds = [...new Set(rows.map((r) => r.payItemId))];
  const employeeIds = [...new Set(rows.map((r) => r.employeeId))];
  const items = await db.query(`SELECT id FROM hrm_schema.pay_items WHERE tenant_id=$1 AND id = ANY($2::uuid[])`, [tenantId, itemIds]);
  if (items.rowCount !== itemIds.length) throw invalidInput('Có khoản lương không tồn tại');
  const employees = await db.query(
    `SELECT employee_id FROM hrm_schema.employee_profiles WHERE tenant_id=$1 AND employee_id = ANY($2::uuid[])`,
    [tenantId, employeeIds],
  );
  if (employees.rowCount !== employeeIds.length) throw invalidInput('Có nhân viên không tồn tại');
  const state = await assertMonthInputsEditable(db, tenantId, month);
  const before = await db.query(
    `SELECT employee_id, pay_item_id, value, note FROM hrm_schema.payroll_variable_inputs
      WHERE tenant_id=$1 AND month=$2 AND employee_id = ANY($3::uuid[]) FOR UPDATE`,
    [tenantId, month, employeeIds],
  );
  const previous = new Map(
    before.rows.map((row) => [`${row.employee_id}|${row.pay_item_id}`, { value: Number(row.value), note: row.note ?? null }]),
  );
  const changes = new Map<string, { payItemId: string; before: unknown; after: unknown }[]>();
  let saved = 0;
  let deleted = 0;
  for (const row of rows) {
    const old = previous.get(`${row.employeeId}|${row.payItemId}`) ?? null;
    if (row.value === null) {
      if (!old) continue;
      await db.query(
        `DELETE FROM hrm_schema.payroll_variable_inputs WHERE tenant_id=$1 AND month=$2 AND employee_id=$3 AND pay_item_id=$4`,
        [tenantId, month, row.employeeId, row.payItemId],
      );
      deleted++;
    } else {
      if (old && old.value === row.value && old.note === row.note) continue;
      await db.query(
        `INSERT INTO hrm_schema.payroll_variable_inputs (tenant_id, month, employee_id, pay_item_id, value, note, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (tenant_id, month, employee_id, pay_item_id)
         DO UPDATE SET value=EXCLUDED.value, note=EXCLUDED.note, updated_by=EXCLUDED.updated_by,
                       updated_at=GREATEST(clock_timestamp(), hrm_schema.payroll_variable_inputs.updated_at + interval '1 millisecond')`,
        [tenantId, month, row.employeeId, row.payItemId, row.value, row.note, actorId],
      );
      saved++;
    }
    const list = changes.get(row.employeeId) ?? [];
    list.push({ payItemId: row.payItemId, before: old, after: row.value === null ? null : { value: row.value, note: row.note } });
    changes.set(row.employeeId, list);
  }
  for (const [employeeId, list] of changes)
    await lifecycleAudit(db, tenantId, actorId, 'PAYROLL_VARIABLE_INPUTS_UPDATED', employeeId, { month, changes: list });
  const invalidatedRuns = changes.size ? await invalidateMonthPayrollRuns(db, tenantId, state) : 0;
  return { month, saved, deleted, invalidatedRuns };
}

// ---- Theo nhân viên (hồ sơ lương) ----

export async function listEmployeeVariableInputs(
  db: PayDb,
  tenantId: string,
  employeeId: string,
  yearValue: unknown,
): Promise<HrmEmployeeVariableInput[]> {
  const year = typeof yearValue === 'string' && /^\d{4}$/.test(yearValue) ? yearValue : null;
  if (!year) throw invalidInput('Năm không hợp lệ (định dạng YYYY)');
  const res = await db.query(
    `SELECT v.month, v.pay_item_id, v.value, v.note, v.updated_at, i.name, i.category
       FROM hrm_schema.payroll_variable_inputs v
       JOIN hrm_schema.pay_items i ON i.id = v.pay_item_id AND i.tenant_id = v.tenant_id
      WHERE v.tenant_id=$1 AND v.employee_id=$2 AND v.month LIKE $3
      ORDER BY v.month, i.sort_order, i.name`,
    [tenantId, employeeId, `${year}-%`],
  );
  const states = await payrollMonthStates(db, tenantId, res.rows.map((row) => row.month as string));
  return res.rows.map((row) => ({
    month: row.month,
    payItemId: row.pay_item_id,
    payItemName: row.name,
    category: row.category,
    value: Number(row.value),
    note: row.note ?? null,
    updatedAt: new Date(row.updated_at).toISOString(),
    locked: Boolean(monthInputsLockReason(states.get(row.month))),
  }));
}
