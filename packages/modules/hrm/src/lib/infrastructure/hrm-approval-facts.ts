import type { HrmApprovalFacts, HrmRequestKind } from '@enterprise-platform/contracts-hrm';
import { NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import { loadCalendarFeed } from './hrm-calendar-feed.js';
import { HRM_REQUEST_DATE_SQL, loadOrgFacts, managerUserIdsOf } from './hrm-chief-fallback.js';
import { loadMyLeaveBalances } from './hrm-my-leave.js';
import { HRM_REQUEST_TABLES } from './hrm-procedure-links.js';
import { hrmTransaction } from './hrm-transaction.js';

const MAX_AWAY = 20;

/** Dữ kiện để duyệt một đơn đang chờ. Nơi gọi PHẢI kiểm người gọi duyệt được đúng đơn này trước. */
export async function loadApprovalFacts(
  pool: Pool,
  tenantId: string,
  kind: HrmRequestKind,
  requestId: string,
): Promise<HrmApprovalFacts> {
  // Đơn nhiều khoản (`group_id` = mã khoản chính): tính từ ngày đầu đến ngày cuối của cả đơn.
  const request = (
    await pool.query(
      `SELECT r.employee_id::text AS employee_id, min(${HRM_REQUEST_DATE_SQL}) AS from_date, max(left(to_jsonb(r)->>'to_date', 10)) AS to_date
         FROM hrm_schema.${HRM_REQUEST_TABLES[kind]} r
        WHERE r.tenant_id = $1 AND r.status IN ('PENDING', 'PEER_CONFIRMED')
          AND (r.id = $2::uuid OR to_jsonb(r)->>'group_id' = $2::text)
        GROUP BY r.employee_id`,
      [tenantId, requestId],
    )
  ).rows[0] as { employee_id: string; from_date: string; to_date: string | null } | undefined;
  if (!request)
    throw new NotFoundException({ code: 'HRM_REQUEST_NOT_FOUND', message: 'Không tìm thấy đơn đang chờ duyệt.' });
  const from = request.from_date;
  return {
    annualLeave: kind === 'leave' ? await annualLeave(pool, tenantId, requestId, request.employee_id, Number(from.slice(0, 4))) : null,
    away:
      kind === 'leave' || kind === 'business_trip'
        ? await awayInTeam(pool, tenantId, request.employee_id, from, request.to_date ?? from)
        : [],
    overtime: kind === 'ot' ? await approvedOvertime(pool, tenantId, request.employee_id, from.slice(0, 7)) : null,
  };
}

async function annualLeave(
  pool: Pool,
  tenantId: string,
  requestId: string,
  employeeId: string,
  year: number,
): Promise<HrmApprovalFacts['annualLeave']> {
  const { summary } = await hrmTransaction(pool, (db) => loadMyLeaveBalances(db, tenantId, employeeId, year));
  if (!summary) return null;
  // `available` đã trừ mọi đơn đang chờ, kể cả đơn này: cộng lại phần của đơn này (đủ các khoản của nhóm).
  const pending = await pool.query(
    `SELECT COALESCE(sum(d.quantity), 0)::float AS days
       FROM hrm_schema.leave_requests r
       JOIN hrm_schema.leave_types t ON t.tenant_id = r.tenant_id AND t.id = r.leave_type_id AND t.is_annual
       JOIN hrm_schema.leave_request_days d ON d.tenant_id = r.tenant_id AND d.request_id = r.id
      WHERE r.tenant_id = $1 AND COALESCE(r.group_id, r.id) = $2 AND r.status = 'PENDING'
        AND extract(year FROM d.work_date)::int = $3`,
    [tenantId, requestId, year],
  );
  const thisRequest = Number(pending.rows[0].days);
  return { available: Math.round((summary.available + thisRequest) * 100) / 100, thisRequest };
}

/** Cùng nhóm = cùng quản lý trực tiếp. Chỉ trả tên, nghỉ hay công tác và ngày; không trả loại nghỉ, nơi đến, dự án. */
async function awayInTeam(
  pool: Pool,
  tenantId: string,
  employeeId: string,
  from: string,
  to: string,
): Promise<HrmApprovalFacts['away']> {
  const facts = await loadOrgFacts(pool, tenantId);
  const managers = managerUserIdsOf(facts, employeeId, from);
  const userIds = facts.employees.flatMap((e) =>
    e.userId && !e.inactive && e.employeeId !== employeeId && managerUserIdsOf(facts, e.employeeId, from).some((id) => managers.includes(id))
      ? [e.userId]
      : [],
  );
  if (!userIds.length) return [];
  const feed = await loadCalendarFeed(pool, tenantId, { from, to, userIds });
  const names = await pool.query(
    `SELECT user_id::text AS user_id, full_name FROM core_schema.employees WHERE tenant_id = $1 AND user_id = ANY($2::uuid[])`,
    [tenantId, userIds],
  );
  const nameOf = new Map(names.rows.map((row) => [row.user_id as string, row.full_name as string]));
  return [
    ...feed.leaves.map((leave) => ({ ...leave, kind: 'leave' as const })),
    ...feed.trips.map((trip) => ({ ...trip, kind: 'business_trip' as const })),
  ]
    .sort((a, b) => a.fromDate.localeCompare(b.fromDate))
    .slice(0, MAX_AWAY)
    .map(({ userId, kind, fromDate, toDate }) => ({ name: nameOf.get(userId) ?? '', kind, fromDate, toDate }));
}

async function approvedOvertime(
  pool: Pool,
  tenantId: string,
  employeeId: string,
  month: string,
): Promise<HrmApprovalFacts['overtime']> {
  const sum = await pool.query(
    `SELECT COALESCE(sum(approved_minutes), 0)::int AS minutes
       FROM hrm_schema.ot_requests
      WHERE tenant_id = $1 AND employee_id = $2 AND status = 'APPROVED' AND to_char(work_date, 'YYYY-MM') = $3`,
    [tenantId, employeeId, month],
  );
  return { month, approvedMinutes: Number(sum.rows[0].minutes) };
}
