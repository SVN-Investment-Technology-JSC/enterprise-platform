import { BadRequestException } from '@nestjs/common';
import type { Pool } from 'pg';
import { HALF_DAY_TRIP_MINUTES } from '../domain/timesheet-day.js';
import { requireUuid } from './hrm-validation.js';

/**
 * Nguồn tự động cho Lịch biểu của core: đơn nghỉ và đơn công tác đã duyệt, sinh nhật, ngày lễ. Chỉ đọc.
 *
 * Hình dạng trả về PHẢI khớp `HrmCalendarFeed` trong `packages/contracts/calendar` (contracts-calendar). HRM chưa khai báo
 * phụ thuộc vào gói đó nên kiểu được chép lại ở đây; khi thêm phụ thuộc thì thay bằng `import type`.
 */
export interface HrmCalendarFeedData {
  readonly leaves: readonly {
    readonly requestId: string;
    readonly userId: string;
    readonly fromDate: string;
    readonly toDate: string;
    readonly halfDay: boolean;
    readonly leaveTypeName: string | null;
    readonly paid: boolean;
  }[];
  readonly trips: readonly {
    readonly requestId: string;
    readonly userId: string;
    readonly fromDate: string;
    readonly toDate: string;
    readonly halfDay: boolean;
    readonly destination: string | null;
    readonly projectName: string | null;
  }[];
  readonly birthdays: readonly {
    readonly userId: string;
    readonly date: string;
  }[];
  readonly holidays: readonly {
    readonly date: string;
    readonly name: string;
    readonly paid: boolean;
  }[];
}

export const CALENDAR_FEED_MAX_USER_IDS = 300;
export const CALENDAR_FEED_MAX_DAYS = 100;

export interface CalendarFeedQuery {
  readonly from: string;
  readonly to: string;
  readonly userIds: readonly string[];
}

const DAY_MS = 86_400_000;

function badRequest(code: string, message: string): never {
  throw new BadRequestException({ code, message });
}

/** yyyy-mm-dd hợp lệ theo lịch (từ chối 2026-02-30); trả về mốc UTC 00:00 của ngày đó. */
function dayMs(value: unknown, field: string): number {
  const match =
    typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
  if (match) {
    const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
    const ms = Date.UTC(y, m - 1, d);
    const check = new Date(ms);
    if (
      check.getUTCFullYear() === y &&
      check.getUTCMonth() === m - 1 &&
      check.getUTCDate() === d
    )
      return ms;
  }
  return badRequest(
    'INVALID_DATE',
    `${field}: ngày phải có dạng yyyy-mm-dd và hợp lệ.`,
  );
}

const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** `?from&to&userIds=a,b,c` (userIds bắt buộc, uuid, tối đa 300; khoảng tối đa 100 ngày). Sai là 400 tiếng Việt. */
export function parseCalendarFeedQuery(
  from: unknown,
  to: unknown,
  userIds: string | readonly string[] | undefined,
): CalendarFeedQuery {
  const fromMs = dayMs(from, 'from');
  const toMs = dayMs(to, 'to');
  if (fromMs > toMs)
    badRequest(
      'INVALID_RANGE',
      'Ngày bắt đầu (from) không được sau ngày kết thúc (to).',
    );
  if ((toMs - fromMs) / DAY_MS + 1 > CALENDAR_FEED_MAX_DAYS)
    badRequest(
      'RANGE_TOO_LARGE',
      `Khoảng thời gian tối đa ${CALENDAR_FEED_MAX_DAYS} ngày.`,
    );
  const raw = (Array.isArray(userIds) ? userIds : [userIds ?? ''])
    .flatMap((part) => String(part).split(','))
    .map((value) => value.trim())
    .filter(Boolean);
  if (!raw.length)
    badRequest(
      'USER_IDS_REQUIRED',
      'userIds là bắt buộc (id người dùng, cách nhau bởi dấu phẩy).',
    );
  const unique = [
    ...new Set(raw.map((id) => requireUuid(id, 'userIds').toLowerCase())),
  ];
  if (unique.length > CALENDAR_FEED_MAX_USER_IDS)
    badRequest(
      'TOO_MANY_USER_IDS',
      `Chỉ xem tối đa ${CALENDAR_FEED_MAX_USER_IDS} người dùng mỗi lần.`,
    );
  return { from: isoDay(fromMs), to: isoDay(toMs), userIds: unique };
}

const isLeapYear = (year: number) =>
  (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

/**
 * Các ngày sinh nhật (yyyy-mm-dd) của người sinh ngày `day` tháng `month` rơi trong [from, to] (đã kiểm hợp lệ). Xử lý khoảng
 * qua hai năm. Sinh ngày 29/02: năm không nhuận tính vào 28/02. Không lộ năm sinh: chỉ dùng tháng và ngày.
 */
export function birthdayDatesInRange(
  month: number,
  day: number,
  from: string,
  to: string,
): string[] {
  const out: string[] = [];
  const fromYear = Number(from.slice(0, 4));
  const toYear = Number(to.slice(0, 4));
  for (let year = fromYear; year <= toYear; year += 1) {
    const d = month === 2 && day === 29 && !isLeapYear(year) ? 28 : day;
    const date = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    if (date >= from && date <= to) out.push(date);
  }
  return out;
}

/**
 * Nghỉ nửa ngày: đơn một ngày mà số ngày nghỉ của ngày đó dưới 1 (leave_request_days.quantity, cùng nguồn với bảng công,
 * 0,5 cho nửa ngày). Đơn cũ không có chi tiết ngày: loại tính theo ngày thì lấy `duration` (<= 0,5), còn lại lấy khoảng
 * giờ từ - đến (<= 4 giờ).
 */
export function isHalfDayLeave(input: {
  fromDate: string;
  toDate: string;
  dayQuantity: number | null;
  unit: string | null;
  duration: number | null;
  intervalMinutes: number | null;
}): boolean {
  if (input.fromDate !== input.toDate) return false;
  if (input.dayQuantity !== null) return input.dayQuantity < 0.99;
  if (input.unit === 'DAYS' || input.unit === null) {
    if (input.duration !== null) return input.duration <= 0.5;
  }
  return (
    input.intervalMinutes !== null &&
    input.intervalMinutes > 0 &&
    input.intervalMinutes <= HALF_DAY_TRIP_MINUTES
  );
}

/**
 * Công tác nửa ngày: đơn một ngày có khoảng giờ không quá 4 giờ (cùng ngưỡng với bảng công, `HALF_DAY_TRIP_MINUTES`).
 * Đơn cũ chưa có giờ thì xem `days_count` (<= 0,5).
 */
export function isHalfDayTrip(input: {
  fromDate: string;
  toDate: string;
  intervalMinutes: number | null;
  daysCount: number | null;
}): boolean {
  if (input.fromDate !== input.toDate) return false;
  if (input.intervalMinutes !== null)
    return (
      input.intervalMinutes > 0 &&
      input.intervalMinutes <= HALF_DAY_TRIP_MINUTES
    );
  return (
    input.daysCount !== null && input.daysCount > 0 && input.daysCount <= 0.5
  );
}

export const minutesBetween = (fromAt: unknown, toAt: unknown): number | null => {
  const a = fromAt ? Date.parse(String(fromAt)) : NaN;
  const b = toAt ? Date.parse(String(toAt)) : NaN;
  return Number.isFinite(a) && Number.isFinite(b) && b > a
    ? Math.round((b - a) / 60_000)
    : null;
};

export const numberOrNull = (value: unknown): number | null => {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

/**
 * Đọc nguồn lịch cho các user được hỏi. Chỉ đơn đã duyệt (APPROVED; đơn bị huỷ hoặc huỷ phê duyệt đã đổi trạng thái nên
 * không còn). User chưa có hồ sơ nhân viên bị bỏ qua. Không trả lý do chi tiết, mô tả đơn hay dữ liệu lương.
 */
export async function loadCalendarFeed(
  db: Pick<Pool, 'query'>,
  tenantId: string,
  query: CalendarFeedQuery,
): Promise<HrmCalendarFeedData> {
  const { from, to, userIds } = query;
  const holidaysPromise = db.query(
    `SELECT to_char(work_date,'YYYY-MM-DD') AS date, name, paid
       FROM hrm_schema.work_calendar
      WHERE tenant_id=$1 AND day_kind='HOLIDAY' AND work_date BETWEEN $2::date AND $3::date
      ORDER BY work_date`,
    [tenantId, from, to],
  );
  const peopleRes = await db.query(
    `SELECT d.employee_id::text AS employee_id, d.user_id::text AS user_id,
            to_char(d.date_of_birth,'MM-DD') AS birth_md,
            (d.employment_status NOT IN ('RESIGNED','TERMINATED')) AS working
       FROM hrm_schema.employee_directory d
      WHERE d.tenant_id=$1 AND d.user_id = ANY($2::uuid[]) AND d.deleted_at IS NULL`,
    [tenantId, [...userIds]],
  );
  const people = peopleRes.rows as {
    employee_id: string;
    user_id: string;
    birth_md: string | null;
    working: boolean;
  }[];
  const userOf = new Map(people.map((p) => [p.employee_id, p.user_id]));
  const employeeIds = [...userOf.keys()];

  const birthdays: { userId: string; date: string }[] = [];
  for (const person of people) {
    const md = person.birth_md
      ? /^(\d{2})-(\d{2})$/.exec(person.birth_md)
      : null;
    if (!md || !person.working) continue;
    for (const date of birthdayDatesInRange(
      Number(md[1]),
      Number(md[2]),
      from,
      to,
    ))
      birthdays.push({ userId: person.user_id, date });
  }
  birthdays.sort(
    (a, b) => a.date.localeCompare(b.date) || a.userId.localeCompare(b.userId),
  );

  const [leavesRes, tripsRes, holidaysRes] = await Promise.all([
    employeeIds.length
      ? db.query(
          `SELECT r.id::text AS id, r.employee_id::text AS employee_id,
                  to_char(r.from_date,'YYYY-MM-DD') AS from_date, to_char(r.to_date,'YYYY-MM-DD') AS to_date,
                  COALESCE(NULLIF(t.name,''), NULLIF(to_jsonb(r)->>'reason_name','')) AS leave_type_name,
                  COALESCE(t.paid, true) AS paid, t.unit, r.duration,
                  (SELECT SUM(d.quantity) FROM hrm_schema.leave_request_days d
                    WHERE d.request_id = r.id AND d.tenant_id = r.tenant_id) AS day_quantity,
                  to_jsonb(r)->>'from_at' AS from_at, to_jsonb(r)->>'to_at' AS to_at
             FROM hrm_schema.leave_requests r
             LEFT JOIN hrm_schema.leave_types t ON t.id = r.leave_type_id AND t.tenant_id = r.tenant_id
            WHERE r.tenant_id=$1 AND r.employee_id = ANY($2::uuid[]) AND r.status='APPROVED' AND r.deleted_at IS NULL
              AND r.from_date <= $4::date AND r.to_date >= $3::date
            ORDER BY r.from_date, r.id`,
          [tenantId, employeeIds, from, to],
        )
      : { rows: [] as Record<string, unknown>[] },
    employeeIds.length
      ? db.query(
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
            WHERE b.tenant_id=$1 AND b.employee_id = ANY($2::uuid[]) AND b.status='APPROVED'
              AND b.from_date <= $4::date AND b.to_date >= $3::date
            ORDER BY b.from_date, b.id`,
          [tenantId, employeeIds, from, to],
        )
      : { rows: [] as Record<string, unknown>[] },
    holidaysPromise,
  ]);

  const leaves = leavesRes.rows.map((r) => {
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
      paid: r.paid !== false,
    };
  });
  const trips = tripsRes.rows.map((r) => {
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
    };
  });
  const holidays = holidaysRes.rows.map((r) => ({
    date: String(r.date),
    name: String(r.name),
    paid: r.paid === true,
  }));
  return { leaves, trips, birthdays, holidays };
}
