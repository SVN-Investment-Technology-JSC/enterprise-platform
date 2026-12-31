/**
 * Số liệu công cho tính lương, lấy từ dòng bảng công ĐÃ KHOÁ (quy tắc thuần, không đọc DB).
 *
 * Không tính lại công: mỗi ngày đã được phân loại sẵn như màn Bảng công (trạng thái của `storedDay`), số phút lấy nguyên
 * từ dòng `timesheets`. Hàm này chỉ cộng dồn và tách ngày nghỉ theo nhóm tính lương của loại nghỉ.
 *
 * Không tính trùng: `PAID_MINUTES`/`WORKDAY_UNITS` đã gồm phần nghỉ có lương (bảng công cộng phút nghỉ có lương vào phút
 * hưởng lương, tối đa bằng phút theo ca). `PAID_LEAVE_MINUTES` chỉ là phần nằm TRONG `PAID_MINUTES` (không bao giờ lớn hơn
 * phút hưởng lương của ngày), các số ngày nghỉ chỉ để đặt điều kiện/hiển thị; chính sách không được cộng thêm chúng vào
 * công hưởng lương.
 */
import type { HrmBoardDayKind, HrmBoardDayStatus, HrmLeavePayrollCategory } from '@enterprise-platform/contracts-hrm';

/** Biến hệ thống mới (GĐ4) mà công thức lương / chính sách dùng được, kèm đơn vị. */
export const PAYROLL_TIMESHEET_INPUTS = {
  ACTUAL_WORK_MINUTES: 'Phút làm thực tế (= WORKED_MINUTES)',
  PAID_LEAVE_MINUTES: 'Phút nghỉ có lương, cộng mọi loại (đã nằm trong PAID_MINUTES)',
  ANNUAL_LEAVE_DAYS: 'Số ngày nghỉ phép năm',
  PAID_PERSONAL_LEAVE_DAYS: 'Số ngày nghỉ việc riêng có lương',
  UNPAID_LEAVE_DAYS: 'Số ngày nghỉ không lương',
  SOCIAL_INSURANCE_LEAVE_DAYS: 'Số ngày nghỉ chế độ BHXH',
  HOLIDAY_PAID_MINUTES: 'Phút nghỉ lễ có lương (đã nằm trong PAID_MINUTES)',
  LATE_TIMES: 'Số lần đi muộn',
  EARLY_TIMES: 'Số lần về sớm',
  ABNORMAL_DAYS: 'Số ngày bất thường',
  TRIP_DAYS: 'Số ngày công tác',
  // Đơn vắng mặt (docs/hrm-don-vang-mat.md): phút vắng trong ca theo nhóm; LATE_*/EARLY_* đã trừ phần đơn vắng mặt phủ.
  ABSENCE_PAID_MINUTES: 'Phút vắng mặt có phép CÓ LƯƠNG (đã tính công, đã nằm trong WORKED_MINUTES và PAID_MINUTES)',
  ABSENCE_UNPAID_MINUTES: 'Phút vắng mặt có phép KHÔNG LƯƠNG (đã trừ khỏi công và lương)',
  ABSENCE_AUTHORIZED_MINUTES: 'Tổng phút vắng mặt có phép (có lương + không lương)',
  ABSENCE_UNAUTHORIZED_MINUTES: 'Phút vắng mặt không phép (trễ + sớm + khoảng trống giữa ca + ngày vắng cả ca, phần không được đơn phủ)',
  ABSENT_UNAUTHORIZED_DAYS: 'Số ngày vắng không phép cả ca (có ca, không chấm công, không đơn nghỉ / công tác / vắng mặt)',
  HALF_DAY_ABSENT_TIMES: 'Số lần bị tính vắng nửa ca không phép (đi trễ / về sớm quá ngưỡng cấu hình; 0 khi tắt)',
  UNPAID_DAYS_TOTAL: 'Tổng ngày không lương = UNPAID_LEAVE_DAYS + ABSENT_UNAUTHORIZED_DAYS (không cộng thêm hai biến này nữa)',
  LATE_EARLY_TIMES: 'Tổng số lần đi muộn và về sớm (LATE_TIMES + EARLY_TIMES)',
  LATE_EARLY_EXCESS_TIMES: 'Số lần đi muộn và về sớm vượt hạn mức mỗi kỳ (0 khi không giới hạn)',
  // Tăng ca tách theo loại ngày (như 1Office): ngày lễ = ngày Bảng công xếp HOLIDAY; ngày nghỉ = ngày không có ca (OFF, chưa
  // có lịch); còn lại là ngày thường. Phút THỰC TẾ (chưa nhân hệ số) để chính sách nhân hệ số theo loại ngày.
  OT_WEEKDAY_MINUTES: 'Phút tăng ca ngày thường (chưa nhân hệ số)',
  OT_RESTDAY_MINUTES: 'Phút tăng ca ngày nghỉ tuần (chưa nhân hệ số)',
  OT_HOLIDAY_MINUTES: 'Phút tăng ca ngày lễ (chưa nhân hệ số)',
  MEAL_DAYS: 'Số ngày được tính cơm ca: ngày có ca và có đi làm (không tính ngày nghỉ phép, công tác, ngày nghỉ, lễ); nửa ngày tính 0,5',
} as const;
export type PayrollTimesheetInput = keyof typeof PAYROLL_TIMESHEET_INPUTS;
export const PAYROLL_TIMESHEET_INPUT_NAMES = Object.keys(PAYROLL_TIMESHEET_INPUTS) as PayrollTimesheetInput[];

/** Cờ cũ của loại nghỉ và nhóm tính lương đã chọn (NULL = tự động). */
export interface LeaveTypeFlags {
  readonly payrollCategory?: string | null;
  readonly isAnnual?: boolean;
  readonly compOff?: boolean;
  readonly paid?: boolean;
}

const CATEGORIES: readonly HrmLeavePayrollCategory[] = ['ANNUAL', 'PAID_PERSONAL', 'UNPAID', 'SOCIAL_INSURANCE', 'COMP_OFF'];

/** Nhóm tính lương của loại nghỉ: giá trị đã chọn, hoặc suy từ cờ (phép năm, nghỉ bù, có lương, còn lại không lương). */
export function leavePayrollCategory(flags: LeaveTypeFlags): HrmLeavePayrollCategory {
  const chosen = flags.payrollCategory;
  if (chosen && CATEGORIES.includes(chosen as HrmLeavePayrollCategory)) return chosen as HrmLeavePayrollCategory;
  if (flags.isAnnual) return 'ANNUAL';
  if (flags.compOff) return 'COMP_OFF';
  if (flags.paid !== false) return 'PAID_PERSONAL';
  return 'UNPAID';
}

/** Một đơn nghỉ đã duyệt rơi vào ngày. */
export interface PayrollLeaveFact {
  readonly requestId: string;
  readonly category: HrmLeavePayrollCategory;
  /** Số ngày nghỉ của ngày này (0,5 với nửa ngày). */
  readonly days: number;
  /** Phút hưởng lương của phần nghỉ (leave_request_days.paid_minutes). */
  readonly paidMinutes: number;
}

/** Một ngày của bảng công đã khoá, đã phân loại như màn Bảng công. */
export interface PayrollTimesheetDay {
  readonly date: string;
  readonly status: HrmBoardDayStatus;
  /**
   * Loại ngày của Bảng công (WORK / OFF / HOLIDAY / NO_SCHEDULE). Cần vì ngày nghỉ / lễ có đơn công tác đã duyệt mang trạng thái TRIP
   * nhưng vẫn là ngày nghỉ / lễ (hệ số tăng ca, phút lễ có lương). Thiếu = suy từ trạng thái như trước.
   */
  readonly kind?: HrmBoardDayKind;
  readonly scheduledMinutes: number;
  readonly workedMinutes: number;
  readonly paidMinutes: number;
  readonly workdayUnits: number;
  readonly lateMinutes: number;
  readonly earlyLeaveMinutes: number;
  readonly otMinutes: number;
  /** Phút tăng ca đã nhân hệ số (calculation_snapshot.weightedOtMinutes). */
  readonly weightedOtMinutes: number;
  readonly leaves: readonly PayrollLeaveFact[];
  /** Vắng mặt có phép của ngày (calculation_snapshot.absence); thiếu khi ngày không có đơn vắng mặt đã duyệt. */
  readonly absence?: {
    readonly paidMinutes: number;
    readonly unpaidMinutes: number;
  };
  /** Vắng không phép ngoài trễ / sớm (calculation_snapshot.unauthorized); thiếu khi ngày không có. */
  readonly gapMinutes?: number;
  readonly absentMinutes?: number;
  readonly absentDays?: number;
  /** Vắng nửa ca vì trễ / sớm quá ngưỡng (calculation_snapshot.halfDay); thiếu khi tắt hoặc không vượt. */
  readonly halfDay?: { readonly late: boolean; readonly early: boolean; readonly extraMinutes: number };
}

/** Tuỳ chọn tính tổng: hạn mức số lần đi muộn + về sớm mỗi kỳ (null hoặc thiếu = không giới hạn). */
export interface PayrollTimesheetOptions {
  readonly lateEarlyAllowedPerPeriod?: number | null;
}

export type PayrollTimesheetTotals = Record<PayrollTimesheetInput, number> & {
  /** Ngày nghỉ bù (không là biến công thức, chỉ để truy xuất). */
  readonly compOffLeaveDays: number;
  /** Ngày bất thường đang tính 0 công (cảnh báo trước khi tính). */
  readonly abnormalZeroDays: number;
};

const LEAVE_STATUSES: readonly HrmBoardDayStatus[] = ['ANNUAL_LEAVE', 'PAID_LEAVE', 'UNPAID_LEAVE'];
/** Ngày nghỉ tuần: không có ca (tăng ca ngày này tính hệ số ngày nghỉ). */
const REST_STATUSES: readonly HrmBoardDayStatus[] = ['OFF', 'NO_SCHEDULE'];
/** Ngày có ca và có đi làm (được tính cơm ca); ngày nghỉ phép nửa ngày vẫn có trạng thái đi làm nếu có chấm công. */
const WORK_STATUSES: readonly HrmBoardDayStatus[] = ['PRESENT', 'LATE', 'EARLY_LEAVE', 'LATE_EARLY', 'ABNORMAL'];

/**
 * Loại ngày của phút tăng ca: lễ, nghỉ tuần (không có ca) hoặc ngày thường. `kind` (loại ngày của Bảng công) thắng trạng thái để
 * ngày lễ / nghỉ có công tác (trạng thái TRIP) vẫn tính hệ số lễ / ngày nghỉ.
 */
export function otDayKind(status: HrmBoardDayStatus, kind?: HrmBoardDayKind): 'HOLIDAY' | 'REST' | 'WEEKDAY' {
  if (status === 'HOLIDAY' || kind === 'HOLIDAY') return 'HOLIDAY';
  return REST_STATUSES.includes(status) || kind === 'OFF' ? 'REST' : 'WEEKDAY';
}

/** Phần ngày được tính cơm ca: 1 trừ số ngày nghỉ có đơn của ngày; 0 khi không có ca, không đi làm hoặc không phải ngày làm. */
export function mealDayFraction(day: PayrollTimesheetDay): number {
  if (!WORK_STATUSES.includes(day.status) || !(Number(day.scheduledMinutes) > 0) || !(Number(day.workedMinutes) > 0)) return 0;
  return Math.max(0, 1 - day.leaves.reduce((n, l) => n + Math.max(0, Number(l.days || 0)), 0));
}
const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Cộng dồn các biến GĐ4 từ các ngày đã khoá.
 * - Ngày nghỉ: chỉ ngày mà Bảng công xếp là ngày nghỉ (phép năm, nghỉ có lương, nghỉ không lương), như `sumBoardTotals`;
 *   mỗi đơn của ngày cộng vào đúng nhóm tính lương của loại nghỉ (ngày nửa phép năm, nửa không lương tách đúng hai nhóm).
 * - Phút nghỉ có lương: phần phút nghỉ có lương nằm trong phút hưởng lương của ngày (không vượt phút hưởng lương).
 * - Lần đi muộn / về sớm: số ngày có phút đi muộn / về sớm (như `lateDays` / `earlyLeaveDays` của Bảng công).
 */
export function summarizePayrollTimesheet(
  days: readonly PayrollTimesheetDay[],
  options: PayrollTimesheetOptions = {},
): PayrollTimesheetTotals {
  const t = {
    ACTUAL_WORK_MINUTES: 0,
    PAID_LEAVE_MINUTES: 0,
    ANNUAL_LEAVE_DAYS: 0,
    PAID_PERSONAL_LEAVE_DAYS: 0,
    UNPAID_LEAVE_DAYS: 0,
    SOCIAL_INSURANCE_LEAVE_DAYS: 0,
    HOLIDAY_PAID_MINUTES: 0,
    LATE_TIMES: 0,
    EARLY_TIMES: 0,
    ABNORMAL_DAYS: 0,
    TRIP_DAYS: 0,
    ABSENCE_PAID_MINUTES: 0,
    ABSENCE_UNPAID_MINUTES: 0,
    ABSENCE_AUTHORIZED_MINUTES: 0,
    ABSENCE_UNAUTHORIZED_MINUTES: 0,
    ABSENT_UNAUTHORIZED_DAYS: 0,
    HALF_DAY_ABSENT_TIMES: 0,
    UNPAID_DAYS_TOTAL: 0,
    LATE_EARLY_TIMES: 0,
    LATE_EARLY_EXCESS_TIMES: 0,
    OT_WEEKDAY_MINUTES: 0,
    OT_RESTDAY_MINUTES: 0,
    OT_HOLIDAY_MINUTES: 0,
    MEAL_DAYS: 0,
    compOffLeaveDays: 0,
    abnormalZeroDays: 0,
  };
  const leaveDayField: Record<HrmLeavePayrollCategory, keyof typeof t> = {
    ANNUAL: 'ANNUAL_LEAVE_DAYS',
    PAID_PERSONAL: 'PAID_PERSONAL_LEAVE_DAYS',
    UNPAID: 'UNPAID_LEAVE_DAYS',
    SOCIAL_INSURANCE: 'SOCIAL_INSURANCE_LEAVE_DAYS',
    COMP_OFF: 'compOffLeaveDays',
  };
  for (const day of days) {
    t.ACTUAL_WORK_MINUTES += Number(day.workedMinutes || 0);
    if (day.lateMinutes > 0) t.LATE_TIMES++;
    if (day.earlyLeaveMinutes > 0) t.EARLY_TIMES++;
    // Vắng không phép = phần đi trễ + về sớm còn lại sau khi trừ phần đơn vắng mặt phủ và ân hạn của ca.
    t.ABSENCE_UNAUTHORIZED_MINUTES +=
      Math.max(0, Number(day.lateMinutes || 0)) +
      Math.max(0, Number(day.earlyLeaveMinutes || 0)) +
      Math.max(0, Number(day.gapMinutes || 0)) +
      Math.max(0, Number(day.absentMinutes || 0)) +
      Math.max(0, Number(day.halfDay?.extraMinutes || 0));
    if (day.halfDay) t.HALF_DAY_ABSENT_TIMES += (day.halfDay.late ? 1 : 0) + (day.halfDay.early ? 1 : 0);
    t.ABSENT_UNAUTHORIZED_DAYS += Math.max(0, Number(day.absentDays || 0));
    if (day.absence) {
      t.ABSENCE_PAID_MINUTES += Math.max(0, Number(day.absence.paidMinutes || 0));
      t.ABSENCE_UNPAID_MINUTES += Math.max(0, Number(day.absence.unpaidMinutes || 0));
    }
    if (day.status === 'ABNORMAL') {
      t.ABNORMAL_DAYS++;
      if (day.scheduledMinutes > 0 && !(day.paidMinutes > 0)) t.abnormalZeroDays++;
    }
    // Ngày công tác, kể cả ngày nghỉ tuần / lễ có đơn công tác đã duyệt (trạng thái TRIP, `kind` OFF / HOLIDAY).
    if (day.status === 'TRIP') t.TRIP_DAYS++;
    const holidayDay = day.status === 'HOLIDAY' || day.kind === 'HOLIDAY';
    const restDay = holidayDay || day.status === 'OFF' || day.kind === 'OFF';
    const ot = Math.max(0, Number(day.otMinutes || 0));
    if (ot > 0) {
      const kind = otDayKind(day.status, day.kind);
      if (kind === 'HOLIDAY') t.OT_HOLIDAY_MINUTES += ot;
      else if (kind === 'REST') t.OT_RESTDAY_MINUTES += ot;
      else t.OT_WEEKDAY_MINUTES += ot;
    }
    t.MEAL_DAYS += mealDayFraction(day);
    if (holidayDay) t.HOLIDAY_PAID_MINUTES += Math.max(0, Number(day.paidMinutes || 0));
    if (!restDay && day.leaves.length) {
      const leavePaid = day.leaves.reduce((n, l) => n + Math.max(0, Number(l.paidMinutes || 0)), 0);
      t.PAID_LEAVE_MINUTES += Math.min(leavePaid, Math.max(0, Number(day.paidMinutes || 0)));
    }
    if (LEAVE_STATUSES.includes(day.status)) {
      if (!day.leaves.length) {
        // Dòng nghỉ đã khoá nhưng đơn không còn ở trạng thái duyệt: giữ phân loại của Bảng công.
        const field = day.status === 'ANNUAL_LEAVE' ? 'ANNUAL_LEAVE_DAYS' : day.status === 'PAID_LEAVE' ? 'PAID_PERSONAL_LEAVE_DAYS' : 'UNPAID_LEAVE_DAYS';
        t[field] += 1;
      }
      for (const leave of day.leaves) t[leaveDayField[leave.category]] += Number(leave.days || 0);
    }
  }
  t.ABSENCE_AUTHORIZED_MINUTES = t.ABSENCE_PAID_MINUTES + t.ABSENCE_UNPAID_MINUTES;
  t.UNPAID_DAYS_TOTAL = t.UNPAID_LEAVE_DAYS + t.ABSENT_UNAUTHORIZED_DAYS;
  t.LATE_EARLY_TIMES = t.LATE_TIMES + t.EARLY_TIMES;
  const allowed = options.lateEarlyAllowedPerPeriod;
  t.LATE_EARLY_EXCESS_TIMES =
    typeof allowed === 'number' && Number.isFinite(allowed) && allowed >= 0 ? Math.max(0, t.LATE_EARLY_TIMES - Math.floor(allowed)) : 0;
  for (const key of Object.keys(t) as (keyof typeof t)[]) t[key] = round2(t[key]);
  return t;
}

/** Chỉ các biến công thức (bỏ số phụ để truy xuất). */
export function payrollTimesheetInputs(totals: PayrollTimesheetTotals): Record<PayrollTimesheetInput, number> {
  return Object.fromEntries(PAYROLL_TIMESHEET_INPUT_NAMES.map((name) => [name, totals[name]])) as Record<
    PayrollTimesheetInput,
    number
  >;
}
