import { assertQuotaOnApprove } from './hrm-request-quota.js';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { CreateOtRequestPayload } from '@enterprise-platform/contracts-hrm';
import {
  assertOpenDate,
  isoDate,
  lockEmployee,
  resolvePolicy,
  dayKindOf,
  isUnassignedSunday,
  shiftForDate,
} from './hrm-time.js';
import { localMinutesOfDay } from './hrm-leave-day-preview.js';
import { requireDate } from './hrm-validation.js';
import { assertNoRequestOverlap, employeeShiftWindowOf, tripBlocksOtByShift } from './hrm-request-overlap.js';
import { syncOvertimeBlocks } from './hrm-overtime-blocks.js';
import { assertQuotaOnCreate } from './hrm-request-quota.js';
import { assertRequestWithinMonth } from './hrm-request-month.js';
import { assertRequestTiming } from './hrm-request-time-rules.js';
import { attachRequestToOverlappingTrips } from './hrm-request-project-links.js';
import {
  computeOvertimeTime,
  deriveOvertimeTime,
  loadRequestShiftDays,
  resolveRequestRange,
} from './hrm-request-time.js';

/**
 * Phần của đơn OT mà việc kiểm tra và tính hệ số cần: nhân viên, ngày và giờ làm thêm.
 * Lý do (danh mục) và mô tả (tự do) không ảnh hưởng đến kiểm tra này; loại OT cũng do hệ thống suy ra, không nhận từ client.
 */
export interface OtScheduleInput {
  readonly employeeId: string;
  readonly workDate: string;
  readonly startTime: string;
  readonly endTime: string;
  readonly plannedMinutes: number;
}

/** Thời gian của đơn OT khi tạo: "từ ngày giờ đến ngày giờ" (ưu tiên) hoặc cách cũ (ngày + giờ + số phút). */
export type OtCreateInput = Pick<CreateOtRequestPayload, 'employeeId'> &
  Partial<
    Pick<
      CreateOtRequestPayload,
      'fromAt' | 'toAt' | 'workDate' | 'startTime' | 'endTime' | 'plannedMinutes' | 'nextDayRest'
    >
  >;

/**
 * Chốt lịch OT từ dữ liệu client. Gửi `fromAt`/`toAt` thì server suy ra ngày làm (ngày bắt đầu), giờ bắt đầu, giờ
 * kết thúc và số phút theo múi giờ tenant; ngược lại bắt buộc đủ các trường cũ.
 */
export async function resolveOtSchedule(
  db: PoolClient,
  tenant: string,
  body: OtCreateInput,
): Promise<{ schedule: OtScheduleInput; fromAt: string | null; toAt: string | null }> {
  if (body.fromAt !== undefined || body.toAt !== undefined) {
    const { timezone, fromMs, toMs } = await resolveRequestRange(
      db,
      tenant,
      body.employeeId,
      body.fromAt,
      body.toAt,
    );
    // OT chỉ được nằm ngoài ca của nhân viên ở mọi ngày mà khoảng chạm vào; lỗi chỉ rõ đoạn trùng.
    const shifts = await loadRequestShiftDays(db, tenant, body.employeeId, fromMs, toMs, timezone);
    const timing = computeOvertimeTime(shifts, fromMs, toMs, timezone);
    if (timing.errors.length) throw new BadRequestException(timing.errors[0]);
    return {
      schedule: { employeeId: body.employeeId, ...deriveOvertimeTime(fromMs, toMs, timezone) },
      fromAt: new Date(fromMs).toISOString(),
      toAt: new Date(toMs).toISOString(),
    };
  }
  if (
    typeof body.workDate !== 'string' ||
    typeof body.startTime !== 'string' ||
    typeof body.endTime !== 'string' ||
    typeof body.plannedMinutes !== 'number'
  )
    throw new BadRequestException('Cần nhập thời gian làm thêm: từ ngày giờ đến ngày giờ.');
  return {
    schedule: {
      employeeId: body.employeeId,
      workDate: body.workDate,
      startTime: body.startTime,
      endTime: body.endTime,
      plannedMinutes: body.plannedMinutes,
    },
    fromAt: null,
    toAt: null,
  };
}

/** Lý do đã chọn từ danh mục (đã qua `resolveRequestReason`) và mô tả tự do của đơn OT. */
export interface OtReasonInput {
  readonly reasonId: string;
  readonly reasonName: string;
  /** Bản chụp "có lương" của lý do lúc tạo đơn; OT không lương không cộng vào bảng công. */
  readonly paid: boolean;
  /** Mô tả tự do (cột reason cũ); null nếu để trống. */
  readonly description: string | null;
  /** Hệ số tăng ca của lý do (cấu hình động); có thì thay hệ số theo chính sách OT, null = theo chính sách. */
  readonly rateMultiplier?: number | null;
}

/**
 * Kiểm tra đơn OT theo chính sách OT hiệu lực và suy ra loại OT, hệ số.
 * - Loại ngày (làm việc / nghỉ hằng tuần hoặc theo lịch phân ca / lễ) lấy từ `dayKindOf`; ban đêm theo khung giờ của chính sách.
 * - Một đơn không được vắt qua ranh giới ngày/đêm hay đổi loại ngày: người dùng tách thành nhiều đơn để áp đúng hệ số.
 * - Ngày làm việc: OT phải nằm ngoài ca của nhân viên. Tạo mới (không có `excludeId`) còn kiểm tra không chồng ngày nghỉ, công tác.
 * Trả về `kind` (WEEKDAY, WEEKEND, HOLIDAY, NIGHT) và `rate` (ot_rate_multiplier) để lưu vào đơn.
 */
export async function validateOt(
  db: PoolClient,
  tenant: string,
  body: OtScheduleInput,
  excludeId?: string,
  /** Mốc tuyệt đối của đơn mới (nếu có): dùng để kiểm tra chồng đơn theo giờ thay vì theo ngày. */
  window?: { fromAt: string | null; toAt: string | null },
  /**
   * Sửa / gửi lại đơn đang chờ (`excludeId` là chính đơn đó): vẫn kiểm tra trùng nghỉ phép, công tác như khi tạo đơn,
   * chỉ bỏ qua chính đơn này. Mặc định (bước duyệt) không kiểm tra lại trùng.
   */
  options: { revise?: boolean } = {},
) {
  requireDate(body.workDate, 'workDate');
  const minutes = (time: string) => {
    if (!/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(time))
      throw new BadRequestException('Giờ OT không hợp lệ');
    return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
  };
  const start = minutes(body.startTime),
    end = minutes(body.endTime),
    duration = (end - start + 1440) % 1440;
  if (!duration || duration !== body.plannedMinutes)
    throw new BadRequestException('Số phút OT phải khớp giờ đăng ký');
  await assertOpenDate(db, tenant, body.workDate);
  const policy = await resolvePolicy(
    db,
    tenant,
    'OT',
    body.workDate,
    body.employeeId,
  );
  if (!policy)
    throw new BadRequestException(
      'Cần chính sách OT có hiệu lực trước khi đăng ký',
    );
  const config = policy.config_json;
  for (const field of [
    'dailyLimitMinutes',
    'weeklyLimitMinutes',
    'monthlyLimitMinutes',
    'yearlyLimitMinutes',
  ])
    // null (hoặc không khai báo) là không giới hạn; có giá trị thì phải là số phút nguyên không âm.
    if (
      config[field] != null &&
      (!Number.isInteger(config[field]) || Number(config[field]) < 0)
    )
      throw new BadRequestException(`Chính sách OT có giới hạn ${field} không hợp lệ`);
  // Loại ngày nhận biết lịch phân ca (ngày nghỉ/lễ theo lịch), rồi mới tới lịch làm việc chung và ngày nghỉ hằng tuần.
  let dayKind =
    (await dayKindOf(db, tenant, body.workDate, body.employeeId)) || 'WORK';
  let policyTimeZone = 'Asia/Ho_Chi_Minh';
  if (dayKind === 'WORK') {
    // OT phải nằm ngoài ca làm việc của chính nhân viên ngày đó.
    const attendance = await resolvePolicy(
      db,
      tenant,
      'ATTENDANCE',
      body.workDate,
      body.employeeId,
    );
    const timeZone = String(
      attendance?.config_json?.timezone || 'Asia/Ho_Chi_Minh',
    );
    policyTimeZone = timeZone;
    const shift = await shiftForDate(
      db,
      tenant,
      body.employeeId,
      body.workDate,
      timeZone,
    );
    // Chủ nhật chưa phân ca là ngày trống: OT tính như ngày nghỉ hằng tuần (khớp bảng công).
    if (!shift && isUnassignedSunday(body.workDate, dayKind, false)) dayKind = 'OFF';
    if (shift) {
      const shiftStart = localMinutesOfDay(shift.window.start, timeZone);
      const shiftEnd =
        shiftStart +
        (Date.parse(shift.window.end) - Date.parse(shift.window.start)) / 60000;
      for (const offset of [0, 1440])
        if (
          start + offset < shiftEnd &&
          start + offset + duration > shiftStart
        )
          throw new BadRequestException(
            'Giờ làm thêm nằm trong ca làm việc của bạn; OT chỉ được đăng ký ngoài ca',
          );
    }
  }
  const nightStart = Number(config.nightStartMinute ?? 1320),
    nightEnd = Number(config.nightEndMinute ?? 360);
  if (
    !Number.isInteger(nightStart) ||
    !Number.isInteger(nightEnd) ||
    nightStart <= nightEnd ||
    nightStart > 1439 ||
    nightEnd < 0
  )
    throw new BadRequestException('Khung giờ OT đêm không hợp lệ');
  let nightMinutes = 0;
  for (let i = 0; i < duration; i++) {
    const m = (start + i) % 1440;
    if (m >= nightStart || m < nightEnd) nightMinutes++;
  }
  let nextDayKind = dayKind;
  if (end < start && end > 0) {
    const tomorrow = new Date(body.workDate + 'T00:00:00Z');
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    const date = tomorrow.toISOString().slice(0, 10);
    await assertOpenDate(db, tenant, date);
    // Đơn qua nửa đêm là MỘT đơn tính theo cả khoảng thời gian đã duyệt (ví dụ 22:00 đến 02:00 là 4 giờ), có thể trộn giờ
    // ngày và giờ đêm; phần sau 00:00 theo loại ngày của ngày hôm sau.
    nextDayKind = (await dayKindOf(db, tenant, date, body.employeeId)) || 'WORK';
  }
  // Công tác tính theo giờ phân ca: OT chỉ bị chặn khi chồng giờ ca của nhân viên trong ngày công tác (OT bắt đầu sau khi hết ca
  // được nhận; ngày không có ca như cuối tuần thì OT cả ngày).
  const shiftOf = employeeShiftWindowOf(db, tenant, body.employeeId);
  // Tạo đơn mới: OT không được trùng ngày nghỉ phép hoặc công tác (đang chờ / đã duyệt).
  // Bước duyệt (có excludeId) không kiểm tra lại để đơn cũ tồn đọng vẫn xử lý được; sửa đơn thì kiểm tra như tạo mới.
  if (!excludeId || options.revise)
    await assertNoRequestOverlap(db, tenant, body.employeeId, {
      kind: 'ot',
      fromAt: window?.fromAt ?? null,
      toAt: window?.toAt ?? null,
      fromDate: body.workDate,
      toDate:
        end < start && end > 0
          ? new Date(Date.parse(body.workDate + 'T00:00:00Z') + 86400000)
              .toISOString()
              .slice(0, 10)
          : body.workDate,
    }, { timeZone: policyTimeZone, shiftOf, ...(excludeId ? { excludeRequestId: excludeId } : {}) });
  // Đơn công tác không cho OT (allow_ot=false) chỉ chặn khi giờ OT chồng giờ ca của nhân viên trong ngày công tác (tripBusyWindowsByShift).
  // from_at/to_at đọc qua to_jsonb để chạy được trên tenant chưa có migration 0047.
  const trips = await db.query(
    `SELECT to_char(from_date,'YYYY-MM-DD') AS from_date, to_char(to_date,'YYYY-MM-DD') AS to_date,
            to_jsonb(bt)->>'from_at' AS from_at, to_jsonb(bt)->>'to_at' AS to_at
       FROM hrm_schema.business_trip_requests bt
      WHERE tenant_id=$1 AND employee_id=$2 AND status IN ('PENDING','APPROVED') AND allow_ot=false
        AND daterange(from_date,to_date,'[]') && daterange($3::date,$3::date+CASE WHEN $4::boolean THEN 1 ELSE 0 END,'[]')`,
    [tenant, body.employeeId, body.workDate, end < start && end > 0],
  );
  const otWindow =
    window?.fromAt && window?.toAt
      ? { from: Date.parse(window.fromAt), to: Date.parse(window.toAt) }
      : null;
  const otToDate =
    end < start && end > 0
      ? new Date(Date.parse(body.workDate + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10)
      : body.workDate;
  let blockedTrip = false;
  for (const trip of trips.rows) {
    const blocks = await tripBlocksOtByShift(
      trip,
      { fromDate: body.workDate, toDate: otToDate, from: otWindow?.from ?? NaN, to: otWindow?.to ?? NaN },
      shiftOf,
    );
    if (blocks) {
      blockedTrip = true;
      break;
    }
  }
  if (blockedTrip)
    throw new BadRequestException(
      'Đơn công tác trong thời gian này không cho phép OT',
    );
  // Hệ số theo từng phút: phút ban đêm dùng hệ số đêm (kèm loại ngày), phút ban ngày dùng hệ số ngày thường / nghỉ / lễ;
  // đơn trộn giờ ngày và đêm hoặc qua nửa đêm lấy hệ số bình quân theo số phút (làm tròn 2 chữ số như cột lưu).
  const rateKey = (kindOfDay: string, night: boolean) =>
    night
      ? kindOfDay === 'HOLIDAY'
        ? 'nightHolidayRate'
        : kindOfDay === 'OFF'
          ? 'nightOffRate'
          : 'nightRate'
      : kindOfDay === 'HOLIDAY'
        ? 'holidayRate'
        : kindOfDay === 'OFF'
          ? 'offRate'
          : 'weekdayRate';
  let weighted = 0;
  for (let i = 0; i < duration; i++) {
    const absolute = start + i;
    const m = absolute % 1440;
    const night = m >= nightStart || m < nightEnd;
    const dayOfMinute = absolute >= 1440 ? nextDayKind : dayKind;
    const key = rateKey(dayOfMinute, night);
    // Chính sách chưa khai báo hệ số đêm của ngày nghỉ / lễ (không bắt buộc): lấy mức cao hơn giữa hệ số đêm và hệ số ngày nghỉ / lễ.
    const configured =
      config[key] ??
      (key === 'nightOffRate'
        ? Math.max(Number(config.nightRate), Number(config.offRate))
        : key === 'nightHolidayRate'
          ? Math.max(Number(config.nightRate), Number(config.holidayRate))
          : undefined);
    const value = Number(configured);
    if (!Number.isFinite(value) || value < 1 || value > 10)
      throw new BadRequestException('Hệ số OT chưa được cấu hình hợp lệ');
    weighted += value;
  }
  const kind =
    nightMinutes * 2 >= duration
      ? 'NIGHT'
      : dayKind === 'HOLIDAY'
        ? 'HOLIDAY'
        : dayKind === 'OFF'
          ? 'WEEKEND'
          : 'WEEKDAY';
  const rate = duration > 0 ? Math.round((weighted / duration) * 100) / 100 : NaN;
  if (!Number.isFinite(rate) || rate < 1 || rate > 10)
    throw new BadRequestException('Hệ số OT chưa được cấu hình hợp lệ');
  const duplicate = await db.query(
    `SELECT id FROM hrm_schema.ot_requests WHERE tenant_id=$1 AND employee_id=$2 AND status IN ('PENDING','APPROVED') AND ($4::uuid IS NULL OR id<>$4) AND
    tsrange(work_date+start_time,work_date+end_time+CASE WHEN end_time<=start_time THEN interval '1 day' ELSE interval '0 day' END,'[)') && tsrange($3::date+$5::time,$3::date+$6::time+CASE WHEN $6::time<=$5::time THEN interval '1 day' ELSE interval '0 day' END,'[)')`,
    [
      tenant,
      body.employeeId,
      body.workDate,
      excludeId || null,
      body.startTime,
      body.endTime,
    ],
  );
  if (duplicate.rowCount)
    throw new ConflictException('Trùng thời gian đăng ký OT');
  const totals = await db.query(
    `WITH requested AS (SELECT $3::date+$5::time AS starts,$3::date+$6::time+CASE WHEN $6::time<=$5::time THEN interval '1 day' ELSE interval '0 day' END AS ends),
    dates AS (SELECT starts::date AS date FROM requested UNION SELECT (ends-interval '1 microsecond')::date FROM requested),
    windows AS (SELECT DISTINCT unit,date_trunc(unit,date::timestamp) AS starts,date_trunc(unit,date::timestamp)+('1 '||unit)::interval AS ends FROM dates CROSS JOIN (VALUES('day'),('week'),('month'),('year')) u(unit)),
    events AS (SELECT work_date+start_time AS starts,work_date+end_time+CASE WHEN end_time<=start_time THEN interval '1 day' ELSE interval '0 day' END AS ends FROM hrm_schema.ot_requests WHERE tenant_id=$1 AND employee_id=$2 AND status IN ('PENDING','APPROVED') AND ($4::uuid IS NULL OR id<>$4) UNION ALL SELECT starts,ends FROM requested)
    SELECT w.unit,COALESCE(sum(GREATEST(0,extract(epoch FROM LEAST(e.ends,w.ends)-GREATEST(e.starts,w.starts)))/60),0) AS total FROM windows w LEFT JOIN events e ON e.starts<w.ends AND e.ends>w.starts GROUP BY w.unit,w.starts,w.ends`,
    [
      tenant,
      body.employeeId,
      body.workDate,
      excludeId || null,
      body.startTime,
      body.endTime,
    ],
  );
  const limits: Record<string, string> = {
    day: 'dailyLimitMinutes',
    week: 'weeklyLimitMinutes',
    month: 'monthlyLimitMinutes',
    year: 'yearlyLimitMinutes',
  };
  for (const row of totals.rows)
    if (
      config[limits[row.unit]] != null &&
      Number(row.total) > Number(config[limits[row.unit]])
    )
      throw new BadRequestException(
        `Vượt giới hạn OT ${row.unit} (kể cả đơn chờ duyệt)`,
      );
  return { policyId: policy.id, kind, rate, duration };
}
/**
 * Tạo đơn OT. `reason` là lý do đã chọn từ danh mục (+ mô tả tự do) do handler tạo đơn xác định qua `resolveRequestReason`;
 * không truyền thì đơn không gắn lý do (reason_id null, có lương) và mô tả lấy từ `body.reason` kiểu cũ nếu có.
 */
/**
 * Chốt thời gian, loại và hệ số của một đơn OT theo đúng quy tắc khi tạo đơn. `reviseOf`: đang sửa / gửi lại chính đơn
 * đó (bỏ qua nó khi so trùng giờ, cộng giới hạn và so trùng nghỉ phép, công tác). Gọi trong giao dịch.
 */
export async function prepareOvertime(
  db: PoolClient,
  tenant: string,
  input: OtCreateInput,
  reviseOf?: string,
) {
  await lockEmployee(db, tenant, input.employeeId);
  const { schedule, fromAt, toAt } = await resolveOtSchedule(db, tenant, input);
  const rule = await validateOt(db, tenant, schedule, reviseOf, { fromAt, toAt }, { revise: Boolean(reviseOf) });
  const nextDayRest = input.nextDayRest ?? 'NONE';
  if (!['NONE', 'HALF', 'FULL'].includes(nextDayRest))
    throw new BadRequestException('Nghỉ ngày kế tiếp chỉ nhận NONE, HALF hoặc FULL');
  return { schedule, fromAt, toAt, rule, nextDayRest };
}

export async function createOvertime(
  db: PoolClient,
  tenant: string,
  input: OtCreateInput,
  reason?: OtReasonInput,
) {
  const { schedule: body, fromAt, toAt, rule } = await prepareOvertime(db, tenant, input);
  const legacy = (input as { reason?: unknown }).reason;
  const description = reason
    ? reason.description
    : typeof legacy === 'string'
      ? legacy.trim()
      : null;
  const params = [
    tenant,
    body.employeeId,
    body.workDate,
    body.startTime,
    body.endTime,
    rule.duration,
    rule.kind,
    reason?.rateMultiplier ?? rule.rate,
    // Cột reason NOT NULL: mô tả để trống lưu chuỗi rỗng.
    description ?? '',
    reason?.reasonId ?? null,
    reason?.reasonName ?? null,
    reason?.paid ?? true,
    rule.policyId,
  ];
  const rateSource = reason?.rateMultiplier != null ? 'REASON' : 'POLICY';
  // Cột from_at/to_at (migration 0047) chỉ ghi khi đơn gửi theo từ ngày giờ đến ngày giờ.
  const result = fromAt
    ? await db.query(
        `INSERT INTO hrm_schema.ot_requests (tenant_id,employee_id,work_date,start_time,end_time,planned_minutes,ot_type,ot_rate_multiplier,reason,reason_id,reason_name,paid,policy_version_id,from_at,to_at,rate_source) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
        [...params, fromAt, toAt, rateSource],
      )
    : await db.query(
        `INSERT INTO hrm_schema.ot_requests (tenant_id,employee_id,work_date,start_time,end_time,planned_minutes,ot_type,ot_rate_multiplier,reason,reason_id,reason_name,paid,policy_version_id,rate_source) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
        [...params, rateSource],
      );
  // Ngày nghỉ sau ca xuyên đêm (chỉ ghi khi khác mặc định); dùng để phân loại làm thêm / ca đêm khi duyệt.
  const nextDayRest = input.nextDayRest ?? 'NONE';
  if (!['NONE', 'HALF', 'FULL'].includes(nextDayRest))
    throw new BadRequestException('Nghỉ ngày kế tiếp chỉ nhận NONE, HALF hoặc FULL');
  if (nextDayRest !== 'NONE') {
    const withRest = await db.query(
      `UPDATE hrm_schema.ot_requests SET next_day_rest=$3 WHERE tenant_id=$1 AND id=$2 RETURNING *`,
      [tenant, result.rows[0].id, nextDayRest],
    );
    return withRest.rows[0];
  }
  return result.rows[0];
}
/**
 * Mốc giờ tuyệt đối của đơn OT khi duyệt: ưu tiên cột from_at/to_at; đơn cũ (chưa có cột) suy ra từ ngày làm + giờ bắt đầu
 * và số phút theo giờ Việt Nam (UTC+7, không có giờ mùa hè).
 */
function approvalWindowOf(ot: Record<string, unknown>): { fromAt: string | null; toAt: string | null } {
  if (ot.from_at && ot.to_at) return { fromAt: new Date(String(ot.from_at)).toISOString(), toAt: new Date(String(ot.to_at)).toISOString() };
  const day = isoDate(ot.work_date);
  const time = String(ot.start_time ?? '').slice(0, 5);
  const minutes = Number(ot.planned_minutes);
  const from = Date.parse(`${day}T${time}:00+07:00`);
  if (!Number.isFinite(from) || !Number.isFinite(minutes) || minutes <= 0) return { fromAt: null, toAt: null };
  return { fromAt: new Date(from).toISOString(), toAt: new Date(from + minutes * 60000).toISOString() };
}

export async function approveOvertime(
  db: PoolClient,
  tenant: string,
  actor: string,
  id: string,
) {
  const result = await db.query(
    `SELECT * FROM hrm_schema.ot_requests WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,
    [tenant, id],
  );
  const ot = result.rows[0];
  if (!ot) throw new NotFoundException('Không tìm thấy đơn OT');
  if (ot.status === 'APPROVED') return ot;
  if (ot.status !== 'PENDING')
    throw new ConflictException('Đơn OT không còn chờ duyệt');
  await lockEmployee(db, tenant, ot.employee_id);
  await assertQuotaOnApprove(db, tenant, 'ot', ot);
  const rule = await validateOt(
    db,
    tenant,
    {
      employeeId: ot.employee_id,
      workDate: isoDate(ot.work_date),
      startTime: ot.start_time,
      endTime: ot.end_time,
      plannedMinutes: ot.planned_minutes,
    },
    id,
    // Duyệt phải so giờ OT với giờ ca/công tác như lúc tạo đơn; thiếu mốc giờ thì công tác không cho OT chặn cả ngày.
    approvalWindowOf(ot),
  );
  // Lý do còn hệ số riêng lúc duyệt thì dùng hệ số của lý do (cấu hình có thể đổi từ lúc tạo đơn đến lúc duyệt); không thì theo chính sách OT.
  const reasonRate = ot.reason_id
    ? (
        await db.query(
          `SELECT rate_multiplier FROM hrm_schema.request_reasons WHERE tenant_id=$1 AND id=$2`,
          [tenant, ot.reason_id],
        )
      ).rows[0]?.rate_multiplier
    : null;
  const rate = reasonRate == null ? rule.rate : Number(reasonRate);
  const updated = await db.query(
    `UPDATE hrm_schema.ot_requests SET status='APPROVED',approved_minutes=planned_minutes,ot_rate_multiplier=$4,policy_version_id=$5,rate_source=$6,ot_type=$7,approved_by=$3,approved_at=now(),updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *`,
    [tenant, id, actor, rate, rule.policyId, reasonRate == null ? 'POLICY' : 'REASON', rule.kind],
  );
  // Phân loại làm thêm / ca đêm theo chính sách của tháng (không ghi gì khi quy tắc chưa bật).
  await syncOvertimeBlocks(db, tenant, actor, id, updated.rows[0]);
  return updated.rows[0];
}

export const MAX_OT_GROUP_RANGES = 10;

export interface OtGroupRange {
  readonly fromAt?: string;
  readonly toAt?: string;
  readonly nextDayRest?: 'NONE' | 'HALF' | 'FULL';
}

/** Đọc danh sách khoảng bổ sung từ nội dung gửi lên; sai hình dạng thì từ chối cả đơn. */
export function parseOtGroupRanges(value: unknown): OtGroupRange[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new BadRequestException('Danh sách khoảng làm thêm bổ sung không hợp lệ');
  if (value.length + 1 > MAX_OT_GROUP_RANGES)
    throw new BadRequestException(`Một đơn làm thêm chỉ có tối đa ${MAX_OT_GROUP_RANGES} khoảng`);
  const text = (v: unknown) => (typeof v === 'string' && v.length <= 40 ? v : undefined);
  return value.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item))
      throw new BadRequestException(`Khoảng làm thêm ${index + 2} không hợp lệ`);
    const r = item as Record<string, unknown>;
    const rest = r.nextDayRest === 'HALF' || r.nextDayRest === 'FULL' ? r.nextDayRest : 'NONE';
    return { fromAt: text(r.fromAt), toAt: text(r.toAt), nextDayRest: rest };
  });
}

function labelled(error: unknown, label: string): unknown {
  if (!(error instanceof HttpException)) return error;
  const response = error.getResponse();
  const raw = typeof response === 'string' ? response : (response as { message?: unknown }).message ?? error.message;
  const message = `${label}: ${Array.isArray(raw) ? raw.join('; ') : String(raw)}`;
  return new HttpException(typeof response === 'string' ? message : { ...(response as object), message }, error.getStatus());
}

/**
 * Tạo đơn làm thêm một khoảng hoặc nhiều khoảng trong CÙNG một giao dịch của người gọi: một khoảng không hợp lệ thì giao
 * dịch bị hủy và không khoảng nào được tạo. Khoảng chính nối quy trình duyệt do `submitHrmRequest` lo (và kiểm tra khoảng
 * chính ở đó); các khoảng bổ sung có `group_id` của khoảng chính, không có quy trình riêng. Mỗi khoảng giữ nextDayRest riêng.
 */
export async function createOvertimeGroup(
  db: PoolClient,
  tenant: string,
  actor: string,
  input: OtCreateInput,
  reason: OtReasonInput | undefined,
  extra: readonly OtGroupRange[],
  opts: { requestTypeLabel: string; afterCreate?: (row: Record<string, unknown>) => Promise<Record<string, unknown>> },
) {
  const grouped = extra.length > 0;
  const guard = async <T>(index: number, work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      throw grouped ? labelled(error, `Khoảng làm thêm ${index + 1}`) : error;
    }
  };
  let leader: Record<string, unknown> = await guard(0, () => createOvertime(db, tenant, input, reason));
  if (grouped) {
    await db.query(`UPDATE hrm_schema.ot_requests SET group_id=id WHERE tenant_id=$1 AND id=$2`, [tenant, leader.id]);
    leader = { ...leader, group_id: leader.id };
  }
  if (opts.afterCreate) leader = await opts.afterCreate(leader);
  for (const [i, range] of extra.entries()) {
    await guard(i + 1, async () => {
      let row: Record<string, unknown> = await createOvertime(
        db,
        tenant,
        { employeeId: input.employeeId, fromAt: range.fromAt, toAt: range.toAt, nextDayRest: range.nextDayRest },
        reason,
      );
      await db.query(`UPDATE hrm_schema.ot_requests SET group_id=$3 WHERE tenant_id=$1 AND id=$2`, [tenant, row.id, leader.id]);
      row = { ...row, group_id: leader.id };
      if (opts.afterCreate) row = await opts.afterCreate(row);
      assertRequestWithinMonth('ot', row);
      await assertQuotaOnCreate(db, tenant, 'ot', row);
      await assertRequestTiming(db, tenant, 'ot', row);
      await attachRequestToOverlappingTrips(db, {
        tenantId: tenant,
        kind: 'ot',
        requestId: row.id as string,
        employeeId: String(row.employee_id),
        initiatedBy: actor,
        requestTypeLabel: opts.requestTypeLabel,
        status: String(row.status),
      });
    });
  }
  return leader;
}

/** Các khoảng khác trong nhóm của đơn (khoá theo thứ tự id); đơn không thuộc nhóm thì trả rỗng. */
async function otGroupMembers(db: PoolClient, tenant: string, id: string) {
  const head = await db.query(`SELECT group_id FROM hrm_schema.ot_requests WHERE tenant_id=$1 AND id=$2`, [tenant, id]);
  const groupId = head.rows[0]?.group_id as string | null | undefined;
  if (!groupId) return [];
  const members = await db.query(
    `SELECT id,status FROM hrm_schema.ot_requests WHERE tenant_id=$1 AND group_id=$2 ORDER BY id FOR UPDATE`,
    [tenant, groupId],
  );
  return members.rows.filter((m) => m.id !== id) as { id: string; status: string }[];
}

/**
 * Duyệt một đơn làm thêm; đơn thuộc nhóm nhiều khoảng thì mọi khoảng đang chờ duyệt của nhóm được duyệt cùng lúc trong
 * một giao dịch (khoảng được thao tác xử lý trước, lỗi của nó dừng cả nhóm).
 */
export async function approveOvertimeGroup(db: PoolClient, tenant: string, actor: string, id: string) {
  const others = await otGroupMembers(db, tenant, id);
  const result = await approveOvertime(db, tenant, actor, id);
  for (const member of others) {
    if (member.status === 'PENDING') await approveOvertime(db, tenant, actor, member.id);
  }
  return result;
}

/** Từ chối (hoặc hủy) các khoảng còn chờ duyệt cùng nhóm với đơn đã được xử lý. */
export async function cascadeOvertimeGroupStatus(
  db: PoolClient,
  tenant: string,
  actor: string,
  id: string,
  target: 'REJECTED' | 'CANCELLED',
) {
  const others = await otGroupMembers(db, tenant, id);
  const pending = others.filter((m) => m.status === 'PENDING' || m.status === 'PEER_CONFIRMED').map((m) => m.id);
  if (!pending.length) return;
  await db.query(
    `UPDATE hrm_schema.ot_requests SET status=$3,approved_by=$4,updated_at=now() WHERE tenant_id=$1 AND id = ANY($2::uuid[])`,
    [tenant, pending, target, actor],
  );
}
