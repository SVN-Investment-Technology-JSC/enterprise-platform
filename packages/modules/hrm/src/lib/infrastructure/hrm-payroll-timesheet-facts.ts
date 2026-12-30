/**
 * Đọc số liệu công cho tính lương từ bảng công ĐÃ KHOÁ (`timesheets` của kỳ công) và đơn nghỉ ĐÃ DUYỆT.
 * Không đọc chấm công thô, không tính lại công: số phút lấy nguyên từ dòng đã lưu; trạng thái ngày dựng bằng đúng hàm
 * `storedDay` của màn Bảng công (tháng đã khoá), nên phân loại ngày nghỉ / bất thường / công tác khớp với màn đó.
 */
import type { PoolClient } from 'pg';
import {
  leavePayrollCategory,
  summarizePayrollTimesheet,
  type PayrollLeaveFact,
  type PayrollTimesheetDay,
  type PayrollTimesheetTotals,
} from '../domain/payroll-timesheet-facts.js';
import { absentDayStatuses } from './hrm-absent-day.js';
import { lateEarlyAllowedOf } from '../domain/late-early-policy.js';
import { mapShiftRow, storedDay, type BoardLeaveInput, type BoardShiftDef } from './hrm-timesheet-board.js';
import { pickPolicyVersion, type ResolvableVersion } from './hrm-time.js';

type Db = Pick<PoolClient, 'query'>;

export interface PayrollTimesheetFacts {
  readonly employeeId: string;
  /** Các ngày có dòng bảng công trong kỳ, theo thứ tự ngày. */
  readonly days: readonly PayrollTimesheetDay[];
  readonly totals: PayrollTimesheetTotals;
}

/**
 * Hạn mức số lần đi muộn + về sớm mỗi tháng của từng nhân viên, theo chính sách chấm công hiệu lực vào `onDate` (ngày cuối kỳ
 * công). Nhân viên có chính sách riêng (employeeIds) thì dùng chính sách đó; chính sách xung đột hoặc thiếu = không giới hạn.
 */
export async function loadLateEarlyAllowance(
  db: Db,
  tenant: string,
  onDate: string,
  employeeIds: readonly string[],
): Promise<Map<string, number | null>> {
  const result = new Map<string, number | null>();
  const versions = await db.query(
    `SELECT v.id, v.config_json, v.version_no, to_char(v.effective_from,'YYYY-MM-DD') AS effective_from, to_char(v.effective_to,'YYYY-MM-DD') AS effective_to, p.code AS policy_code
       FROM hrm_schema.policy_versions v JOIN hrm_schema.policies p ON p.id=v.policy_id
      WHERE p.tenant_id=$1 AND p.policy_type='ATTENDANCE' AND p.status='ACTIVE' AND v.status IN ('ACTIVE','SUPERSEDED')
        AND v.effective_from<=$2::date AND (v.effective_to IS NULL OR v.effective_to>=$2::date)
      ORDER BY v.effective_from DESC, v.version_no DESC`,
    [tenant, onDate],
  );
  for (const id of employeeIds) {
    let allowed: number | null = null;
    try {
      allowed = lateEarlyAllowedOf(pickPolicyVersion(versions.rows as ResolvableVersion[], 'ATTENDANCE', onDate, id)?.config_json);
    } catch {
      allowed = null; // chính sách xung đột: không giới hạn, lỗi chính sách đã báo ở bảng công
    }
    result.set(id, allowed);
  }
  return result;
}

/**
 * Số liệu công đã khoá của nhiều nhân viên trong một kỳ công (một lượt truy vấn cho cả nhóm).
 * Đơn nghỉ: chỉ đơn APPROVED; nếu dòng công đã ghi danh sách đơn nghỉ lúc tính (`calculation_snapshot.leaveIds`) thì chỉ
 * lấy các đơn đó (đơn duyệt sau khi khoá công không làm đổi số đã khoá).
 */
export async function loadPayrollTimesheetFactsBatch(
  db: Db,
  tenant: string,
  timesheetPeriodId: string,
  employeeIds: readonly string[],
): Promise<Map<string, PayrollTimesheetFacts>> {
  const ids = [...new Set(employeeIds)];
  const result = new Map<string, PayrollTimesheetFacts>();
  if (!ids.length) return result;
  const rows = await db.query(
    `SELECT employee_id, to_char(work_date,'YYYY-MM-DD') AS work_date, shift_id, scheduled_minutes, worked_minutes, paid_minutes, ot_minutes,
            late_minutes, early_leave_minutes, workday_units, status, is_manually_adjusted, calculation_snapshot, business_trip_request_id,
            to_jsonb(timesheets)->'sources' AS sources
       FROM hrm_schema.timesheets
      WHERE tenant_id=$1 AND period_id=$2 AND employee_id = ANY($3::uuid[])
      ORDER BY employee_id, work_date`,
    [tenant, timesheetPeriodId, ids],
  );
  if (!rows.rowCount) {
    for (const id of ids) result.set(id, { employeeId: id, days: [], totals: summarizePayrollTimesheet([]) });
    return result;
  }
  const dates = rows.rows.map((r) => r.work_date as string).sort();
  const from = dates[0];
  const to = dates[dates.length - 1];
  // Hạn mức lần đi muộn + về sớm theo chính sách hiệu lực vào ngày cuối kỳ công.
  const allowance = await loadLateEarlyAllowance(db, tenant, to, ids);
  // Ngày vắng cả ca chỉ tính khi nhân sự đã xác nhận; kỳ cũ chưa có dòng xác nhận nào thì tính như trước.
  const absentStatus = await absentDayStatuses(db, tenant, ids, from, to);
  // Cùng nguồn đơn nghỉ với màn Bảng công (loadBoard), thêm nhóm tính lương của loại nghỉ.
  const leaves = await db.query(
    `SELECT r.id AS request_id, r.employee_id, to_char(d.work_date,'YYYY-MM-DD') AS work_date, d.quantity, d.paid_minutes,
            t.name AS reason_name, COALESCE(t.paid, true) AS paid, COALESCE(t.is_annual, false) AS is_annual, false AS legacy,
            COALESCE((to_jsonb(t)->>'comp_off')::boolean, false) AS comp_off, to_jsonb(t)->>'payroll_category' AS payroll_category
       FROM hrm_schema.leave_requests r
       JOIN hrm_schema.leave_request_days d ON d.request_id = r.id AND d.tenant_id = r.tenant_id
       LEFT JOIN hrm_schema.leave_types t ON t.id = r.leave_type_id AND t.tenant_id = r.tenant_id
      WHERE r.tenant_id=$1 AND r.employee_id = ANY($2::uuid[]) AND r.status='APPROVED' AND d.work_date BETWEEN $3::date AND $4::date
     UNION ALL
     SELECT r.id, r.employee_id, to_char(g.d,'YYYY-MM-DD'), 1, 0,
            t.name, COALESCE(t.paid, true), COALESCE(t.is_annual, false), true,
            COALESCE((to_jsonb(t)->>'comp_off')::boolean, false), to_jsonb(t)->>'payroll_category'
       FROM hrm_schema.leave_requests r
       LEFT JOIN hrm_schema.leave_types t ON t.id = r.leave_type_id AND t.tenant_id = r.tenant_id
       CROSS JOIN LATERAL generate_series(GREATEST(r.from_date,$3::date), LEAST(r.to_date,$4::date), interval '1 day') g(d)
      WHERE r.tenant_id=$1 AND r.employee_id = ANY($2::uuid[]) AND r.status='APPROVED' AND r.from_date<=$4::date AND r.to_date>=$3::date
        AND NOT EXISTS(SELECT 1 FROM hrm_schema.leave_request_days d WHERE d.request_id = r.id)`,
    [tenant, ids, from, to],
  );
  const shiftIds = [...new Set(rows.rows.map((r) => r.shift_id as string | null).filter((id): id is string => Boolean(id)))];
  const shifts = new Map<string, BoardShiftDef>();
  if (shiftIds.length) {
    const res = await db.query(
      `SELECT id, code, name, start_time, end_time, break_start_time, break_end_time, cross_midnight, break_minutes, grace_late_minutes, grace_early_minutes
         FROM hrm_schema.shift_definitions WHERE tenant_id=$1 AND id = ANY($2::uuid[])`,
      [tenant, shiftIds],
    );
    for (const r of res.rows) shifts.set(r.id as string, mapShiftRow(r));
  }
  const key = (employeeId: string, date: string) => `${employeeId}|${date}`;
  const leavesByDay = new Map<string, { board: BoardLeaveInput; fact: PayrollLeaveFact }[]>();
  for (const r of leaves.rows) {
    const k = key(r.employee_id, r.work_date);
    const list = leavesByDay.get(k) ?? [];
    const board: BoardLeaveInput = {
      requestId: r.request_id,
      reasonName: r.reason_name ?? null,
      paid: r.paid !== false,
      annual: r.is_annual === true,
      compOff: r.comp_off === true,
      days: Number(r.quantity),
      paidMinutes: Number(r.paid_minutes ?? 0),
      legacy: r.legacy === true,
    };
    list.push({
      board,
      fact: {
        requestId: board.requestId,
        category: leavePayrollCategory({
          payrollCategory: r.payroll_category,
          isAnnual: board.annual,
          compOff: board.compOff,
          paid: board.paid,
        }),
        days: board.days,
        paidMinutes: board.paidMinutes,
      },
    });
    leavesByDay.set(k, list);
  }
  const daysByEmployee = new Map<string, PayrollTimesheetDay[]>();
  for (const row of rows.rows) {
    const employeeId = row.employee_id as string;
    const date = row.work_date as string;
    const snapshot = (row.calculation_snapshot ?? {}) as Record<string, unknown>;
    const used = Array.isArray(snapshot.leaveIds) ? new Set((snapshot.leaveIds as unknown[]).map(String)) : null;
    const dayLeaves = (leavesByDay.get(key(employeeId, date)) ?? []).filter(
      (l) => !used || l.board.legacy || used.has(l.board.requestId),
    );
    const board = storedDay(date, row, shifts, dayLeaves.map((l) => l.board), null, undefined);
    const list = daysByEmployee.get(employeeId) ?? [];
    list.push({
      date,
      status: board.status,
      kind: board.kind,
      // Số phút lấy nguyên từ dòng đã khoá (giống tổng của công thức cũ), chỉ trạng thái lấy theo Bảng công.
      scheduledMinutes: Number(row.scheduled_minutes || 0),
      workedMinutes: Number(row.worked_minutes || 0),
      paidMinutes: Number(row.paid_minutes || 0),
      workdayUnits: Number(row.workday_units || 0),
      lateMinutes: Number(row.late_minutes || 0),
      earlyLeaveMinutes: Number(row.early_leave_minutes || 0),
      otMinutes: Number(row.ot_minutes || 0),
      weightedOtMinutes: Number(snapshot.weightedOtMinutes || 0),
      leaves: dayLeaves.map((l) => l.fact),
      ...(board.halfDayAbsent ? { halfDay: board.halfDayAbsent } : {}),
      ...(board.gapMinutes || board.absentMinutes
        ? (() => {
            const status = absentStatus.get(key(employeeId, date));
            const counted = !status || status === 'CONFIRMED';
            return {
              gapMinutes: board.gapMinutes ?? 0,
              absentMinutes: counted ? (board.absentMinutes ?? 0) : 0,
              absentDays: counted ? (board.absentDays ?? 0) : 0,
            };
          })()
        : {}),
      ...(board.absence
        ? {
            absence: {
              paidMinutes: board.absence.paidMinutes,
              unpaidMinutes: board.absence.unpaidMinutes,
            },
          }
        : {}),
    });
    daysByEmployee.set(employeeId, list);
  }
  for (const id of ids) {
    const days = daysByEmployee.get(id) ?? [];
    result.set(id, {
      employeeId: id,
      days,
      totals: summarizePayrollTimesheet(days, { lateEarlyAllowedPerPeriod: allowance.get(id) ?? null }),
    });
  }
  return result;
}

/** Số liệu công đã khoá của một nhân viên trong kỳ công. */
export async function loadPayrollTimesheetFacts(
  db: Db,
  tenant: string,
  timesheetPeriodId: string,
  employeeId: string,
): Promise<PayrollTimesheetFacts> {
  return (await loadPayrollTimesheetFactsBatch(db, tenant, timesheetPeriodId, [employeeId])).get(employeeId)!;
}
