import {
  HRM_PAYSLIP_POLICY_DEFAULTS,
  type HrmFinalizeWarning,
  type HrmPayslipPolicySettings,
  type HrmPositionRank,
} from '@enterprise-platform/contracts-hrm';
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import {
  buildFinalizeWarnings,
  parsePayslipPolicy,
  PayslipPolicyError,
  reopenWindowExpired,
  salaryRankExempt,
  type FinalizeWarningRow,
} from '../domain/payslip-policy.js';
import { lifecycleAudit } from './hrm-lifecycle.js';
import { schemaReady } from '@enterprise-platform/adapter-database';

/**
 * Cài đặt phiếu lương, chốt lương và luật "chức vụ thấp hơn không xem, sửa lương chức vụ cao hơn" (migration 0110).
 * Chưa chạy migration thì mọi hàm đọc trả mặc định (luật thứ tự chức vụ tắt) để không làm hỏng luồng lương đang chạy.
 */

type Db = Pick<PoolClient, 'query'> | Pool;

export async function payslipPolicyReady(db: Db): Promise<boolean> {
  return schemaReady(
    db,
    `SELECT to_regclass('hrm_schema.payroll_policy_settings') IS NOT NULL AND to_regclass('hrm_schema.position_ranks') IS NOT NULL AS ready`,
  );
}

const nullableInt = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));

export async function loadPayslipPolicy(db: Db, tenantId: string): Promise<HrmPayslipPolicySettings> {
  if (!(await payslipPolicyReady(db))) return HRM_PAYSLIP_POLICY_DEFAULTS;
  const row = (await db.query(`SELECT * FROM hrm_schema.payroll_policy_settings WHERE tenant_id=$1`, [tenantId])).rows[0];
  if (!row) return HRM_PAYSLIP_POLICY_DEFAULTS;
  const d = HRM_PAYSLIP_POLICY_DEFAULTS;
  const w = (row.finalize_warnings ?? {}) as Record<string, unknown>;
  return {
    salaryRankRestrict: row.salary_rank_restrict === true,
    salaryRankExemptUserIds: (row.salary_rank_exempt_user_ids as string[] | null) ?? [],
    reopenWindowDays: nullableInt(row.reopen_window_days),
    payslipFeedbackDays: nullableInt(row.payslip_feedback_days),
    payslipHistoryMonths: nullableInt(row.payslip_history_months),
    payslipHiddenItemCodes: (row.payslip_hidden_item_codes as string[] | null) ?? [],
    finalizeWarnings: {
      negativeNet: typeof w.negativeNet === 'boolean' ? w.negativeNet : d.finalizeWarnings.negativeNet,
      missingBank: typeof w.missingBank === 'boolean' ? w.missingBank : d.finalizeWarnings.missingBank,
      payWithoutWork: typeof w.payWithoutWork === 'boolean' ? w.payWithoutWork : d.finalizeWarnings.payWithoutWork,
      changeVsPrevious: typeof w.changeVsPrevious === 'boolean' ? w.changeVsPrevious : d.finalizeWarnings.changeVsPrevious,
      changePercent: typeof w.changePercent === 'number' ? w.changePercent : d.finalizeWarnings.changePercent,
    },
  };
}

const badRequest = (message: string) => new BadRequestException({ statusCode: 400, code: 'HRM_INVALID_INPUT', message });

export async function savePayslipPolicy(
  db: PoolClient,
  tenantId: string,
  actorId: string,
  input: unknown,
): Promise<HrmPayslipPolicySettings> {
  let settings: HrmPayslipPolicySettings;
  try {
    settings = parsePayslipPolicy(input);
  } catch (e) {
    if (e instanceof PayslipPolicyError) throw badRequest(e.message);
    throw e;
  }
  if (!(await payslipPolicyReady(db))) throw badRequest('Hệ thống chưa áp dụng migration 0110 (cài đặt phiếu lương).');
  if (settings.salaryRankExemptUserIds.length) {
    const known = await db.query(`SELECT id FROM core_schema.users WHERE id = ANY($1::uuid[])`, [settings.salaryRankExemptUserIds]);
    if (known.rowCount !== settings.salaryRankExemptUserIds.length) throw badRequest('Có người được miễn không còn tồn tại.');
  }
  const before = await loadPayslipPolicy(db, tenantId);
  await db.query(
    `INSERT INTO hrm_schema.payroll_policy_settings
       (tenant_id,salary_rank_restrict,salary_rank_exempt_user_ids,reopen_window_days,payslip_feedback_days,payslip_history_months,
        payslip_hidden_item_codes,finalize_warnings,updated_by,updated_at)
     VALUES ($1,$2,$3::uuid[],$4,$5,$6,$7::text[],$8::jsonb,$9,now())
     ON CONFLICT (tenant_id) DO UPDATE SET
       salary_rank_restrict=EXCLUDED.salary_rank_restrict, salary_rank_exempt_user_ids=EXCLUDED.salary_rank_exempt_user_ids,
       reopen_window_days=EXCLUDED.reopen_window_days, payslip_feedback_days=EXCLUDED.payslip_feedback_days,
       payslip_history_months=EXCLUDED.payslip_history_months, payslip_hidden_item_codes=EXCLUDED.payslip_hidden_item_codes,
       finalize_warnings=EXCLUDED.finalize_warnings, updated_by=EXCLUDED.updated_by, updated_at=now()`,
    [
      tenantId,
      settings.salaryRankRestrict,
      settings.salaryRankExemptUserIds,
      settings.reopenWindowDays,
      settings.payslipFeedbackDays,
      settings.payslipHistoryMonths,
      settings.payslipHiddenItemCodes,
      JSON.stringify(settings.finalizeWarnings),
      actorId,
    ],
  );
  await lifecycleAudit(db, tenantId, actorId, 'PAYSLIP_POLICY_CONFIGURED', tenantId, { before, after: settings });
  return settings;
}

// ---------------------------------------------------------------------------------------------------------------
// Thứ tự chức vụ
// ---------------------------------------------------------------------------------------------------------------

/** Mọi chức danh đang dùng trong sơ đồ tổ chức kèm thứ tự (null = chưa đặt). */
export async function listPositionRanks(db: Db, tenantId: string): Promise<HrmPositionRank[]> {
  const ready = await payslipPolicyReady(db);
  const res = await db.query(
    `SELECT pos.id, pos.name, unit.name AS unit_name, ${ready ? 'r.rank_order' : 'NULL::int AS rank_order'},
            (SELECT count(DISTINCT COALESCE(a.employee_id::text, a.user_id::text))::int FROM core_schema.organization_node_assignments a
              WHERE a.node_id = pos.id AND a.deleted_at IS NULL AND a.status = 'active'
                AND (a.start_date IS NULL OR a.start_date <= CURRENT_DATE) AND (a.end_date IS NULL OR a.end_date >= CURRENT_DATE)) AS holders
       FROM core_schema.organization_nodes pos
       LEFT JOIN core_schema.organization_node_types t ON t.id = pos.node_type_id
       LEFT JOIN core_schema.organization_nodes unit ON unit.id = pos.parent_id AND unit.deleted_at IS NULL
       ${ready ? 'LEFT JOIN hrm_schema.position_ranks r ON r.tenant_id = $1 AND r.position_id = pos.id' : ''}
      WHERE pos.deleted_at IS NULL AND COALESCE(pos.category, t.category) = 'position' AND $1::uuid IS NOT NULL
      ORDER BY ${ready ? 'r.rank_order ASC NULLS LAST,' : ''} pos.name ASC, unit.name ASC NULLS LAST`,
    [tenantId],
  );
  return res.rows.map((row) => ({
    positionId: String(row.id),
    positionName: String(row.name ?? ''),
    unitName: (row.unit_name as string | null) ?? null,
    rankOrder: nullableInt(row.rank_order),
    holderCount: Number(row.holders ?? 0),
  }));
}

export async function savePositionRanks(db: PoolClient, tenantId: string, actorId: string, input: unknown): Promise<number> {
  const items = (input as { items?: unknown } | null)?.items;
  if (!Array.isArray(items) || items.length > 2000) throw badRequest('Danh sách thứ tự chức vụ không hợp lệ.');
  const parsed = items.map((item) => {
    const positionId = (item as { positionId?: unknown })?.positionId;
    const raw = (item as { rankOrder?: unknown })?.rankOrder;
    if (typeof positionId !== 'string' || !/^[0-9a-f-]{36}$/i.test(positionId)) throw badRequest('Chức danh không hợp lệ.');
    const rank = raw === null || raw === undefined || raw === '' ? null : Number(raw);
    if (rank !== null && (!Number.isInteger(rank) || rank < 1 || rank > 9999))
      throw badRequest('Thứ tự chức vụ phải là số nguyên từ 1 đến 9999.');
    return { positionId, rank };
  });
  if (!(await payslipPolicyReady(db))) throw badRequest('Hệ thống chưa áp dụng migration 0110 (thứ tự chức vụ).');
  const ids = parsed.map((p) => p.positionId);
  if (ids.length) {
    const known = await db.query(`SELECT id FROM core_schema.organization_nodes WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`, [ids]);
    if (known.rowCount !== new Set(ids).size) throw badRequest('Có chức danh không còn trong sơ đồ tổ chức.');
  }
  let changed = 0;
  for (const { positionId, rank } of parsed) {
    const res =
      rank === null
        ? await db.query(`DELETE FROM hrm_schema.position_ranks WHERE tenant_id=$1 AND position_id=$2`, [tenantId, positionId])
        : await db.query(
            `INSERT INTO hrm_schema.position_ranks (tenant_id,position_id,rank_order,updated_by,updated_at) VALUES ($1,$2,$3,$4,now())
             ON CONFLICT (tenant_id,position_id) DO UPDATE SET rank_order=EXCLUDED.rank_order,updated_by=EXCLUDED.updated_by,updated_at=now()
             WHERE hrm_schema.position_ranks.rank_order IS DISTINCT FROM EXCLUDED.rank_order`,
            [tenantId, positionId, rank, actorId],
          );
    changed += res.rowCount ?? 0;
  }
  if (changed) await lifecycleAudit(db, tenantId, actorId, 'POSITION_RANKS_UPDATED', tenantId, { items: parsed, changed });
  return changed;
}

// ---------------------------------------------------------------------------------------------------------------
// Luật chức vụ thấp hơn không xem, sửa lương chức vụ cao hơn
// ---------------------------------------------------------------------------------------------------------------

/** Thứ tự cao nhất (số nhỏ nhất) mỗi người đang giữ theo các chức danh còn hiệu lực hôm nay. */
const RANKS_SQL = `
  SELECT e.id AS employee_id, e.user_id, min(r.rank_order)::int AS rank
    FROM core_schema.employees e
    JOIN core_schema.organization_node_assignments a
      ON (a.employee_id = e.id OR (e.user_id IS NOT NULL AND a.user_id = e.user_id))
     AND a.deleted_at IS NULL AND a.status = 'active'
     AND (a.start_date IS NULL OR a.start_date <= CURRENT_DATE) AND (a.end_date IS NULL OR a.end_date >= CURRENT_DATE)
    JOIN hrm_schema.position_ranks r ON r.tenant_id = e.tenant_id AND r.position_id = a.node_id
   WHERE e.tenant_id = $1 AND e.deleted_at IS NULL
   GROUP BY e.id, e.user_id`;

export interface SalaryRankFilter {
  readonly viewerRank: number;
  /** Nhân viên có chức vụ cao hơn người xem: không xem, không sửa lương. */
  readonly hiddenEmployeeIds: ReadonlySet<string>;
}

/**
 * null khi luật tắt, người xem được miễn (quản trị HRM, người được chỉ định) hoặc người xem chưa có thứ tự chức vụ.
 * Chính chủ không bao giờ bị ẩn.
 */
export async function loadSalaryRankFilter(
  db: Db,
  tenantId: string,
  principal: { readonly userId: string; readonly permissions?: readonly string[] },
): Promise<SalaryRankFilter | null> {
  const settings = await loadPayslipPolicy(db, tenantId);
  if (salaryRankExempt(principal.permissions, principal.userId, settings)) return null;
  const rows = (await db.query(RANKS_SQL, [tenantId])).rows as { employee_id: string; user_id: string | null; rank: number }[];
  const own = rows.filter((r) => r.user_id === principal.userId);
  if (!own.length) return null;
  const viewerRank = Math.min(...own.map((r) => Number(r.rank)));
  const ownIds = new Set(own.map((r) => r.employee_id));
  return {
    viewerRank,
    hiddenEmployeeIds: new Set(rows.filter((r) => Number(r.rank) < viewerRank && !ownIds.has(r.employee_id)).map((r) => r.employee_id)),
  };
}

export const SALARY_RANK_DENIED = 'Bạn không được xem hoặc sửa lương của nhân viên giữ chức vụ cao hơn mình.';

export function salaryRankDenied(): ForbiddenException {
  return new ForbiddenException({ statusCode: 403, code: 'HRM_SALARY_RANK_DENIED', message: SALARY_RANK_DENIED });
}

export function assertSalaryRankAllows(filter: SalaryRankFilter | null, employeeId: string): void {
  if (filter?.hiddenEmployeeIds.has(employeeId)) throw salaryRankDenied();
}

/** Phạm vi xem lương (null = toàn công ty) trừ nhân viên giữ chức vụ cao hơn người xem. */
export async function excludeHiddenFromScope(
  db: Db,
  tenantId: string,
  employeeIds: readonly string[] | null,
  rank: SalaryRankFilter | null,
): Promise<readonly string[] | null> {
  if (!rank || !rank.hiddenEmployeeIds.size) return employeeIds;
  const ids =
    employeeIds ??
    (await db.query(`SELECT employee_id FROM hrm_schema.employee_directory WHERE tenant_id=$1`, [tenantId])).rows.map((r) =>
      String(r.employee_id),
    );
  return ids.filter((id) => !rank.hiddenEmployeeIds.has(id));
}

// ---------------------------------------------------------------------------------------------------------------
// Hạn mở điều chỉnh sau chốt
// ---------------------------------------------------------------------------------------------------------------

/** Chặn mở điều chỉnh khi đã quá N ngày kể từ lần chốt đầu tiên của kỳ. */
export async function assertReopenWindow(db: Db, tenantId: string, runId: string, now: Date = new Date()): Promise<void> {
  const { reopenWindowDays } = await loadPayslipPolicy(db, tenantId);
  if (reopenWindowDays === null) return;
  const first = (
    await db.query(
      `SELECT min(o.finalized_at) AS finalized_at FROM hrm_schema.payroll_runs r
         JOIN hrm_schema.payroll_runs o ON o.tenant_id=r.tenant_id AND o.payroll_period_id=r.payroll_period_id AND o.status='FINALIZED'
        WHERE r.tenant_id=$1 AND r.id=$2`,
      [tenantId, runId],
    )
  ).rows[0]?.finalized_at;
  if (reopenWindowExpired(first, reopenWindowDays, now))
    throw new ConflictException({
      statusCode: 409,
      code: 'HRM_PAYROLL_REOPEN_EXPIRED',
      message: `Đã quá ${reopenWindowDays} ngày kể từ khi chốt nên không mở điều chỉnh được nữa. Người cấu hình lương có thể đổi hạn này ở Tiền lương → Thiết lập.`,
    });
}

// ---------------------------------------------------------------------------------------------------------------
// Cảnh báo khi chốt
// ---------------------------------------------------------------------------------------------------------------

/** Cảnh báo theo các quy tắc đang bật cho một lần tính (chỉ để người chốt xem và xác nhận, không chặn chốt). */
export async function loadFinalizeWarnings(db: Db, tenantId: string, runId: string): Promise<HrmFinalizeWarning[]> {
  const { finalizeWarnings } = await loadPayslipPolicy(db, tenantId);
  const res = await db.query(
    `WITH cur AS (
       SELECT r.id, r.payroll_period_id, p.from_date, p.timesheet_period_id
         FROM hrm_schema.payroll_runs r JOIN hrm_schema.payroll_periods p ON p.id=r.payroll_period_id AND p.tenant_id=r.tenant_id
        WHERE r.tenant_id=$1 AND r.id=$2),
     prev_run AS (
       SELECT r.id FROM hrm_schema.payroll_runs r
         JOIN hrm_schema.payroll_periods p ON p.id=r.payroll_period_id AND p.tenant_id=r.tenant_id, cur
        WHERE r.tenant_id=$1 AND r.status='FINALIZED' AND p.to_date < cur.from_date
        ORDER BY p.to_date DESC, r.finalized_at DESC NULLS LAST LIMIT 1),
     work AS (
       SELECT t.employee_id, sum(t.workday_units)::float AS units, sum(t.paid_minutes)::float AS paid
         FROM hrm_schema.timesheets t, cur WHERE t.tenant_id=$1 AND t.period_id=cur.timesheet_period_id
        GROUP BY t.employee_id)
     SELECT t.employee_id, COALESCE(d.full_name,'') AS full_name, d.employee_code,
            t.gross_salary::float AS gross, t.net_salary::float AS net,
            (COALESCE(t.beneficiary_snapshot->>'bank_account_number','') <> '' AND COALESCE(t.beneficiary_snapshot->>'bank_name','') <> '') AS has_bank,
            COALESCE(w.units,0) AS units, COALESCE(w.paid,0) AS paid,
            (SELECT pt.net_salary::float FROM hrm_schema.payroll_employee_totals pt, prev_run
              WHERE pt.tenant_id=$1 AND pt.payroll_run_id=prev_run.id AND pt.employee_id=t.employee_id) AS previous_net
       FROM hrm_schema.payroll_employee_totals t
       LEFT JOIN hrm_schema.employee_directory d ON d.tenant_id=t.tenant_id AND d.employee_id=t.employee_id
       LEFT JOIN work w ON w.employee_id=t.employee_id
      WHERE t.tenant_id=$1 AND t.payroll_run_id=$2`,
    [tenantId, runId],
  );
  const rows: FinalizeWarningRow[] = res.rows.map((r) => ({
    employeeId: String(r.employee_id),
    fullName: String(r.full_name ?? ''),
    employeeCode: (r.employee_code as string | null) ?? null,
    gross: Number(r.gross ?? 0),
    net: Number(r.net ?? 0),
    hasBank: r.has_bank === true,
    workUnits: Number(r.units ?? 0),
    paidMinutes: Number(r.paid ?? 0),
    previousNet: r.previous_net === null || r.previous_net === undefined ? null : Number(r.previous_net),
  }));
  return buildFinalizeWarnings(rows, finalizeWarnings);
}
