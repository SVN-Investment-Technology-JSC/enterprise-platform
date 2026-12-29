import type {
  HrmCompOffMonthReport,
  HrmCompOffMonthRow,
} from '@enterprise-platform/contracts-hrm';
import type { PoolClient } from 'pg';
import { summarizeLedger } from '../domain/comp-off-ledger.js';
import { loadLedgerByEmployee } from './hrm-comp-off.js';
import { ensureBlocksForMonth, loadOvertimeCompPolicy, overtimeSchemaReady } from './hrm-overtime-blocks.js';
import {
  overtimeMonthFigures,
  readOvertimeCompSnapshot,
  type EmployeeOvertimeFigures,
} from './hrm-overtime-month.js';
import { schemaReady } from '@enterprise-platform/adapter-database';

type Db = Pick<PoolClient, 'query'>;

const round2 = (n: number) => Math.round(n * 100) / 100;
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });

function monthBounds(month: string): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}

/**
 * Số liệu làm thêm của tháng: tháng đã chốt công thì đọc ảnh chụp lúc chốt (cùng số liệu với lương), chưa chốt thì tính
 * trực tiếp sau khi sinh các ca phân loại còn thiếu (đơn duyệt trước khi bật quy tắc).
 */
async function overtimeFigures(
  db: Db,
  tenant: string,
  actor: string | null,
  month: string,
): Promise<{ locked: boolean; policyEnabled: boolean; fundEnabled: boolean; figures: EmployeeOvertimeFigures[] }> {
  const period = await db.query(
    `SELECT status,policy_snapshot FROM hrm_schema.timesheet_periods WHERE tenant_id=$1 AND period_code=$2`,
    [tenant, month],
  );
  const row = period.rows[0];
  const snapshot = row?.status === 'LOCKED' ? readOvertimeCompSnapshot(row.policy_snapshot) : null;
  if (snapshot)
    return {
      locked: true,
      policyEnabled: snapshot.policy.enabled,
      fundEnabled: snapshot.policy.fundEnabled,
      figures: Object.values(snapshot.employees),
    };
  const { policy } = await loadOvertimeCompPolicy(db, tenant, month);
  const locked = row?.status === 'LOCKED';
  if (!policy.enabled || !(await overtimeSchemaReady(db)))
    return { locked, policyEnabled: policy.enabled, fundEnabled: policy.fundEnabled, figures: [] };
  await ensureBlocksForMonth(db, tenant, month, actor);
  return {
    locked,
    policyEnabled: true,
    fundEnabled: policy.fundEnabled,
    figures: await overtimeMonthFigures(db, tenant, month, policy),
  };
}

/** Ngày nghỉ bù theo ngày nghỉ của đơn trong tháng, tách đơn đã duyệt, đơn chưa trừ quỹ và đơn chờ duyệt. */
async function compOffLeaveDays(db: Db, tenant: string, from: string, to: string) {
  const res = await db.query(
    `SELECT r.employee_id, r.status, sum(d.quantity)::float AS days,
            EXISTS(SELECT 1 FROM hrm_schema.comp_off_ledger l WHERE l.tenant_id=r.tenant_id AND l.request_id=r.id) AS in_fund
       FROM hrm_schema.leave_requests r
       JOIN hrm_schema.leave_types t ON t.id=r.leave_type_id AND t.tenant_id=r.tenant_id AND to_jsonb(t)->>'comp_off'='true'
       JOIN hrm_schema.leave_request_days d ON d.request_id=r.id AND d.tenant_id=r.tenant_id
      WHERE r.tenant_id=$1 AND r.status IN ('APPROVED','PENDING') AND d.work_date BETWEEN $2::date AND $3::date
      GROUP BY r.employee_id, r.id, r.status, r.tenant_id`,
    [tenant, from, to],
  );
  const by = new Map<string, { taken: number; notInFund: number; pending: number }>();
  for (const r of res.rows) {
    const cur = by.get(r.employee_id as string) ?? { taken: 0, notInFund: 0, pending: 0 };
    const days = Number(r.days);
    if (r.status === 'APPROVED') {
      cur.taken += days;
      if (!r.in_fund) cur.notInFund += days;
    } else cur.pending += days;
    by.set(r.employee_id as string, cur);
  }
  return by;
}

/** Các ngày nghỉ sau ca đêm của tháng theo từng nhân viên (bảng chỉ có khi tenant đã có schema làm thêm). */
async function nightRestDates(db: Db, tenant: string, from: string, to: string) {
  const by = new Map<string, { date: string; fraction: number }[]>();
  if (!(await schemaReady(db, `SELECT to_regclass('hrm_schema.night_rest_days') IS NOT NULL AS ok`))) return by;
  const res = await db.query(
    `SELECT employee_id, to_char(rest_date,'YYYY-MM-DD') AS d, fraction::float AS fraction
       FROM hrm_schema.night_rest_days WHERE tenant_id=$1 AND rest_date BETWEEN $2::date AND $3::date ORDER BY rest_date`,
    [tenant, from, to],
  );
  for (const r of res.rows) {
    const list = by.get(r.employee_id as string) ?? [];
    list.push({ date: r.d as string, fraction: Number(r.fraction) });
    by.set(r.employee_id as string, list);
  }
  return by;
}

/** Số ngày ACCRUAL của chính tháng báo cáo cho từng nhân viên, đã trừ các dòng đảo (mở lại kỳ công). */
async function accruedForMonth(db: Db, tenant: string, month: string) {
  const res = await db.query(
    `SELECT a.employee_id,
            sum(a.days + COALESCE((SELECT sum(r.days) FROM hrm_schema.comp_off_ledger r WHERE r.tenant_id=a.tenant_id AND r.reverses_id=a.id),0))::float AS days
       FROM hrm_schema.comp_off_ledger a WHERE a.tenant_id=$1 AND a.kind='ACCRUAL' AND a.period_month=$2 GROUP BY a.employee_id`,
    [tenant, month],
  );
  return new Map(res.rows.map((r) => [r.employee_id as string, Number(r.days)]));
}

/**
 * Báo cáo làm thêm giờ và quỹ nghỉ bù của một tháng cho mọi nhân viên có phát sinh. Chạy trong giao dịch vì có thể sinh
 * các ca phân loại còn thiếu (dữ liệu dẫn xuất, chạy lại nhiều lần cho cùng kết quả).
 */
export async function compOffMonthReport(
  db: PoolClient,
  tenant: string,
  actor: string | null,
  month: string,
): Promise<HrmCompOffMonthReport> {
  const { from, to } = monthBounds(month);
  const ot = await overtimeFigures(db, tenant, actor, month);
  const ledgerReady = await schemaReady(db, `SELECT to_regclass('hrm_schema.comp_off_ledger') IS NOT NULL AS ok`);
  const ledger = ledgerReady ? await loadLedgerByEmployee(db, tenant) : new Map();
  const accrued = ledgerReady ? await accruedForMonth(db, tenant, month) : new Map<string, number>();
  const leaves = await compOffLeaveDays(db, tenant, from, to);
  const rests = await nightRestDates(db, tenant, from, to);
  const asOf = to < today() ? to : today();
  const figures = new Map(ot.figures.map((f) => [f.employeeId, f]));
  const ids = new Set<string>([...figures.keys(), ...leaves.keys(), ...accrued.keys(), ...rests.keys()]);
  for (const [id, rows] of ledger) if (summarizeLedger(rows, asOf).available > 0) ids.add(id);
  if (ids.size === 0) return { month, policyEnabled: ot.policyEnabled, fundEnabled: ot.fundEnabled, locked: ot.locked, rows: [] };
  const names = await db.query(
    `SELECT employee_id,employee_code,full_name FROM hrm_schema.employee_directory WHERE tenant_id=$1 AND employee_id=ANY($2::uuid[])`,
    [tenant, [...ids]],
  );
  const nameOf = new Map(names.rows.map((r) => [r.employee_id as string, r]));
  const rows: HrmCompOffMonthRow[] = [...ids].map((employeeId) => {
    const f = figures.get(employeeId);
    const l = leaves.get(employeeId);
    const summary = summarizeLedger(ledger.get(employeeId) ?? [], asOf);
    return {
      employeeId,
      employeeCode: (nameOf.get(employeeId)?.employee_code as string | undefined) ?? null,
      employeeName: (nameOf.get(employeeId)?.full_name as string | undefined) ?? null,
      actualOtHours: f?.actualOtHours ?? 0,
      countedOtHours: f?.countedOtHours ?? 0,
      excessOtHours: f?.excessOtHours ?? 0,
      nightHours: f?.nightHours ?? 0,
      payrollHours: f?.payrollHours ?? 0,
      proposedCompDays: f?.compDays ?? 0,
      nightRestDays: f?.nightRestDays ?? 0,
      nightRestDates: rests.get(employeeId) ?? [],
      compOffDaysTaken: round2(l?.taken ?? 0),
      compOffDaysNotInFund: round2(l?.notInFund ?? 0),
      compOffDaysPending: round2(l?.pending ?? 0),
      fundAccruedForMonth: round2(accrued.get(employeeId) ?? 0),
      fundAvailable: summary.available,
      fundReserved: summary.reserved,
    };
  });
  rows.sort((a, b) => (a.employeeCode ?? '').localeCompare(b.employeeCode ?? '') || a.employeeId.localeCompare(b.employeeId));
  return { month, policyEnabled: ot.policyEnabled, fundEnabled: ot.fundEnabled, locked: ot.locked, rows };
}
