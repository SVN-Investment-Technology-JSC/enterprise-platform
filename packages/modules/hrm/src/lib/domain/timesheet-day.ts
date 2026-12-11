/**
 * Quy tắc tính MỘT ngày công của một nhân viên, dùng chung cho bảng công xem trực tiếp (computeBoardDay) và cho
 * lúc tính công để chốt (calculateTimesheet). Hàm thuần: không đọc DB. Hai đường chỉ khác nhau ở cách NẠP dữ liệu,
 * còn số phút, trạng thái bất thường và số công đều do đây quyết định nên bảng và số chốt khớp theo cấu trúc.
 */
import { dayWorkUnits } from './standard-workdays.js';
import { earlyMinutesBefore, lateMinutesAfter } from './attendance-calculation.js';
import {
  splitAbsences,
  uncoveredGapMinutes,
  uncoveredRanges,
  shiftHalves,
  workedUncoveredMinutes,
  workedWithAbsences,
  type AbsenceBreakdown,
  type AbsenceInterval,
  type DayAbsenceInput,
} from './absence-day.js';

export type { AbsenceBreakdown, DayAbsenceInput } from './absence-day.js';

/** Khoảng thời gian [startMs, endMs) mà đơn nghỉ hoặc công tác đã duyệt bao phủ (đơn có từ ngày giờ đến ngày giờ). */
export interface CoveredInterval {
  startMs: number;
  endMs: number;
}

export interface DayShiftBounds {
  startMs: number;
  endMs: number;
  breakStartMs: number | null;
  breakEndMs: number | null;
  graceLateMinutes: number;
  graceEarlyMinutes: number;
}

export interface DayLeaveInput {
  /** Số ngày nghỉ rơi vào ngày này (0.5 cho nửa ngày). */
  days: number;
  /** Phút công hưởng lương (leave_request_days.paid_minutes). */
  paidMinutes: number;
  /** Khoảng nghỉ trong ngày; null với đơn cũ chưa có giờ. */
  interval: CoveredInterval | null;
  /** Đơn cũ không có chi tiết từng ngày: cần rà soát tay. */
  legacy?: boolean;
}

/** Công tác từ 4 giờ trở xuống trong một ngày tính nửa ngày (0,5), trên 4 giờ tính cả ngày (1). */
export const HALF_DAY_TRIP_MINUTES = 240;

export interface DayTripInput {
  /** Khoảng công tác trong ngày; null = cả ngày (đơn cũ chưa có giờ). */
  interval: CoveredInterval | null;
  /** Số phút công tác nằm trong ngày này (đã cắt theo ngày); thiếu thì lấy theo độ dài của khoảng. */
  dayMinutes?: number | null;
}

export interface DayOutcomeInput {
  off: boolean;
  holiday: boolean;
  holidayPaid: boolean;
  shift: DayShiftBounds | null;
  scheduledMinutes: number;
  workedMinutes: number;
  lateMinutes: number;
  earlyMinutes: number;
  firstInMs: number | null;
  lastOutMs: number | null;
  /** Mã bất thường thô từ calculateAttendance (NO_SHIFT, MISSING_OUT, OUT_WITHOUT_IN, ...). */
  anomalies: readonly string[];
  leaves: readonly DayLeaveInput[];
  trips: readonly DayTripInput[];
  /** Ngày có đơn tăng ca đã duyệt: không tính đi trễ / về sớm (giờ tăng ca tính theo số giờ của đơn). */
  hasOt?: boolean;
  /** Mọi sự kiện chấm công của ngày đều do chấm công tự động sinh: đơn nghỉ/công tác đã duyệt chèn lên phần tự động. */
  autoOnly?: boolean;
  /** Đoạn vắng mặt TRONG ca của đơn vắng mặt đã duyệt (xem absence-day.ts). */
  absences?: readonly DayAbsenceInput[];
  /**
   * Xét vắng không phép của ngày (khoảng trống giữa ca, ngày không chấm công). Mặc định xét; bảng công đặt false với ngày
   * chưa tới hoặc hôm nay (chưa hết ngày, chưa thể kết luận vắng).
   */
  evaluateAbsent?: boolean;
  /**
   * Quy tắc "đi trễ / về sớm quá N phút tính vắng nửa ca không phép" (cấu hình chính sách chấm công); null / thiếu = tắt.
   * Đi trễ quá `lateAfterMinutes` (sau ân hạn và sau phần đã được đơn phủ): nửa ca đầu là vắng không phép; về sớm quá
   * `earlyAfterMinutes`: nửa ca sau.
   */
  halfDay?: { lateAfterMinutes: number | null; earlyAfterMinutes: number | null };
  /** Các phiên chấm công vào-ra của ngày; cần khi có đơn vắng mặt để trừ/cộng đoạn vắng vào phút làm việc. */
  sessions?: readonly AbsenceInterval[];
}

export interface DayOutcome {
  paidMinutes: number;
  /** Bất thường làm ngày công thành ABNORMAL (chặn chốt công). */
  issues: string[];
  /** Phần ca đã được nghỉ/công tác bao phủ (phút, đã trừ giờ nghỉ trưa). */
  coveredMinutes: number;
  lateMinutes: number;
  earlyMinutes: number;
  /** Nghỉ/công tác đã bao phủ toàn bộ ca: lỗi chấm công chỉ còn là ghi chú. */
  fullyCovered: boolean;
  /** Số công của ngày: theo phút được trả lương, nhưng ngày công tác lấy theo đăng ký của phiếu (cả ngày 1, nửa ngày 0,5). */
  workdayUnits: number;
  /**
   * Phút làm việc của ngày để lưu: bằng `workedMinutes` đầu vào khi không có đơn vắng mặt; khi có thì đã trừ đoạn vắng không
   * tính công và cộng đoạn vắng tính công.
   */
  workedMinutes: number;
  /** Phút vắng có phép theo từng nhóm; null khi ngày không có đơn vắng mặt trong ca. */
  absence: AbsenceBreakdown | null;
  /**
   * Vắng không phép ngoài đi trễ / về sớm: khoảng trống giữa ca (có chấm công nhưng ra rồi vào lại, không có đơn) và ngày có ca
   * không chấm công, không có đơn phủ. `absentDays` là phần ngày vắng (1 = cả ca, 0,5 = nửa ca). Cả hai bằng 0 ở ngày bình thường.
   */
  gapMinutes: number;
  absentMinutes: number;
  absentDays: number;
  /**
   * Khoảng giờ trong ca chưa có đơn phủ để gợi ý "Tạo đơn vắng mặt": đi trễ (sau ân hạn), về sớm (sau ân hạn), khoảng trống giữa
   * ca, hoặc cả ca không chấm công. Rỗng khi không có.
   */
  suggestedAbsences: { startMs: number; endMs: number; kind: 'LATE' | 'EARLY' | 'GAP' | 'ABSENT' }[];
  /**
   * Vắng nửa ca không phép do đi trễ / về sớm quá ngưỡng (null khi tắt hoặc không vượt). `extraMinutes` là phút chấm công trong nửa ca
   * bị coi là vắng (đã cộng vào vắng không phép và trừ khỏi phút trả lương).
   */
  halfDay: { late: boolean; early: boolean; extraMinutes: number } | null;
}

const MINUTE = 60000;
const overlap = (a: number, b: number, c: number, d: number) => Math.max(0, Math.min(b, d) - Math.max(a, c));

/** Hợp các khoảng (đã sắp theo đầu) để không tính trùng khi nghỉ và công tác chồng nhau. */
function mergeIntervals(list: CoveredInterval[]): CoveredInterval[] {
  const sorted = list
    .filter((i) => i.endMs > i.startMs)
    .sort((a, b) => a.startMs - b.startMs);
  const out: CoveredInterval[] = [];
  for (const i of sorted) {
    const last = out[out.length - 1];
    if (last && i.startMs <= last.endMs) last.endMs = Math.max(last.endMs, i.endMs);
    else out.push({ ...i });
  }
  return out;
}

/** Phút làm việc của khoảng [a,b) trong ca (đã trừ giờ nghỉ trưa). */
function workMinutesIn(shift: DayShiftBounds, a: number, b: number): number {
  const start = Math.max(a, shift.startMs);
  const end = Math.min(b, shift.endMs);
  if (end <= start) return 0;
  const breakMs =
    shift.breakStartMs != null && shift.breakEndMs != null
      ? overlap(start, end, shift.breakStartMs, shift.breakEndMs)
      : 0;
  return Math.max(0, Math.round((end - start - breakMs) / MINUTE));
}

/**
 * Phút ca đã được nghỉ/công tác bao phủ.
 *  - Công tác: tính theo số giờ công tác trong ngày; từ 4 giờ trở xuống là nửa ngày (0,5 ca), trên 4 giờ là cả ngày (1 ca);
 *    đơn cũ không có giờ tính cả ngày. Ngày công tác được tính công tự động, không cần chấm công (nửa ngày còn lại vẫn chấm).
 *  - Nghỉ: đơn có khoảng giờ thì theo phần giao với ca; không có giờ thì >= 1 ngày là cả ca, ít hơn thì theo phút công hưởng lương.
 */
export function coveredMinutesOf(
  shift: DayShiftBounds | null,
  scheduledMinutes: number,
  leaves: readonly DayLeaveInput[],
  trips: readonly DayTripInput[],
): { minutes: number; intervals: CoveredInterval[]; wholeDay: boolean } {
  const intervals: CoveredInterval[] = [];
  const leaveIntervals: CoveredInterval[] = [];
  let wholeDay = false;
  let halfTrip = false;
  const halfTripIntervals: CoveredInterval[] = [];
  for (const t of trips) {
    if (!t.interval) {
      wholeDay = true;
      continue;
    }
    const minutes = t.dayMinutes ?? Math.round((t.interval.endMs - t.interval.startMs) / MINUTE);
    if (minutes <= 0) continue;
    intervals.push(t.interval);
    // Ca ngắn (thứ Bảy nửa ngày): đơn phủ trọn ca của ngày là cả ngày công tác, dù chỉ 4 giờ trở xuống.
    const coversWholeShift =
      shift !== null &&
      scheduledMinutes > 0 &&
      workMinutesIn(shift, t.interval.startMs, t.interval.endMs) >= scheduledMinutes - 1;
    if (minutes <= HALF_DAY_TRIP_MINUTES && !coversWholeShift) {
      halfTrip = true;
      halfTripIntervals.push(t.interval);
    } else wholeDay = true;
  }
  // Hai đơn công tác nửa ngày không chồng nhau trong cùng một ngày (sáng và chiều) là một ngày công tác trọn vẹn.
  if (mergeIntervals(halfTripIntervals).length >= 2) wholeDay = true;
  let fallback = 0;
  for (const l of leaves) {
    if (l.interval) {
      intervals.push(l.interval);
      leaveIntervals.push(l.interval);
    } else if (l.days >= 0.99) wholeDay = true;
    else fallback += l.paidMinutes;
  }
  if (wholeDay) return { minutes: scheduledMinutes, intervals, wholeDay: true };
  if (!shift) return { minutes: 0, intervals, wholeDay: false };
  const byLeave = mergeIntervals(leaveIntervals).reduce((n, i) => n + workMinutesIn(shift, i.startMs, i.endMs), 0);
  const tripHalf = halfTrip ? Math.round(scheduledMinutes / 2) : 0;
  return {
    minutes: Math.min(scheduledMinutes, byLeave + fallback + tripHalf),
    intervals: mergeIntervals(intervals),
    wholeDay: false,
  };
}

/** Dung sai (phút) khi so khoảng đơn một phần ngày với đúng nửa ca (cùng dung sai với tính số ngày của đơn nghỉ). */
export const HALF_DAY_TOLERANCE_MINUTES = 5;

/**
 * Phần ngày làm việc từ xa (đơn đã duyệt) của một ngày làm việc theo ca: 1 cả ngày, 0.5 nửa ngày, 0 khi khoảng đơn không
 * rơi vào giờ làm việc của ca (ngoài ca hoặc chỉ trùng giờ nghỉ trưa). Cùng quy tắc quy đổi với số ngày của đơn nghỉ
 * (`computeRequestTime`): phủ cả ca là cả ngày, đúng nửa ca (dung sai 5 phút) là nửa ngày, phần khác quy về bội số 0.5 gần nhất
 * (tối thiểu 0.5). Khác đơn nghỉ ở chỗ "cả ngày" luôn là 1 dù ca ngắn (ca sáng thứ Bảy phủ trọn là 1): làm từ xa cả ca thì
 * không còn phần làm tại văn phòng.
 * Khoảng nhiều đơn được hợp lại (không tính trùng giờ). Đơn không có giờ (`null`, đơn cũ) tính cả ngày; ngày không có ca thì
 * không xác định được phần nên cũng coi cả ngày.
 */
export function remoteShareOf(
  shift: DayShiftBounds | null,
  scheduledMinutes: number,
  intervals: readonly (CoveredInterval | null)[],
): number {
  if (intervals.length === 0) return 0;
  if (intervals.some((i) => i === null) || !shift || !(scheduledMinutes > 0)) return 1;
  const covered = mergeIntervals(intervals.filter((i): i is CoveredInterval => i !== null)).reduce(
    (n, i) => n + workMinutesIn(shift, i.startMs, i.endMs),
    0,
  );
  if (covered <= 0) return 0;
  if (covered >= scheduledMinutes - 1) return 1;
  if (Math.abs(covered - scheduledMinutes / 2) <= HALF_DAY_TOLERANCE_MINUTES) return 0.5;
  return Math.min(1, Math.max(0.5, Math.round((covered / scheduledMinutes) * 2) / 2));
}

export function resolveDayOutcome(input: DayOutcomeInput): DayOutcome {
  const { off, holiday, scheduledMinutes: scheduled } = input;
  // Đơn vắng mặt chỉ có nghĩa ở ngày làm việc có ca: tính như khoảng được đơn bao phủ (đi trễ / về sớm tính từ giờ kết thúc đơn).
  const absences = !off && !holiday && input.shift ? (input.absences ?? []) : [];
  const covered = coveredMinutesOf(
    input.shift,
    scheduled,
    [...input.leaves, ...absences.map((a) => ({ days: 0, paidMinutes: 0, interval: a.interval }))],
    input.trips,
  );
  const hasLeave = input.leaves.length > 0;
  const hasTrip = input.trips.length > 0;
  const legacy = input.leaves.some((l) => l.legacy);
  const leavePaid = input.leaves.reduce((n, l) => n + l.paidMinutes, 0);
  // Công tác tính công cho phần ca nó bao phủ; công tác chồng nghỉ được cảnh báo riêng nên không cộng hai lần.
  const tripMinutes = hasTrip
    ? coveredMinutesOf(input.shift, scheduled, [], input.trips).minutes
    : 0;

  // Chấm công tự động chỉ giữ phần ca chưa được nghỉ/công tác bao phủ: nghỉ không lương hay công tác chèn lên giờ tự động.
  let workedMinutes = input.autoOnly
    ? Math.min(input.workedMinutes, Math.max(0, scheduled - covered.minutes))
    : input.workedMinutes;
  let savedWorked = input.workedMinutes;
  let absence: AbsenceBreakdown | null = null;
  let absencePaidOnly = 0;
  if (absences.length && input.shift) {
    const span = input.shift;
    const split = splitAbsences(span, absences);
    absence = split.breakdown;
    // Đoạn có lương đã nằm trong phút làm việc (cộng bên dưới), không cộng thêm vào phút trả lương.
    absencePaidOnly = 0;
    if (input.sessions) {
      const worked = workedWithAbsences(span, input.sessions, absences);
      const actual = input.autoOnly
        ? Math.min(worked.actualMinutes, Math.max(0, scheduled - covered.minutes))
        : worked.actualMinutes;
      workedMinutes = actual + worked.workMinutes;
      savedWorked = worked.actualMinutes + worked.workMinutes;
    } else {
      workedMinutes = Math.min(scheduled, workedMinutes + split.breakdown.workMinutes);
      savedWorked = workedMinutes;
    }
  }
  let paid = off
    ? 0
    : holiday
      ? input.holidayPaid
        ? scheduled
        : 0
      : Math.min(scheduled, workedMinutes + leavePaid + tripMinutes + absencePaidOnly);
  if (!Number.isFinite(paid)) paid = 0;

  const fullyCovered = !off && !holiday && scheduled > 0 && covered.minutes >= scheduled;

  // Ngày có công tác hoặc tăng ca đã duyệt không tính đi trễ / về sớm (công tác tính theo quy tắc công tác, tăng ca theo số giờ
  // của đơn). Ngày chỉ có nghỉ: đi trễ / về sớm chỉ tính trên phần ca chưa được nghỉ bao phủ.
  let late = input.lateMinutes;
  let early = input.earlyMinutes;
  if (hasTrip || input.hasOt) {
    late = 0;
    early = 0;
  } else if (fullyCovered) {
    late = 0;
    early = 0;
  } else if (input.shift && covered.intervals.length && !covered.wholeDay) {
    const shift = input.shift;
    let effStart = shift.startMs;
    let effEnd = shift.endMs;
    for (const i of covered.intervals) {
      if (i.startMs <= effStart && i.endMs > effStart) effStart = Math.min(i.endMs, shift.endMs);
      if (i.endMs >= effEnd && i.startMs < effEnd) effEnd = Math.max(i.startMs, shift.startMs);
    }
    // Điểm cắt rơi vào giờ nghỉ trưa thì ca làm việc thực tế bắt đầu sau giờ nghỉ / kết thúc trước giờ nghỉ.
    if (shift.breakStartMs != null && shift.breakEndMs != null) {
      if (effStart >= shift.breakStartMs && effStart < shift.breakEndMs) effStart = shift.breakEndMs;
      if (effEnd > shift.breakStartMs && effEnd <= shift.breakEndMs) effEnd = shift.breakStartMs;
    }
    if (effStart !== shift.startMs && input.firstInMs != null) {
      const minutes = lateMinutesAfter(input.firstInMs, effStart);
      late = minutes > shift.graceLateMinutes ? minutes : 0;
    } else if (effStart !== shift.startMs) {
      late = 0;
    }
    if (effEnd !== shift.endMs && input.lastOutMs != null) {
      const minutes = earlyMinutesBefore(input.lastOutMs, effEnd);
      early = minutes > shift.graceEarlyMinutes ? minutes : 0;
    } else if (effEnd !== shift.endMs) {
      early = 0;
    }
  }

  const issues = input.anomalies.filter(
    (a) => a !== 'NO_SHIFT' || (!off && (!holiday || input.holidayPaid)),
  );
  // Nghỉ/công tác đã bao phủ cả ca thì lỗi chấm công không còn chặn chốt công; ngày chưa phân ca vẫn phải xử lý.
  const kept = fullyCovered ? issues.filter((a) => a === 'NO_SHIFT') : [...issues];
  if (legacy) kept.push('LEGACY_LEAVE_REQUIRES_REVIEW');
  if (hasLeave && hasTrip) kept.push('LEAVE_TRIP_OVERLAP');

  // Đi trễ / về sớm quá ngưỡng cấu hình: nửa ca đó là vắng không phép, phần chấm công trong nửa ca không được trả lương.
  let halfDay: DayOutcome['halfDay'] = null;
  const rule = input.halfDay;
  if (
    rule &&
    (rule.lateAfterMinutes != null || rule.earlyAfterMinutes != null) &&
    input.shift &&
    input.sessions &&
    input.sessions.length > 0 &&
    !off &&
    !holiday &&
    scheduled > 0 &&
    !hasTrip &&
    !input.hasOt &&
    !fullyCovered &&
    input.anomalies.length === 0
  ) {
    const halves = shiftHalves(input.shift);
    const lateHit = rule.lateAfterMinutes != null && late > rule.lateAfterMinutes;
    const earlyHit = rule.earlyAfterMinutes != null && early > rule.earlyAfterMinutes;
    let extra = 0;
    if (lateHit) extra += workedUncoveredMinutes(input.shift, input.sessions, covered.intervals, halves.first);
    if (earlyHit) extra += workedUncoveredMinutes(input.shift, input.sessions, covered.intervals, halves.second);
    if (lateHit || earlyHit) {
      halfDay = { late: lateHit, early: earlyHit, extraMinutes: extra };
      paid = Math.max(0, paid - extra);
    }
  }

  // Công tác tính theo đăng ký của phiếu, không theo sức chứa của ca: thứ Bảy ca sáng 4 giờ có phiếu cả ngày vẫn là 1 công,
  // phiếu nửa ngày là 0,5 công.
  let workdayUnits = dayWorkUnits(paid, scheduled);
  if (hasTrip && !off && !holiday && scheduled > 0) {
    const trip = coveredMinutesOf(input.shift, scheduled, [], input.trips);
    const tripUnits = trip.wholeDay ? 1 : trip.minutes > 0 ? 0.5 : 0;
    workdayUnits = Math.max(workdayUnits, tripUnits);
  }

  // Vắng không phép ngoài trễ / sớm. Chỉ xét ngày làm việc có ca, không công tác / làm thêm giờ, chưa được nghỉ / vắng phủ cả ca,
  // chấm công không có bất thường (thiếu chấm vào / ra thì ngày đã là bất thường, xử lý ở đó).
  let gapMinutes = 0;
  let absentMinutes = 0;
  let absentDays = 0;
  if (
    input.shift &&
    input.sessions &&
    input.evaluateAbsent !== false &&
    !off &&
    !holiday &&
    scheduled > 0 &&
    !hasTrip &&
    !input.hasOt &&
    !fullyCovered &&
    !covered.wholeDay &&
    input.anomalies.length === 0
  ) {
    if (input.sessions.length === 0) {
      absentMinutes = Math.max(0, scheduled - covered.minutes);
      absentDays = Math.round((absentMinutes / scheduled) * 100) / 100;
    } else {
      const span = input.shift;
      gapMinutes = uncoveredGapMinutes(span, input.sessions, covered.intervals);
    }
  }

  // Gợi ý khoảng vắng cần đơn: cùng điều kiện với vắng không phép, nhưng đi trễ / về sớm chỉ gợi ý khi vượt ân hạn.
  let suggestedAbsences: DayOutcome['suggestedAbsences'] = [];
  if (
    input.shift &&
    input.sessions &&
    !off &&
    !holiday &&
    scheduled > 0 &&
    !hasTrip &&
    !input.hasOt &&
    !fullyCovered &&
    !covered.wholeDay &&
    input.anomalies.length === 0 &&
    (input.sessions.length > 0 || input.evaluateAbsent !== false)
  ) {
    suggestedAbsences = uncoveredRanges(input.shift, input.sessions, covered.intervals).filter(
      (r) => (r.kind === 'LATE' ? late > 0 : r.kind === 'EARLY' ? early > 0 : true) && r.endMs > r.startMs,
    );
  }

  return {
    halfDay,
    suggestedAbsences,
    gapMinutes,
    absentMinutes,
    absentDays,
    paidMinutes: paid,
    workdayUnits,
    issues: kept,
    coveredMinutes: covered.minutes,
    lateMinutes: late,
    earlyMinutes: early,
    fullyCovered,
    workedMinutes: savedWorked,
    absence,
  };
}
