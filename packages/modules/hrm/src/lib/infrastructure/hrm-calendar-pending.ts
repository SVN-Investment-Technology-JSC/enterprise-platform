import type { Pool } from 'pg';
import {
  isHalfDayLeave,
  isHalfDayTrip,
  minutesBetween,
  numberOrNull,
  type CalendarFeedQuery,
} from './hrm-calendar-feed.js';
import { pendingDirectApproverNames } from './hrm-direct-approver-names.js';

/**
 * Đơn CHƯA duyệt cho cột "Chờ duyệt" của Lịch biểu (core). Hình dạng khớp `HrmCalendarPending` trong
 * `packages/contracts/calendar`; kiểu chép lại ở đây vì HRM chưa phụ thuộc gói đó (như `HrmCalendarFeedData`).
 */
export interface HrmCalendarPendingData {
  readonly leaves: readonly {
    readonly requestId: string;
    readonly userId: string;
    readonly fromDate: string;
    readonly toDate: string;
    readonly halfDay: boolean;
    readonly leaveTypeName: string | null;
    readonly approverNames: readonly string[];
  }[];
  readonly trips: readonly {
    readonly requestId: string;
    readonly userId: string;
    readonly fromDate: string;
    readonly toDate: string;
    readonly halfDay: boolean;
    /** Nơi đến, cùng cột và cách lấy với feed đã duyệt (không lý do, không nội dung chi tiết). */
    readonly destination: string | null;
    /** Chỉ để làm nơi đến dự phòng như tiêu đề công tác đã duyệt ("Công tác: <dự án>" khi chưa có nơi đến). */
    readonly projectName: string | null;
    readonly approverNames: readonly string[];
  }[];
}

/** Trần số đơn mỗi loại mỗi lần (cột chỉ để nắm tình hình, không thay màn Duyệt đơn). */
export const CALENDAR_PENDING_LIMIT = 300;

/**
 * Đơn nghỉ và đơn công tác ở trạng thái chờ duyệt (`PENDING`) của các user được hỏi, chồng lên khoảng [from, to]. Chỉ đọc.
 * Không trả lý do, nơi đến, dự án hay dữ liệu lương. Người đang chờ duyệt chỉ có với đơn duyệt trực tiếp (quản lý hoặc
 * chức danh chỉ định); đơn duyệt theo quy trình để trống. Lỗi khi tra người duyệt không làm hỏng cả danh sách.
 */
export async function loadPendingCalendarRequests(
  db: Pick<Pool, 'query'>,
  tenantId: string,
  query: CalendarFeedQuery,
): Promise<HrmCalendarPendingData> {
  const { from, to, userIds } = query;
  const peopleRes = await db.query(
    `SELECT d.employee_id::text AS employee_id, d.user_id::text AS user_id
       FROM hrm_schema.employee_directory d
      WHERE d.tenant_id=$1 AND d.user_id = ANY($2::uuid[]) AND d.deleted_at IS NULL`,
    [tenantId, [...userIds]],
  );
  const userOf = new Map(
    (peopleRes.rows as { employee_id: string; user_id: string }[]).map((p) => [p.employee_id, p.user_id]),
  );
  const employeeIds = [...userOf.keys()];
  if (!employeeIds.length) return { leaves: [], trips: [] };

  const [leavesRes, tripsRes] = await Promise.all([
    db.query(
      `SELECT r.id::text AS id, r.employee_id::text AS employee_id,
              to_char(r.from_date,'YYYY-MM-DD') AS from_date, to_char(r.to_date,'YYYY-MM-DD') AS to_date,
              COALESCE(NULLIF(t.name,''), NULLIF(to_jsonb(r)->>'reason_name','')) AS leave_type_name,
              t.unit, r.duration,
              (SELECT SUM(d.quantity) FROM hrm_schema.leave_request_days d
                WHERE d.request_id = r.id AND d.tenant_id = r.tenant_id) AS day_quantity,
              to_jsonb(r)->>'from_at' AS from_at, to_jsonb(r)->>'to_at' AS to_at
         FROM hrm_schema.leave_requests r
         LEFT JOIN hrm_schema.leave_types t ON t.id = r.leave_type_id AND t.tenant_id = r.tenant_id
        WHERE r.tenant_id=$1 AND r.employee_id = ANY($2::uuid[]) AND r.status='PENDING' AND r.deleted_at IS NULL
          AND r.from_date <= $4::date AND r.to_date >= $3::date
        ORDER BY r.from_date, r.id
        LIMIT ${CALENDAR_PENDING_LIMIT}`,
      [tenantId, employeeIds, from, to],
    ),
    db.query(
      `SELECT b.id::text AS id, b.employee_id::text AS employee_id,
              to_char(b.from_date,'YYYY-MM-DD') AS from_date, to_char(b.to_date,'YYYY-MM-DD') AS to_date,
              NULLIF(b.destination,'') AS destination, b.days_count,
              to_jsonb(b)->>'from_at' AS from_at, to_jsonb(b)->>'to_at' AS to_at,
              COALESCE(
                (SELECT string_agg(DISTINCT l.project_name, ', ') FROM hrm_schema.request_project_links l
                  WHERE l.tenant_id = b.tenant_id AND l.request_kind = 'business_trip' AND l.request_id = b.id
                    AND l.status IS DISTINCT FROM 'REJECTED' AND NULLIF(l.project_name,'') IS NOT NULL),
                NULLIF(b.project_name,'')) AS project_name
         FROM hrm_schema.business_trip_requests b
        WHERE b.tenant_id=$1 AND b.employee_id = ANY($2::uuid[]) AND b.status='PENDING'
          AND b.from_date <= $4::date AND b.to_date >= $3::date
        ORDER BY b.from_date, b.id
        LIMIT ${CALENDAR_PENDING_LIMIT}`,
      [tenantId, employeeIds, from, to],
    ),
  ]);

  const approversOf = async (kind: 'leave' | 'business_trip', rows: { id: unknown }[]) => {
    const map = new Map<string, readonly string[]>();
    if (!rows.length) return map;
    try {
      for (const item of await pendingDirectApproverNames(db as Pool, tenantId, kind)) map.set(item.requestId, item.names);
    } catch {
      // Chỉ là thông tin phụ: không tra được người duyệt thì vẫn liệt kê đơn.
    }
    return map;
  };
  const [leaveApprovers, tripApprovers] = await Promise.all([
    approversOf('leave', leavesRes.rows),
    approversOf('business_trip', tripsRes.rows),
  ]);

  return {
    leaves: leavesRes.rows.map((r) => {
      const fromDate = String(r.from_date);
      const toDate = String(r.to_date);
      return {
        requestId: String(r.id),
        userId: userOf.get(String(r.employee_id)) as string,
        fromDate,
        toDate,
        halfDay: isHalfDayLeave({
          fromDate,
          toDate,
          dayQuantity: numberOrNull(r.day_quantity),
          unit: (r.unit as string | null) ?? null,
          duration: numberOrNull(r.duration),
          intervalMinutes: minutesBetween(r.from_at, r.to_at),
        }),
        leaveTypeName: (r.leave_type_name as string | null) ?? null,
        approverNames: leaveApprovers.get(String(r.id)) ?? [],
      };
    }),
    trips: tripsRes.rows.map((r) => {
      const fromDate = String(r.from_date);
      const toDate = String(r.to_date);
      return {
        requestId: String(r.id),
        userId: userOf.get(String(r.employee_id)) as string,
        fromDate,
        toDate,
        halfDay: isHalfDayTrip({
          fromDate,
          toDate,
          intervalMinutes: minutesBetween(r.from_at, r.to_at),
          daysCount: numberOrNull(r.days_count),
        }),
        destination: (r.destination as string | null) ?? null,
        projectName: (r.project_name as string | null) ?? null,
        approverNames: tripApprovers.get(String(r.id)) ?? [],
      };
    }),
  };
}
