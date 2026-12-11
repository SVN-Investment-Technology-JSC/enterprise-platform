import { BadRequestException, ConflictException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { lifecycleAudit } from './hrm-lifecycle.js';

type Db = Pick<PoolClient, 'query'>;

/**
 * Xác nhận ngày vắng cả ca (bảng `absent_day_confirmations`, migration 0107): ngày có ca, không chấm công và không đơn nào phủ.
 * Ghi nhận khi tính công; nhân sự xác nhận là vắng thật (không lương, không phép) hoặc xử lý bằng đơn vắng mặt / giải trình hộ.
 * Còn dòng PENDING thì không khoá được kỳ công. Xem docs/hrm-don-vang-mat.md.
 */
export type AbsentDayStatus = 'PENDING' | 'CONFIRMED' | 'RESOLVED';

export interface AbsentDayRow {
  readonly id: string;
  readonly employeeId: string;
  readonly employeeCode: string;
  readonly employeeName: string;
  readonly departmentName: string | null;
  readonly date: string;
  readonly shiftName: string | null;
  /** Giờ bắt đầu / kết thúc của ca (HH:mm), để mở form đơn vắng mặt cả ca. */
  readonly shiftStart: string | null;
  readonly shiftEnd: string | null;
  readonly absentMinutes: number;
  readonly status: AbsentDayStatus;
  readonly confirmedAt: string | null;
}

let tableReady = false;
/** Tenant đã chạy migration 0107 chưa; chỉ nhớ kết quả "đã có". */
export async function absentDayTableReady(db: Db): Promise<boolean> {
  if (tableReady) return true;
  const res = await db.query(`SELECT to_regclass('hrm_schema.absent_day_confirmations') IS NOT NULL AS ok`);
  tableReady = res.rows[0]?.ok === true;
  return tableReady;
}

/**
 * Đồng bộ danh sách ngày vắng cả ca của một kỳ công sau khi tính công: ngày vắng mới thành PENDING, ngày đã xác nhận giữ nguyên,
 * ngày từng RESOLVED mà lại vắng thì PENDING lại, ngày không còn vắng (đã có đơn phủ hoặc có chấm công) thành RESOLVED.
 */
export async function syncAbsentDayConfirmations(db: Db, tenant: string, periodId: string): Promise<void> {
  if (!(await absentDayTableReady(db))) return;
  await db.query(
    `INSERT INTO hrm_schema.absent_day_confirmations (tenant_id, employee_id, work_date, period_id, shift_id, absent_minutes)
     SELECT t.tenant_id, t.employee_id, t.work_date, t.period_id, t.shift_id,
            GREATEST(0, COALESCE((t.calculation_snapshot->'unauthorized'->>'absentMinutes')::numeric, 0))::int
       FROM hrm_schema.timesheets t
      WHERE t.tenant_id=$1 AND t.period_id=$2
        AND COALESCE((t.calculation_snapshot->'unauthorized'->>'absentDays')::numeric, 0) > 0
     ON CONFLICT (tenant_id, employee_id, work_date) DO UPDATE SET
       period_id = EXCLUDED.period_id, shift_id = EXCLUDED.shift_id, absent_minutes = EXCLUDED.absent_minutes,
       status = CASE WHEN hrm_schema.absent_day_confirmations.status = 'RESOLVED' THEN 'PENDING' ELSE hrm_schema.absent_day_confirmations.status END,
       confirmed_by = CASE WHEN hrm_schema.absent_day_confirmations.status = 'RESOLVED' THEN NULL ELSE hrm_schema.absent_day_confirmations.confirmed_by END,
       confirmed_at = CASE WHEN hrm_schema.absent_day_confirmations.status = 'RESOLVED' THEN NULL ELSE hrm_schema.absent_day_confirmations.confirmed_at END,
       resolved_at = NULL, updated_at = now()`,
    [tenant, periodId],
  );
  await db.query(
    `UPDATE hrm_schema.absent_day_confirmations c SET status='RESOLVED', resolved_at=now(), updated_at=now()
      WHERE c.tenant_id=$1 AND c.status IN ('PENDING','CONFIRMED')
        AND c.work_date BETWEEN (SELECT from_date FROM hrm_schema.timesheet_periods WHERE tenant_id=$1 AND id=$2)
                            AND (SELECT to_date FROM hrm_schema.timesheet_periods WHERE tenant_id=$1 AND id=$2)
        AND NOT EXISTS (
          SELECT 1 FROM hrm_schema.timesheets t
           WHERE t.tenant_id=c.tenant_id AND t.period_id=$2 AND t.employee_id=c.employee_id AND t.work_date=c.work_date
             AND COALESCE((t.calculation_snapshot->'unauthorized'->>'absentDays')::numeric, 0) > 0)`,
    [tenant, periodId],
  );
}

/** Số ngày vắng cả ca còn chờ xác nhận trong khoảng ngày (0 khi bảng chưa có). */
export async function pendingAbsentDayCount(db: Db, tenant: string, from: string, to: string): Promise<number> {
  if (!(await absentDayTableReady(db))) return 0;
  const res = await db.query(
    `SELECT count(*)::int AS n FROM hrm_schema.absent_day_confirmations WHERE tenant_id=$1 AND status='PENDING' AND work_date BETWEEN $2::date AND $3::date`,
    [tenant, from, to],
  );
  return Number(res.rows[0]?.n ?? 0);
}

/** Thông báo chặn chốt: "còn N ngày vắng cả ca chờ xác nhận". */
export function pendingAbsentDayMessage(count: number): string {
  return `còn ${count} ngày vắng cả ca chờ xác nhận`;
}

export async function listAbsentDays(
  db: Db,
  tenant: string,
  range: { from: string; to: string },
  filter: { status?: string; employeeId?: string } = {},
): Promise<{ rows: AbsentDayRow[]; counts: Record<AbsentDayStatus, number> }> {
  const counts: Record<AbsentDayStatus, number> = { PENDING: 0, CONFIRMED: 0, RESOLVED: 0 };
  if (!(await absentDayTableReady(db))) return { rows: [], counts };
  const status = ['PENDING', 'CONFIRMED', 'RESOLVED'].includes(filter.status ?? '') ? filter.status : null;
  const res = await db.query(
    `SELECT c.id, c.employee_id, d.employee_code, d.full_name, d.department_name, to_char(c.work_date,'YYYY-MM-DD') AS work_date,
            s.name AS shift_name, to_char(s.start_time,'HH24:MI') AS shift_start, to_char(s.end_time,'HH24:MI') AS shift_end, c.absent_minutes, c.status, c.confirmed_at
       FROM hrm_schema.absent_day_confirmations c
       LEFT JOIN hrm_schema.employee_directory d ON d.tenant_id=c.tenant_id AND d.employee_id=c.employee_id
       LEFT JOIN hrm_schema.shift_definitions s ON s.tenant_id=c.tenant_id AND s.id=c.shift_id
      WHERE c.tenant_id=$1 AND c.work_date BETWEEN $2::date AND $3::date AND ($4::uuid IS NULL OR c.employee_id=$4::uuid)
      ORDER BY c.work_date, d.full_name NULLS LAST, c.employee_id`,
    [tenant, range.from, range.to, filter.employeeId ?? null],
  );
  const rows: AbsentDayRow[] = [];
  for (const r of res.rows) {
    counts[r.status as AbsentDayStatus]++;
    if (status && r.status !== status) continue;
    rows.push({
      id: r.id,
      employeeId: r.employee_id,
      employeeCode: String(r.employee_code ?? ''),
      employeeName: String(r.full_name ?? ''),
      departmentName: r.department_name ?? null,
      date: r.work_date,
      shiftName: r.shift_name ?? null,
      shiftStart: r.shift_start ?? null,
      shiftEnd: r.shift_end ?? null,
      absentMinutes: Number(r.absent_minutes ?? 0),
      status: r.status,
      confirmedAt: r.confirmed_at ? new Date(r.confirmed_at).toISOString() : null,
    });
  }
  return { rows, counts };
}

/**
 * Xác nhận (PENDING → CONFIRMED) hoặc mở lại (CONFIRMED → PENDING) các ngày vắng; `ids` rỗng với `all` là mọi dòng đang chờ trong tháng.
 * Không đổi được khi tháng đã chốt công.
 */
export async function setAbsentDayStatus(
  db: Db,
  tenant: string,
  actorId: string,
  range: { month: string; from: string; to: string },
  action: 'CONFIRM' | 'REOPEN',
  target: { ids?: readonly string[]; all?: boolean },
): Promise<number> {
  if (!(await absentDayTableReady(db))) throw new BadRequestException('Chưa có dữ liệu ngày vắng cả ca');
  const periods = await db.query(
    `SELECT id, status FROM hrm_schema.timesheet_periods WHERE tenant_id=$1 AND from_date<=$3::date AND to_date>=$2::date ORDER BY (status='LOCKED') DESC, from_date LIMIT 1`,
    [tenant, range.from, range.to],
  );
  const period = periods.rows[0] as { id: string; status: string } | undefined;
  if (period?.status === 'LOCKED') throw new ConflictException(`Tháng ${range.month} đã chốt công, không đổi được xác nhận`);
  const ids = [...new Set((target.ids ?? []).map(String))];
  if (!ids.length && !target.all) throw new BadRequestException('Chọn ít nhất một ngày vắng để xử lý');
  const from = action === 'CONFIRM' ? 'PENDING' : 'CONFIRMED';
  const to = action === 'CONFIRM' ? 'CONFIRMED' : 'PENDING';
  const res = await db.query(
    `UPDATE hrm_schema.absent_day_confirmations
        SET status=$4::text, confirmed_by=CASE WHEN $4::text='CONFIRMED' THEN $5::uuid ELSE NULL END,
            confirmed_at=CASE WHEN $4::text='CONFIRMED' THEN now() ELSE NULL END, updated_at=now()
      WHERE tenant_id=$1 AND status=$3::text AND work_date BETWEEN $2::date AND $6::date
        AND ($7::boolean OR id = ANY($8::uuid[]))
      RETURNING id`,
    [tenant, range.from, from, to, actorId, range.to, target.all === true && !ids.length, ids],
  );
  if (period)
    await lifecycleAudit(db, tenant, actorId, action === 'CONFIRM' ? 'ABSENT_DAYS_CONFIRMED' : 'ABSENT_DAYS_REOPENED', period.id, {
      month: range.month,
      count: res.rowCount,
    });
  return res.rowCount ?? 0;
}

/** Trạng thái xác nhận của các ngày vắng cả ca (khoá `employeeId|date`), để tính lương chỉ lấy ngày đã xác nhận. */
export async function absentDayStatuses(
  db: Db,
  tenant: string,
  employeeIds: readonly string[],
  from: string,
  to: string,
): Promise<Map<string, AbsentDayStatus>> {
  const out = new Map<string, AbsentDayStatus>();
  if (!employeeIds.length || !(await absentDayTableReady(db))) return out;
  const res = await db.query(
    `SELECT employee_id, to_char(work_date,'YYYY-MM-DD') AS work_date, status FROM hrm_schema.absent_day_confirmations
      WHERE tenant_id=$1 AND employee_id = ANY($2::uuid[]) AND work_date BETWEEN $3::date AND $4::date`,
    [tenant, employeeIds, from, to],
  );
  for (const r of res.rows) out.set(`${r.employee_id}|${r.work_date}`, r.status);
  return out;
}
