/** Hàm thuần cho lưới Bảng công theo tháng (nhãn, ký hiệu, màu, định dạng, CSV). */
import type {
  HrmBoardDay,
  HrmBoardDayKind,
  HrmBoardDayStatus,
  HrmBoardEmployee,
  HrmBoardTotals,
  HrmTimesheetBoard,
  HrmTimesheetMonthState,
  HrmDaySource,
  HrmDayRequest,
} from '@enterprise-platform/contracts-hrm';
import { absenceTimeOf } from '../absence-model';
import { buildCsv } from '../hrm-csv';
import { formatMinutes } from '../hrm-timesheet-format';
import { employeeActualUnits, employeeShortfall, otCoefficient } from './board-shortfall';
import { payrollDayCell } from './payroll-timesheet-sheet';

export interface BoardStatusMeta {
  readonly label: string;
  /** Ký hiệu hiển thị trong ô khi không dùng số công; rỗng = dùng số công. */
  readonly symbol: string;
  readonly cell: string;
  readonly legend: string;
}

export const BOARD_STATUS_META: Record<HrmBoardDayStatus, BoardStatusMeta> = {
  PRESENT: { label: 'Đi làm', symbol: '', cell: 'bg-emerald-50 text-emerald-800', legend: 'bg-emerald-200' },
  LATE: { label: 'Đi trễ', symbol: '', cell: 'bg-amber-100 text-amber-900', legend: 'bg-amber-300' },
  EARLY_LEAVE: { label: 'Về sớm', symbol: '', cell: 'bg-yellow-100 text-yellow-900', legend: 'bg-yellow-300' },
  LATE_EARLY: { label: 'Trễ và sớm', symbol: '', cell: 'bg-orange-100 text-orange-900', legend: 'bg-orange-300' },
  ABNORMAL: { label: 'Bất thường (quên chấm công)', symbol: '!', cell: 'bg-fuchsia-100 text-fuchsia-800 font-bold', legend: 'bg-fuchsia-300' },
  ABSENT: { label: 'Nghỉ không phép', symbol: 'KP', cell: 'bg-red-100 text-red-700 font-semibold', legend: 'bg-red-300' },
  ANNUAL_LEAVE: { label: 'Phép năm', symbol: 'PN', cell: 'bg-sky-100 text-sky-800 font-semibold', legend: 'bg-sky-300' },
  PAID_LEAVE: { label: 'Nghỉ có phép', symbol: 'CP', cell: 'bg-cyan-100 text-cyan-800 font-semibold', legend: 'bg-cyan-300' },
  UNPAID_LEAVE: { label: 'Nghỉ không lương', symbol: 'KL', cell: 'bg-stone-200 text-stone-700 font-semibold', legend: 'bg-stone-300' },
  TRIP: { label: 'Công tác', symbol: 'CT', cell: 'bg-indigo-100 text-indigo-800 font-semibold', legend: 'bg-indigo-300' },
  OFF: { label: 'Ngày nghỉ', symbol: 'OFF', cell: 'bg-slate-100 text-slate-500', legend: 'bg-slate-300' },
  HOLIDAY: { label: 'Lễ', symbol: 'L', cell: 'bg-rose-100 text-rose-700 font-semibold', legend: 'bg-rose-300' },
  NO_SCHEDULE: { label: 'Chưa có lịch', symbol: '-', cell: 'bg-white text-slate-300', legend: 'bg-white border border-dashed border-slate-300' },
  FUTURE: { label: 'Chưa tới ngày', symbol: '', cell: 'bg-white text-slate-400', legend: 'bg-white border border-slate-300' },
};

/** Thứ tự hiển thị chú thích. */
export const BOARD_LEGEND_ORDER: readonly HrmBoardDayStatus[] = [
  'PRESENT',
  'LATE',
  'EARLY_LEAVE',
  'LATE_EARLY',
  'ABNORMAL',
  'ABSENT',
  'ANNUAL_LEAVE',
  'PAID_LEAVE',
  'UNPAID_LEAVE',
  'TRIP',
  'OFF',
  'HOLIDAY',
  'NO_SCHEDULE',
  'FUTURE',
];

export function boardStatusLabel(status: string | null | undefined): string {
  return (status && BOARD_STATUS_META[status as HrmBoardDayStatus]?.label) || 'Chưa xác định';
}

export function boardStatusCellClass(status: string | null | undefined): string {
  return (status && BOARD_STATUS_META[status as HrmBoardDayStatus]?.cell) || 'bg-white text-slate-500';
}

/** Số công: 1, 0.5, 0.25 (làm tròn 2 số lẻ). */
export function formatUnits(value: number | null | undefined): string {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : '0';
}

/** Ký hiệu ô ngày làm việc từ xa (đơn đã duyệt), cùng ký hiệu với báo cáo bảng chấm công. */
export const REMOTE_ON_SYMBOL = 'ON';
/** Nửa ngày làm việc từ xa (nửa ngày còn lại làm tại văn phòng). */
export const REMOTE_ON_HALF_SYMBOL = 'ON/2';
export const REMOTE_ON_LABEL = 'Làm việc từ xa';

/**
 * Ký hiệu làm việc từ xa của ô ngày: ON (cả ngày) hoặc ON/2 (nửa ngày theo `day.remoteShare`); null khi ngày không ghi ON.
 * Dùng đúng quy tắc của báo cáo bảng chấm công (`payrollDayCell`): công tác, nghỉ phép, nghỉ bù cùng ngày thắng ON.
 */
export function remoteOnSymbol(day: HrmBoardDay | undefined): typeof REMOTE_ON_SYMBOL | typeof REMOTE_ON_HALF_SYMBOL | null {
  if (day?.remote !== true) return null;
  const cell = payrollDayCell(day);
  return cell === REMOTE_ON_SYMBOL || cell === REMOTE_ON_HALF_SYMBOL ? cell : null;
}

/** Ô ngày ghi ON hoặc ON/2 (ngày làm việc theo lịch có đơn làm việc từ xa đã duyệt, không bị nghỉ phép/công tác cùng ngày thắng). */
export function isRemoteOnDay(day: HrmBoardDay | undefined): boolean {
  return remoteOnSymbol(day) !== null;
}

/** Nội dung ô ngày: ký hiệu trạng thái hoặc số công (ON / ON/2 khi là ngày làm việc từ xa). */
export function boardCellText(day: HrmBoardDay | undefined): string {
  if (!day) return '';
  const remote = remoteOnSymbol(day);
  if (remote) return remote;
  const meta = BOARD_STATUS_META[day.status];
  if (!meta) return '';
  if (meta.symbol) return meta.symbol;
  if (day.status === 'FUTURE') return '';
  return formatUnits(day.workdayUnits);
}

/** Dấu nhỏ cạnh ô khi có trễ/sớm/vắng có phép (V)/bất thường. */
export function boardCellMarkers(day: HrmBoardDay | undefined): string {
  if (!day) return '';
  let marker = '';
  if (day.lateMinutes > 0) marker += 'T';
  if (day.earlyLeaveMinutes > 0) marker += 'S';
  if (day.absence && day.absence.authorizedMinutes > 0) marker += 'V';
  if (day.anomalies.length > 0 || day.status === 'ABNORMAL') marker += '!';
  return marker;
}

const ANOMALY_LABELS: Record<string, string> = {
  MISSING_CHECK_IN: 'Thiếu chấm vào',
  MISSING_CHECK_OUT: 'Thiếu chấm ra',
  NO_SHIFT: 'Chưa có ca',
  NO_SCHEDULE: 'Chưa có lịch làm việc',
  NO_ATTENDANCE: 'Không có dữ liệu chấm công',
  INVALID_PUNCH_ORDER: 'Thứ tự chấm công không hợp lệ',
  OUTSIDE_SHIFT: 'Chấm công ngoài ca',
  OT_OUTSIDE_SHIFT: 'Tăng ca ngoài ca',
  OVERLAPPING_REQUESTS: 'Đơn từ trùng ngày',
  LEAVE_TRIP_OVERLAP: 'Nghỉ phép trùng công tác',
  LEGACY_LEAVE_REQUIRES_REVIEW: 'Đơn nghỉ cũ cần rà soát',
  PENDING_REQUEST: 'Còn đơn chờ duyệt',
  INVALID_SHIFT: 'Ca làm việc cấu hình lỗi (cửa sổ giờ không hợp lệ)',
  MISSING_OUT: 'Thiếu chấm ra',
  OUT_WITHOUT_IN: 'Thiếu chấm vào',
};

const SOURCE_KIND_LABEL: Record<HrmDaySource['kind'], string> = {
  LEAVE: 'Đơn nghỉ',
  OT: 'Đơn làm thêm giờ',
  TRIP: 'Đơn công tác',
  CORRECTION: 'Đơn giải trình công',
  SHIFT_CHANGE: 'Đơn đổi ca',
  ABSENCE: 'Đơn vắng mặt',
};
const SOURCE_APPROVAL_TYPE: Record<HrmDaySource['kind'], string> = {
  LEAVE: 'leave',
  OT: 'ot',
  TRIP: 'business_trip',
  CORRECTION: 'correction',
  SHIFT_CHANGE: 'shift_change',
  ABSENCE: 'absence',
};

/** Tên loại đơn của một nguồn tác động tới ngày công. */
export function sourceKindLabel(kind: HrmDaySource['kind']): string {
  return SOURCE_KIND_LABEL[kind] ?? 'Đơn';
}

/** Mô tả ngắn một nguồn: "Đơn nghỉ: Phép năm (4 giờ hưởng lương)". */
export function sourceSummary(source: HrmDaySource): string {
  const parts: string[] = [];
  if (source.label) parts.push(source.label);
  if (source.minutes != null && source.minutes > 0) {
    const hours = Math.round((source.minutes / 60) * 100) / 100;
    parts.push(
      source.kind === 'OT'
        ? `${String(hours).replace('.', ',')} giờ đã duyệt`
        : source.kind === 'LEAVE'
          ? `${String(hours).replace('.', ',')} giờ hưởng lương`
          : `${String(hours).replace('.', ',')} giờ`,
    );
  }
  return parts.length ? `${sourceKindLabel(source.kind)}: ${parts.join(' - ')}` : sourceKindLabel(source.kind);
}

/** Đường dẫn mở đơn gốc: người quản lý xem ở màn Duyệt đơn, nhân viên tự xem ở Đơn từ của tôi. */
export function sourceHref(source: HrmDaySource, canViewAll: boolean): string {
  const id = encodeURIComponent(source.id);
  return canViewAll
    ? `/approvals?type=${SOURCE_APPROVAL_TYPE[source.kind]}&request=${id}`
    : `/requests?request=${id}`;
}

export function anomalyLabel(code: string): string {
  return ANOMALY_LABELS[code] ?? `Bất thường (${code})`;
}

export function dayKindLabel(kind: HrmBoardDayKind | string): string {
  switch (kind) {
    case 'WORK':
      return 'Ngày làm việc';
    case 'OFF':
      return 'Ngày nghỉ (OFF)';
    case 'HOLIDAY':
      return 'Ngày lễ';
    case 'NO_SCHEDULE':
      return 'Chưa có lịch làm việc';
    default:
      return 'Chưa xác định';
  }
}

export function monthStateLabel(state: HrmTimesheetMonthState | string): string {
  switch (state) {
    case 'OPEN':
      return 'Đang mở';
    case 'REQUESTS_CLOSED':
      return 'Đã chốt đơn từ';
    case 'LOCKED':
      return 'Đã chốt công';
    default:
      return 'Chưa xác định';
  }
}

/** Thời điểm ISO -> dd/MM/yyyy HH:mm theo giờ Việt Nam. */
export function formatDateTimeVn(value: string | null | undefined): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: 'Asia/Ho_Chi_Minh',
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}`;
}

/** Thời điểm gắn với trạng thái tháng (chốt đơn từ / chốt công), rỗng nếu đang mở. */
export function monthStateTimestamp(info: {
  state: HrmTimesheetMonthState;
  requestsClosedAt: string | null;
  lockedAt: string | null;
}): string {
  if (info.state === 'LOCKED') return formatDateTimeVn(info.lockedAt);
  if (info.state === 'REQUESTS_CLOSED') return formatDateTimeVn(info.requestsClosedAt);
  return '';
}

export function formatDayNumber(date: string): number {
  return Number(date.slice(8, 10));
}

/** Phút vắng không phép của ngày: trễ + sớm + khoảng trống giữa ca + ca vắng không chấm công. */
export function dayUnauthorizedMinutes(day: HrmBoardDay): number {
  return day.lateMinutes + day.earlyLeaveMinutes + (day.gapMinutes ?? 0) + (day.absentMinutes ?? 0) + (day.halfDayAbsent?.extraMinutes ?? 0);
}

/** Ngày có ca mà không chấm công, không đơn nào phủ: không lương và không phép. */
export const ABSENT_DAY_LABEL = 'Nghỉ không lương · không phép';

/** Ngày nghỉ tuần / ngày lễ có đơn công tác đã duyệt: ô hiện CT nhưng ngày vẫn là ngày nghỉ / lễ (`kind`). */
export function isRestDayTrip(day: Pick<HrmBoardDay, 'status' | 'kind'> | undefined): boolean {
  return Boolean(day && day.status === 'TRIP' && (day.kind === 'OFF' || day.kind === 'HOLIDAY'));
}

/** Ghi chú của ngày công tác rơi vào ngày nghỉ / lễ (null với ngày khác): không cộng công, vẫn tính công tác phí. */
export function restDayTripNote(day: HrmBoardDay | undefined): string | null {
  if (!day || !isRestDayTrip(day)) return null;
  const where = day.kind === 'HOLIDAY' ? `ngày lễ${day.holidayName ? ` (${day.holidayName})` : ''}` : 'ngày nghỉ';
  const units = day.kind === 'HOLIDAY' && day.workdayUnits > 0 ? 'giữ công lễ' : 'không tính công';
  return `Công tác vào ${where}: ${units} (làm thêm giờ theo đơn tăng ca đã duyệt), vẫn tính công tác phí và số ngày công tác`;
}

/** Văn bản tooltip của một ô ngày. */
export function boardDayTooltip(day: HrmBoardDay | undefined): string {
  if (!day) return '';
  const lines: string[] = [`${day.date.split('-').reverse().join('/')}: ${boardStatusLabel(day.status)}`];
  if (day.kind === 'HOLIDAY' && day.holidayName) lines.push(`Lễ: ${day.holidayName}`);
  const restTrip = restDayTripNote(day);
  if (restTrip) lines.push(restTrip);
  if (day.shiftCode || day.shiftName) {
    const hours = day.shiftStart && day.shiftEnd ? ` (${day.shiftStart}-${day.shiftEnd})` : '';
    lines.push(`Ca: ${day.shiftCode ?? ''}${day.shiftName ? ` ${day.shiftName}` : ''}${hours}`.replace(/\s+/g, ' ').trim());
  }
  if (day.checkIn || day.checkOut) lines.push(`Chấm: ${day.checkIn ?? '--:--'} - ${day.checkOut ?? '--:--'}`);
  lines.push(`Công: ${formatUnits(day.workdayUnits)}`);
  if (day.lateMinutes > 0) lines.push(`Đi trễ: ${day.lateMinutes} phút`);
  if (day.earlyLeaveMinutes > 0) lines.push(`Về sớm: ${day.earlyLeaveMinutes} phút`);
  if (day.absence && day.absence.authorizedMinutes > 0) {
    const a = day.absence;
    const parts = [
      a.paidMinutes > 0 ? `có lương ${a.paidMinutes}` : '',
      a.unpaidMinutes > 0 ? `không lương ${a.unpaidMinutes}` : '',
    ].filter(Boolean);
    lines.push(`Vắng có phép: ${a.authorizedMinutes} phút (${parts.join(', ')})`);
  }
  const unauthorized = dayUnauthorizedMinutes(day);
  if (unauthorized > 0) lines.push(`Vắng không phép: ${unauthorized} phút`);
  if ((day.absentDays ?? 0) > 0) lines.push(ABSENT_DAY_LABEL);
  if (day.halfDayAbsent) lines.push(`Vắng nửa ca không phép: ${day.halfDayAbsent.late ? 'trễ quá ngưỡng' : ''}${day.halfDayAbsent.late && day.halfDayAbsent.early ? ', ' : ''}${day.halfDayAbsent.early ? 'sớm quá ngưỡng' : ''}`);
  if (day.otMinutes > 0) lines.push(`OT: ${formatMinutes(day.otMinutes)}`);
  if (day.anomalies.length > 0) lines.push(day.anomalies.map(anomalyLabel).join('; '));
  if (day.requests?.some((r) => r.status === 'PENDING'))
    lines.push('Có đơn chờ duyệt: số công chưa tính theo đơn, sẽ tính lại khi đơn được duyệt');
  const remote = remoteOnSymbol(day);
  if (remote === REMOTE_ON_HALF_SYMBOL)
    lines.push(`${remote}: nửa ngày ${REMOTE_ON_LABEL.toLowerCase()} (đơn đã duyệt), nửa ngày còn lại làm tại văn phòng`);
  else if (remote) lines.push(`${remote}: ${REMOTE_ON_LABEL} (đơn đã duyệt, không tính cơm ca)`);
  else if (day.remote === true) lines.push(`Có đơn ${REMOTE_ON_LABEL.toLowerCase()} đã duyệt`);
  return lines.join('\n');
}

/** Mô tả lý do nghỉ của ngày: "Phép năm (Có lương)". */
export function leaveDescription(day: HrmBoardDay): string {
  if (!day.leave) return '';
  const name = day.leave.reasonName || 'Nghỉ';
  const pay = day.leave.paid ? 'Có lương' : 'Không lương';
  const annual = day.leave.annual ? ', trừ phép năm' : '';
  return `${name} (${pay}${annual})`;
}

export interface BoardTotalColumn {
  readonly key: string;
  readonly label: string;
  readonly value: (t: HrmBoardTotals, emp: HrmBoardEmployee) => string;
}

/** Giờ thập phân (90 phút là 1,5) để cộng được trong Excel. */
const hoursOf = (minutes: number | undefined) => Math.round(((minutes ?? 0) / 60) * 100) / 100;

export const BOARD_TOTAL_COLUMNS: readonly BoardTotalColumn[] = [
  { key: 'units', label: 'Công', value: (_t, emp) => formatUnits(employeeActualUnits(emp)) },
  { key: 'shortfall', label: 'Công thiếu (đi trễ, về sớm)', value: (_t, emp) => formatUnits(employeeShortfall(emp)) },
  { key: 'abnormal', label: 'Bất thường', value: (t) => formatUnits(t.abnormalDays) },
  { key: 'absent', label: 'Nghỉ không phép', value: (t) => formatUnits(t.absentDays) },
  { key: 'annual', label: 'Phép năm', value: (t) => formatUnits(t.annualLeaveDays) },
  { key: 'paid', label: 'Nghỉ có phép', value: (t) => formatUnits(t.paidLeaveDays) },
  { key: 'unpaid', label: 'Không lương', value: (t) => formatUnits(t.unpaidLeaveDays) },
  { key: 'trip', label: 'Công tác', value: (t) => formatUnits(t.tripDays) },
  { key: 'ot', label: 'OT', value: (t) => formatUnits(otCoefficient(t.otMinutes)) },
  { key: 'absencePaid', label: 'Vắng có phép - có lương (giờ)', value: (t) => String(hoursOf(t.absencePaidMinutes)) },
  { key: 'absenceUnpaid', label: 'Vắng có phép - không lương (giờ)', value: (t) => String(hoursOf(t.absenceUnpaidMinutes)) },
  { key: 'unauthorized', label: 'Vắng không phép (giờ)', value: (t) => String(hoursOf(t.absenceUnauthorizedMinutes)) },
  { key: 'late', label: 'Đi trễ (phút)', value: (t) => String(t.lateMinutes) },
  { key: 'early', label: 'Về sớm (phút)', value: (t) => String(t.earlyLeaveMinutes) },
  { key: 'lateEarlyTimes', label: 'Số lần đi trễ + về sớm', value: (t) => String(t.lateDays + t.earlyLeaveDays) },
];

/** Cột đồ thị gọn trong lưới (giá trị ngắn). */
export const BOARD_GRID_TOTALS: readonly BoardTotalColumn[] = [
  { key: 'units', label: 'Công', value: (_t, emp) => formatUnits(employeeActualUnits(emp)) },
  { key: 'shortfall', label: 'Công thiếu', value: (_t, emp) => formatUnits(employeeShortfall(emp)) },
  { key: 'abnormal', label: 'Bất thường', value: (t) => formatUnits(t.abnormalDays) },
  { key: 'absent', label: 'Không phép', value: (t) => formatUnits(t.absentDays) },
  { key: 'annual', label: 'Phép năm', value: (t) => formatUnits(t.annualLeaveDays) },
  { key: 'paid', label: 'Có phép', value: (t) => formatUnits(t.paidLeaveDays) },
  { key: 'unpaid', label: 'Không lương', value: (t) => formatUnits(t.unpaidLeaveDays) },
  { key: 'trip', label: 'Công tác', value: (t) => formatUnits(t.tripDays) },
  { key: 'ot', label: 'OT', value: (t) => formatUnits(otCoefficient(t.otMinutes)) },
];

/** Các dòng của bảng công: mỗi nhân viên một dòng, mỗi ngày một cột (số công hoặc ký hiệu), rồi các cột tổng. */
export function buildBoardRows(
  board: Pick<HrmTimesheetBoard, 'calendar'>,
  employees: readonly HrmBoardEmployee[],
): unknown[][] {
  const dates = board.calendar.map((d) => d.date);
  const header: unknown[] = [
    'Mã NV',
    'Họ tên',
    'Đơn vị',
    ...dates.map((d) => d.split('-').reverse().join('/')),
    ...BOARD_TOTAL_COLUMNS.map((c) => c.label),
  ];
  const rows = employees.map((emp) => [
    emp.employeeCode,
    emp.employeeName,
    emp.departmentName ?? '',
    ...dates.map((date) => boardCellText(emp.days[date])),
    ...BOARD_TOTAL_COLUMNS.map((c) => c.value(emp.totals, emp)),
  ]);
  return [header, ...rows];
}

const WEEKDAY_SHORT = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
const INFO_HEADERS = ['Mã NV', 'Họ và tên', 'Phòng ban', 'Chức danh'] as const;

interface SheetTotalGroup {
  readonly label: string;
  readonly subs: readonly { readonly label: string; readonly value: (t: HrmBoardTotals, emp: HrmBoardEmployee) => number }[];
}

/** Các nhóm cột tổng của tệp Excel: nhóm có nhiều cột con thì tiêu đề nhóm gộp ngang ở tầng trên. */
const SHEET_TOTAL_GROUPS: readonly SheetTotalGroup[] = [
  { label: 'Tổng công', subs: [{ label: 'Tổng công', value: (_t, emp) => employeeActualUnits(emp) }] },
  { label: 'Công thiếu (đi trễ, về sớm)', subs: [{ label: 'Công thiếu', value: (_t, emp) => employeeShortfall(emp) }] },
  { label: 'Bất thường', subs: [{ label: 'Bất thường', value: (t) => t.abnormalDays }] },
  { label: 'Nghỉ không phép', subs: [{ label: 'Nghỉ không phép', value: (t) => t.absentDays }] },
  {
    label: 'Nghỉ',
    subs: [
      { label: 'Phép năm', value: (t) => t.annualLeaveDays },
      { label: 'Nghỉ có phép', value: (t) => t.paidLeaveDays },
      { label: 'Không lương', value: (t) => t.unpaidLeaveDays },
    ],
  },
  { label: 'Công tác', subs: [{ label: 'Công tác', value: (t) => t.tripDays }] },
  { label: 'Tăng ca', subs: [{ label: 'Số giờ', value: (t) => otCoefficient(t.otMinutes) }] },
  {
    label: 'Vắng có phép (giờ)',
    subs: [
      { label: 'Có lương', value: (t) => hoursOf(t.absencePaidMinutes) },
      { label: 'Không lương', value: (t) => hoursOf(t.absenceUnpaidMinutes) },
    ],
  },
  { label: 'Vắng không phép (giờ)', subs: [{ label: 'Vắng không phép', value: (t) => hoursOf(t.absenceUnauthorizedMinutes) }] },
  {
    label: 'Đi trễ, về sớm',
    subs: [
      { label: 'Trễ (phút)', value: (t) => t.lateMinutes },
      { label: 'Sớm (phút)', value: (t) => t.earlyLeaveMinutes },
      { label: 'Số lần', value: (t) => t.lateDays + t.earlyLeaveDays },
    ],
  },
];

export interface BoardSheet {
  /** Dòng 1 là tiêu đề, dòng 2 - 3 là tiêu đề hai tầng, từ dòng 4 là nhân viên. */
  readonly rows: unknown[][];
  /** Ô gộp theo toạ độ 0-based: `s` bắt đầu, `e` kết thúc. */
  readonly merges: { s: { r: number; c: number }; e: { r: number; c: number } }[];
  /** Số cột thông tin nhân viên (căn trái) đứng trước các cột ngày. */
  readonly infoColumns: number;
  /** Chỉ số cột (0-based) của các ngày nghỉ hằng tuần hoặc lễ, để tô nền khác. */
  readonly offColumns: number[];
  readonly dayColumns: number;
  readonly totalColumns: number;
}

const toCell = (text: string): string | number => (/^\d+(\.\d+)?$/.test(text) ? Number(text) : text);

/**
 * Dựng bảng công để xuất Excel theo mẫu bảng chấm công: tiêu đề tháng gộp ô, tiêu đề hai tầng (thứ trên, ngày dưới),
 * các nhóm cột tổng có cột con. Giá trị số để dạng số để cộng được trong Excel.
 */
export function buildBoardSheet(
  board: Pick<HrmTimesheetBoard, 'calendar'>,
  employees: readonly HrmBoardEmployee[],
  month: string,
): BoardSheet {
  const days = board.calendar;
  const infoColumns = INFO_HEADERS.length;
  const totalColumns = SHEET_TOTAL_GROUPS.reduce((n, g) => n + g.subs.length, 0);
  const width = infoColumns + days.length + totalColumns;
  const blank = (): unknown[] => Array.from({ length: width }, () => '');
  const [year, mm] = month.split('-');

  const title = blank();
  title[0] = `BẢNG CHẤM CÔNG THÁNG ${mm}-${year}`;
  const top = blank();
  const sub = blank();
  const merges: BoardSheet['merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: width - 1 } }];

  INFO_HEADERS.forEach((label, c) => {
    top[c] = label;
    merges.push({ s: { r: 1, c }, e: { r: 2, c } });
  });
  const offColumns: number[] = [];
  days.forEach((d, i) => {
    const c = infoColumns + i;
    top[c] = WEEKDAY_SHORT[d.weekday] ?? '';
    sub[c] = `${d.date.slice(8, 10)}/${d.date.slice(5, 7)}`;
    if (d.kind !== 'WORK') offColumns.push(c);
  });
  let col = infoColumns + days.length;
  for (const group of SHEET_TOTAL_GROUPS) {
    if (group.subs.length === 1) {
      top[col] = group.label;
      merges.push({ s: { r: 1, c: col }, e: { r: 2, c: col } });
    } else {
      top[col] = group.label;
      merges.push({ s: { r: 1, c: col }, e: { r: 1, c: col + group.subs.length - 1 } });
      group.subs.forEach((s, i) => (sub[col + i] = s.label));
    }
    col += group.subs.length;
  }

  const body = employees.map((emp) => [
    emp.employeeCode,
    emp.employeeName,
    emp.departmentName ?? '',
    emp.positionName ?? '',
    ...days.map((d) => toCell(boardCellText(emp.days[d.date]))),
    ...SHEET_TOTAL_GROUPS.flatMap((g) => g.subs.map((s) => s.value(emp.totals, emp))),
  ]);
  return {
    rows: [title, top, sub, ...body],
    merges,
    infoColumns,
    offColumns,
    dayColumns: days.length,
    totalColumns,
  };
}

/** Như `buildBoardRows` nhưng dựng thành văn bản CSV. */
export function buildBoardCsv(
  board: Pick<HrmTimesheetBoard, 'calendar'>,
  employees: readonly HrmBoardEmployee[],
): string {
  return buildCsv(buildBoardRows(board, employees));
}

const REQUEST_STATUS_LABEL: Record<HrmDayRequest['status'], string> = {
  APPROVED: 'Đã duyệt',
  PENDING: 'Chờ duyệt',
  REJECTED: 'Từ chối',
};
export function requestStatusLabel(status: HrmDayRequest['status']): string {
  return REQUEST_STATUS_LABEL[status] ?? status;
}

/** Tên loại đơn của một đơn dính tới ngày công (kể cả đơn tuỳ chỉnh). */
export function dayRequestKindLabel(request: HrmDayRequest): string {
  return request.kind === 'CUSTOM' ? (request.label ?? 'Đơn tuỳ chỉnh') : sourceKindLabel(request.kind);
}

/** "Vắng 07:30–08:30 · Bận việc gia đình · có phép, không lương" (nhãn ngắn của đơn vắng mặt ở ngày công). */
export function absenceDayLabel(request: Pick<HrmDayRequest, 'fromAt' | 'toAt' | 'label' | 'reasonName' | 'absenceTreatment'>): string {
  const time = (iso?: string | null) => absenceTimeOf(iso);
  const from = time(request.fromAt);
  const to = time(request.toAt);
  const treatment =
    request.absenceTreatment === 'PAID' ? 'có phép, có lương' : request.absenceTreatment === 'UNPAID' ? 'có phép, không lương' : 'có phép';
  return ['Vắng' + (from && to ? ` ${from}–${to}` : ''), request.reasonName ?? request.label ?? '', treatment].filter(Boolean).join(' · ');
}

/** Mô tả ngắn một đơn: "Đơn nghỉ: Phép năm (4 giờ hưởng lương)". */
export function dayRequestSummary(request: HrmDayRequest): string {
  if (request.kind === 'CUSTOM') return dayRequestKindLabel(request);
  if (request.kind === 'ABSENCE') return absenceDayLabel(request);
  return sourceSummary({ kind: request.kind, id: request.id, minutes: request.minutes, label: request.label });
}

/** Đường dẫn mở đơn gốc (như sourceHref, thêm đơn tuỳ chỉnh). */
export function dayRequestHref(request: HrmDayRequest, canViewAll: boolean): string {
  if (request.kind === 'CUSTOM')
    return canViewAll ? `/approvals?type=custom&request=${encodeURIComponent(request.id)}` : `/requests?request=${encodeURIComponent(request.id)}`;
  return sourceHref({ kind: request.kind, id: request.id, minutes: request.minutes, label: request.label }, canViewAll);
}
