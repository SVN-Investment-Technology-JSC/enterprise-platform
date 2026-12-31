/**
 * Bảng chấm công xuất lương (Excel): trang TH (mỗi nhân viên một dòng, mỗi ngày một ô, các cột tổng là công thức Excel
 * để sửa tay ô ngày thì cột tổng tự cập nhật), trang CT (đơn công tác) và trang LTG-CĐ (làm thêm giờ, ca đêm).
 * Chỉ dựng dữ liệu thuần; việc ghi ra tệp nằm ở `downloadPayrollWorkbook` trong hrm-xlsx.ts.
 */
import type {
  HrmBoardDay,
  HrmBoardEmployee,
  HrmCompOffMonthReport,
  HrmCompOffMonthRow,
  HrmReportCell,
  HrmTimesheetBoard,
} from '@enterprise-platform/contracts-hrm';

export type PayrollStyle =
  | 'title'
  | 'subtitle'
  | 'head'
  | 'headOff'
  | 'text'
  | 'textWrap'
  | 'num'
  | 'off'
  | 'group'
  | 'total'
  | 'totalNum'
  | 'legend'
  | 'plain';

export interface PayrollCell {
  /** Giá trị hiển thị; với ô có công thức là kết quả đã tính sẵn để xem được cả khi chưa tính lại. */
  readonly v: string | number | null;
  /** Công thức Excel, không có dấu "=". */
  readonly f?: string;
  readonly s?: PayrollStyle;
}

export interface PayrollSheet {
  readonly name: string;
  readonly rows: readonly (readonly PayrollCell[])[];
  readonly merges: readonly { s: { r: number; c: number }; e: { r: number; c: number } }[];
  /** Độ rộng cột theo số ký tự. */
  readonly widths: readonly number[];
  /** Chiều cao dòng (point) theo chỉ số dòng 0-based; dòng không khai báo để Excel tự đặt. */
  readonly heights?: Readonly<Record<number, number>>;
}

export interface PayrollWorkbook {
  readonly sheets: readonly PayrollSheet[];
}

/** Mã ký hiệu của ô ngày. */
export const PAYROLL_CODES = {
  trip: 'CT',
  tripHalf: 'CT/2',
  paid: 'P',
  paidHalf: 'P/2',
  unpaid: 'KL',
  unpaidHalf: 'KL/2',
  off: 'N',
  noPunch: 'x',
  missing: 0,
  online: 'ON',
  onlineHalf: 'ON/2',
} as const;

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Cột Excel (0-based) -> chữ cái: 0 = A, 26 = AA. */
export function columnLetter(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** dd/MM/yyyy từ yyyy-mm-dd (hoặc ISO); giá trị không phải ngày giữ nguyên. */
export function dateVn(value: HrmReportCell | undefined): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : text;
}

/** Phần ngày công tác của một ngày: 1 cả ngày, 0.5 nửa ngày, 0 không có. Ngày nghỉ/lễ mà đơn phủ tới thì tính cả ngày. */
function tripShare(day: HrmBoardDay): number {
  const sources = (day.sources ?? []).filter((s) => s.kind === 'TRIP');
  if (sources.length === 0) return day.tripId ? 1 : 0;
  if (day.scheduledMinutes <= 0) return 1;
  const minutes = sources.reduce((n, s) => n + Math.max(0, s.minutes ?? day.scheduledMinutes), 0);
  return minutes >= day.scheduledMinutes ? 1 : 0.5;
}

/**
 * Nội dung ô ngày theo bảng ký hiệu: CT / CT/2 công tác, P / P/2 nghỉ có lương (kể cả nghỉ bù: trang TH không tách nghỉ bù, chỉ trang QUY-NB), KL / KL/2 nghỉ không lương, N ngày nghỉ tuần,
 * x không chấm công, 0 thiếu công vào/ra, còn lại là số công thực tế (giữ nguyên số lẻ). Ô rỗng: chưa tới ngày hoặc chưa có lịch.
 *
 * ON, ON/2 (làm việc từ xa): ngày làm việc theo lịch có đơn làm việc từ xa đã duyệt (`day.remote`). Phần ngày làm từ xa là
 * `day.remoteShare` (giao khoảng đơn với ca của ngày, quy đổi như đơn nghỉ): cả ngày (>= 1) ghi ON, nửa ngày ghi ON/2 như P/2, CT/2;
 * ngày có `remote` mà thiếu `remoteShare` (dữ liệu cũ, app mobile) coi như cả ngày. Ưu tiên: công tác, nghỉ bù, nghỉ phép,
 * nghỉ không lương cùng ngày (kể cả nửa ngày) thắng ON và ON/2 (nửa ngày remote cộng nửa ngày nghỉ cùng ngày giữ ký hiệu nghỉ/công tác,
 * ON/2 không hiện); còn lại ngày có đơn làm việc từ xa đã duyệt luôn ghi ON / ON/2, kể cả khi có dữ liệu chấm công.
 * ON không cộng vào "Ngày công làm việc" nên không được tính cơm ca (cơm ca = ngày công làm việc). ON/2: nửa ngày còn lại làm tại văn phòng
 * nên cộng nửa ngày vào "Ngày công làm việc" (và cơm ca) và "Văn phòng"; cột "Làm Online" đếm ON + ON/2 * 0,5.
 */
export function payrollDayCell(day: HrmBoardDay | undefined): string | number {
  if (!day) return '';
  const trip = tripShare(day);
  if (trip >= 1) return PAYROLL_CODES.trip;
  const leave = day.leave && day.leave.days > 0 ? day.leave : null;
  // Nghỉ bù là nghỉ có phép: ô ngày ghi P hoặc P/2 như phép thường, không có ký hiệu riêng.
  const paidLeave = leave ? leave.paid || leave.annual || (leave.compOffDays ?? 0) > 0 : false;
  if (leave && leave.days >= 1) return paidLeave ? PAYROLL_CODES.paid : PAYROLL_CODES.unpaid;
  if (trip > 0) return PAYROLL_CODES.tripHalf;
  if (leave) return paidLeave ? PAYROLL_CODES.paidHalf : PAYROLL_CODES.unpaidHalf;
  const remoteShare = day.remote === true && day.kind === 'WORK' ? (day.remoteShare ?? 1) : 0;
  const remote = remoteShare >= 1 ? PAYROLL_CODES.online : remoteShare > 0 ? PAYROLL_CODES.onlineHalf : null;
  switch (day.status) {
    case 'OFF':
      return PAYROLL_CODES.off;
    case 'HOLIDAY':
      return day.workdayUnits > 0 ? round2(day.workdayUnits) : PAYROLL_CODES.off;
    case 'ABNORMAL':
      return remote ?? PAYROLL_CODES.missing;
    case 'ABSENT':
      return remote ?? PAYROLL_CODES.noPunch;
    case 'NO_SCHEDULE':
      return '';
    case 'FUTURE':
      return remote ?? '';
    default:
      return remote ?? round2(day.workdayUnits);
  }
}

/** Các cột tổng của một dòng nhân viên, tính đúng như công thức đặt trong ô (để ô có sẵn kết quả). */
export function payrollRowTotals(cells: readonly (string | number)[]): {
  workdays: number;
  office: number;
  paidLeave: number;
  unpaid: number;
  online: number;
  trip: number;
} {
  const count = (code: string | number) => cells.filter((c) => c === code).length;
  const numeric = cells.reduce<number>((n, c) => n + (typeof c === 'number' ? c : 0), 0);
  const halves =
    count(PAYROLL_CODES.paidHalf) + count(PAYROLL_CODES.tripHalf) + count(PAYROLL_CODES.unpaidHalf);
  // ON/2: nửa ngày làm tại văn phòng nên tính 0,5 công (và cơm ca) và 0,5 văn phòng; nửa còn lại là làm online.
  const onlineHalf = count(PAYROLL_CODES.onlineHalf);
  return {
    workdays: round2(
      numeric +
        count(PAYROLL_CODES.paid) +
        count(PAYROLL_CODES.paidHalf) +
        count(PAYROLL_CODES.trip) +
        count(PAYROLL_CODES.tripHalf) +
        count(PAYROLL_CODES.unpaidHalf) * 0.5 +
        onlineHalf * 0.5,
    ),
    office: round2(numeric + (halves + onlineHalf) * 0.5),
    paidLeave: round2(count(PAYROLL_CODES.paid) + count(PAYROLL_CODES.paidHalf) * 0.5),
    unpaid: round2(
      count(PAYROLL_CODES.missing) + count(PAYROLL_CODES.noPunch) + count(PAYROLL_CODES.unpaid) + count(PAYROLL_CODES.unpaidHalf) * 0.5,
    ),
    online: round2(count(PAYROLL_CODES.online) + onlineHalf * 0.5),
    trip: round2(count(PAYROLL_CODES.trip) + count(PAYROLL_CODES.tripHalf) * 0.5),
  };
}

/**
 * Sức chứa công của một ngày theo ca (cùng quy tắc `dayCapacityUnits` của HRM): ca từ 7 giờ là 1 công, ca ngắn tính theo tỷ lệ
 * so với 8 giờ (ca sáng thứ Bảy 4 giờ là 0,5), ngày nghỉ tuần/lễ không có ca là 0.
 */
export function dayCapacity(scheduledMinutes: number): number {
  if (!(scheduledMinutes > 0)) return 0;
  return scheduledMinutes >= 420 ? 1 : round2(scheduledMinutes / 480);
}

/**
 * Sức chứa công dùng để trừ ô của một ngày trong "Ngày công làm việc". Ô CT / CT/2 rơi vào ngày nghỉ tuần hoặc ngày lễ chỉ được
 * giữ số công thực của ngày đó (lễ có lương giữ công lễ, ngày nghỉ và lễ không lương là 0) dù lịch còn ca: công tác ngày nghỉ
 * không có công (làm thêm giờ tính theo đơn tăng ca), vẫn đếm vào cột "Số ngày công tác". Ngày khác theo sức chứa của ca.
 */
export function payrollDayCapacity(day: HrmBoardDay | undefined, cell: string | number): number {
  const capacity = dayCapacity(day?.scheduledMinutes ?? 0);
  const restDay = day?.kind === 'OFF' || day?.kind === 'HOLIDAY';
  if (restDay && (cell === PAYROLL_CODES.trip || cell === PAYROLL_CODES.tripHalf))
    return Math.min(capacity, Math.max(0, Number(day.workdayUnits) || 0));
  return capacity;
}

/**
 * Số công phải trừ khỏi "Ngày công làm việc" vì ô P, P/2, CT, CT/2 rơi vào ngày nghỉ hoặc thứ Bảy: mỗi ô tính 1 trong công thức,
 * nhưng ngày đó chỉ có sức chứa 0 (Chủ nhật, lễ) hoặc 0,5 (thứ Bảy). Theo bảng công tháng 10 của công ty: CT chủ nhật không tính
 * công (giờ làm đã vào giờ làm thêm), CT thứ Bảy tính 0,5.
 * ON/2 chỉ cộng 0,5 công (phần làm tại văn phòng) nên chỉ trừ nửa phần chênh sức chứa: ON/2 thứ Bảy (sức chứa 0,5) trừ 0,25.
 */
export function payrollOffDayDeduction(cells: readonly (string | number)[], capacities: readonly number[]): number {
  const counted = new Set<string | number>([
    PAYROLL_CODES.paid,
    PAYROLL_CODES.paidHalf,
    PAYROLL_CODES.trip,
    PAYROLL_CODES.tripHalf,
  ]);
  let total = 0;
  cells.forEach((c, i) => {
    const missing = Math.max(0, 1 - (capacities[i] ?? 1));
    if (counted.has(c)) total += missing;
    else if (c === PAYROLL_CODES.onlineHalf) total += missing * 0.5;
  });
  return round2(total);
}

const LEGEND: readonly { code: string | number; label: string }[] = [
  { code: 1, label: 'Làm đủ ngày' },
  { code: 0.5, label: 'Làm nửa ngày' },
  { code: PAYROLL_CODES.missing, label: 'Thiếu công vào/ra' },
  { code: PAYROLL_CODES.paid, label: 'Nghỉ phép' },
  { code: PAYROLL_CODES.paidHalf, label: 'Nghỉ nửa phép' },
  { code: PAYROLL_CODES.off, label: 'Ngày nghỉ tuần' },
  { code: PAYROLL_CODES.trip, label: 'Công tác (CT vào ngày nghỉ / lễ không cộng ngày công)' },
  { code: PAYROLL_CODES.noPunch, label: 'Không chấm công' },
  { code: PAYROLL_CODES.tripHalf, label: 'Nửa công tác' },
  { code: PAYROLL_CODES.unpaid, label: 'Nghỉ không lương' },
  { code: PAYROLL_CODES.unpaidHalf, label: 'Nửa ngày nghỉ không lương' },
  { code: PAYROLL_CODES.online, label: 'Làm việc từ xa (đơn remote đã duyệt)' },
  { code: PAYROLL_CODES.onlineHalf, label: 'Nửa ngày làm việc từ xa' },
];

const WEEKDAY = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];

/** Khóa cột của bảng chấm công: cột thông tin nhân viên, cột ngày và các cột tổng. */
export type PayrollColumnKey =
  | 'code'
  | 'name'
  | 'position'
  | 'department'
  | 'days'
  | 'standard'
  | 'workdays'
  | 'meal'
  | 'overtime'
  | 'office'
  | 'paidLeave'
  | 'unpaid'
  | 'online'
  | 'trip';

export const PAYROLL_COLUMNS: readonly { key: PayrollColumnKey; label: string; summary: boolean; locked?: boolean }[] = [
  { key: 'name', label: 'Họ và tên', summary: false, locked: true },
  { key: 'code', label: 'Mã nhân viên', summary: false },
  { key: 'position', label: 'Chức vụ', summary: false },
  { key: 'department', label: 'Phòng ban', summary: false },
  { key: 'days', label: 'Các cột ngày trong tháng', summary: false },
  { key: 'standard', label: 'Công chuẩn trong tháng', summary: true },
  { key: 'workdays', label: 'Ngày công làm việc', summary: true },
  { key: 'meal', label: 'Ngày tính cơm ca', summary: true },
  { key: 'overtime', label: 'Giờ làm thêm/ Ca đêm', summary: true },
  { key: 'office', label: 'Văn phòng', summary: true },
  { key: 'paidLeave', label: 'Phép', summary: true },
  { key: 'unpaid', label: 'Không lương/ không chấm công', summary: true },
  { key: 'online', label: 'Làm Online', summary: true },
  { key: 'trip', label: 'Số ngày công tác', summary: true },
];

/** Cột đang hiển thị (xem trước và xuất cùng một lựa chọn). */
export interface PayrollOptions {
  readonly columns: readonly PayrollColumnKey[];
  /** Dòng thứ (T2, T3...) phía trên dòng ngày. */
  readonly weekdayRow: boolean;
  /** Bảng ký hiệu cuối trang TH. */
  readonly legend: boolean;
  /** Các cột tổng là công thức Excel (tắt: ghi giá trị cố định). */
  readonly formulas: boolean;
  /** Trang CT (đơn công tác). */
  readonly tripsSheet: boolean;
  /** Trang LTG-CĐ (làm thêm giờ, ca đêm). */
  readonly overtimeSheet: boolean;
  /** Trang QUY-NB (làm thêm theo chính sách và quỹ nghỉ bù). */
  readonly fundSheet: boolean;
}

export const DEFAULT_PAYROLL_OPTIONS: PayrollOptions = {
  columns: ['name', 'position', 'days', 'standard', 'workdays', 'meal', 'overtime', 'office', 'paidLeave', 'unpaid', 'online', 'trip'],
  weekdayRow: true,
  legend: true,
  formulas: true,
  tripsSheet: true,
  overtimeSheet: true,
  fundSheet: true,
};

export interface PayrollInput {
  readonly board: Pick<HrmTimesheetBoard, 'calendar'>;
  readonly employees: readonly HrmBoardEmployee[];
  readonly month: string;
  /** Tổng hợp làm thêm theo chính sách; null khi chưa bật quy tắc làm thêm hoặc không đọc được. */
  readonly overtime: readonly HrmCompOffMonthRow[] | null;
  readonly trips: readonly Record<string, HrmReportCell>[];
  readonly overtimeRequests: readonly Record<string, HrmReportCell>[];
  /** Báo cáo làm thêm và quỹ nghỉ bù của tháng; null khi không đọc được. */
  readonly fund?: HrmCompOffMonthReport | null;
  readonly options?: PayrollOptions;
}

/** Giờ làm thêm/ca đêm của nhân viên: theo chính sách làm thêm khi đã bật, ngược lại cộng giờ làm thêm đã duyệt trong bảng công. */
export function payrollOvertimeHours(
  emp: HrmBoardEmployee,
  summary: readonly HrmCompOffMonthRow[] | null,
): number {
  if (summary) return round2(summary.find((s) => s.employeeId === emp.employeeId)?.payrollHours ?? 0);
  return round2(emp.totals.otMinutes / 60);
}

/** Số liệu một nhân viên của bảng chấm công: các ô ngày và giá trị các cột tổng (dùng để sắp xếp, xem trước và xuất). */
export function payrollEmployeeFigures(
  emp: HrmBoardEmployee,
  calendar: readonly { readonly date: string }[],
  overtime: readonly HrmCompOffMonthRow[] | null,
) {
  const cells = calendar.map((d) => payrollDayCell(emp.days[d.date]));
  const totals = payrollRowTotals(cells);
  const tripOff = payrollOffDayDeduction(
    cells,
    calendar.map((d, i) => payrollDayCapacity(emp.days[d.date], cells[i]!)),
  );
  const nightRest = round2(overtime?.find((o) => o.employeeId === emp.employeeId)?.nightRestDays ?? 0);
  const workdays = round2(Math.max(0, totals.workdays - tripOff - nightRest));
  return {
    cells,
    summary: {
      standard: emp.standard?.workdays ?? null,
      workdays,
      meal: workdays,
      overtime: payrollOvertimeHours(emp, overtime),
      office: totals.office,
      paidLeave: totals.paidLeave,
      unpaid: totals.unpaid,
      online: totals.online,
      trip: totals.trip,
      tripOff,
      nightRest,
    },
  };
}

export type PayrollSummaryKey = 'standard' | 'workdays' | 'meal' | 'overtime' | 'office' | 'paidLeave' | 'unpaid' | 'online' | 'trip' | 'tripOff' | 'nightRest';

/** Sắp xếp nhân viên theo một cột (cột tổng sắp theo số, cột thông tin sắp theo chữ tiếng Việt). */
export function sortPayrollEmployees(
  employees: readonly HrmBoardEmployee[],
  key: PayrollColumnKey | null,
  direction: 'asc' | 'desc',
  input: Pick<PayrollInput, 'board' | 'overtime'>,
): HrmBoardEmployee[] {
  if (!key || key === 'days') return [...employees];
  const sign = direction === 'asc' ? 1 : -1;
  const summary = PAYROLL_COLUMNS.find((c) => c.key === key)?.summary;
  const value = (e: HrmBoardEmployee): string | number => {
    if (summary) return payrollEmployeeFigures(e, input.board.calendar, input.overtime).summary[key as PayrollSummaryKey] ?? -1;
    if (key === 'code') return e.employeeCode;
    if (key === 'position') return e.positionName ?? '';
    if (key === 'department') return e.departmentName ?? '';
    return e.employeeName;
  };
  return [...employees].sort((a, b) => {
    const x = value(a);
    const y = value(b);
    const cmp = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'vi');
    return sign * cmp || a.employeeName.localeCompare(b.employeeName, 'vi');
  });
}

const text = (v: string | number | null, s: PayrollStyle = 'text'): PayrollCell => ({ v, s });
const blank = (s: PayrollStyle = 'plain'): PayrollCell => ({ v: '', s });

/** Phần mô tả bố cục của trang TH để màn hình xem trước dựng lại đúng như file. */
export interface PayrollMainLayout {
  /** Khóa cột theo từng cột của trang (cột ngày có khóa 'days'). */
  readonly columnKeys: readonly PayrollColumnKey[];
  /** Khóa của từng cột trong trang (cột 0 là số thứ tự, cột ngày lặp 'days'). */
  readonly columnAt: readonly ('no' | PayrollColumnKey)[];
  /** Số dòng tiêu đề cột (1 khi ẩn dòng thứ, 2 khi hiện). */
  readonly headerRows: 1 | 2;
  /** Chỉ số dòng 0-based của dòng tiêu đề đầu tiên và của nhân viên đầu tiên. */
  readonly headerStart: number;
  readonly firstEmployee: number;
  readonly employeeCount: number;
}

export interface PayrollMainSheet extends PayrollSheet {
  readonly layout: PayrollMainLayout;
}

export function buildPayrollMainSheet(input: PayrollInput): PayrollMainSheet {
  const { board, employees, month } = input;
  const options = input.options ?? DEFAULT_PAYROLL_OPTIONS;
  const shown = new Set<PayrollColumnKey>(['name', ...options.columns]);
  const days = board.calendar;
  const [year, mm] = month.split('-');

  // Danh sách cột theo thứ tự: số thứ tự, thông tin, ngày, tổng.
  const columnKeys: PayrollColumnKey[] = [];
  const keyAt: ('no' | PayrollColumnKey)[] = ['no'];
  for (const c of PAYROLL_COLUMNS) {
    if (!shown.has(c.key)) continue;
    if (c.key === 'days') for (let i = 0; i < days.length; i += 1) keyAt.push('days');
    else keyAt.push(c.key);
  }
  const width = keyAt.length;
  const firstDay = keyAt.indexOf('days');
  const hasDays = firstDay >= 0;
  const dayFirst = hasDays ? columnLetter(firstDay) : '';
  const dayLast = hasDays ? columnLetter(firstDay + days.length - 1) : '';
  const colOf = (key: PayrollColumnKey) => keyAt.indexOf(key);
  for (const k of keyAt) if (k !== 'no' && !columnKeys.includes(k)) columnKeys.push(k);

  const rows: PayrollCell[][] = [];
  const merges: PayrollSheet['merges'][number][] = [];
  const pad = (cells: PayrollCell[]): PayrollCell[] => [...cells, ...Array.from({ length: Math.max(0, width - cells.length) }, () => blank())];
  const fullMerge = (r: number, c1: number, c2: number) => merges.push({ s: { r, c: c1 }, e: { r, c: c2 } });

  // Theo bảng chấm công mẫu của công ty: dòng 1 tên công ty và dòng 2 địa chỉ (để trống), dòng 3 tiêu đề, dòng 4 tháng, dòng 5
  // trống, dòng 6 - 7 tiêu đề cột (thứ, ngày) rồi dữ liệu từ dòng 8.
  rows.push(pad([]));
  rows.push(pad([]));
  rows.push(pad([text('BẢNG CHẤM CÔNG', 'title')]));
  fullMerge(2, 0, width - 1);
  rows.push(pad([text(`THÁNG ${mm} NĂM ${year}`, 'subtitle')]));
  fullMerge(3, 0, width - 1);
  rows.push(pad([]));

  const headerStart = rows.length;
  const headerRows: 1 | 2 = options.weekdayRow && hasDays ? 2 : 1;
  const offColumn = (i: number) => days[i]!.kind !== 'WORK';
  const top: PayrollCell[] = [];
  const bottom: PayrollCell[] = [];
  keyAt.forEach((k, c) => {
    if (k === 'days') {
      const i = c - firstDay;
      const style = offColumn(i) ? 'headOff' : 'head';
      top.push(text(headerRows === 2 ? (WEEKDAY[days[i]!.weekday] ?? '') : Number(days[i]!.date.slice(8, 10)), style));
      bottom.push(text(Number(days[i]!.date.slice(8, 10)), style));
      return;
    }
    const label = k === 'no' ? 'No.' : (PAYROLL_COLUMNS.find((p) => p.key === k)?.label ?? '');
    top.push(text(label, 'head'));
    bottom.push(text('', 'head'));
    if (headerRows === 2) merges.push({ s: { r: headerStart, c }, e: { r: headerStart + 1, c } });
  });
  rows.push(top);
  if (headerRows === 2) rows.push(bottom);

  const firstEmployee = rows.length;
  const formulas = options.formulas;
  employees.forEach((emp, index) => {
    const excelRow = firstEmployee + index + 1;
    const figures = payrollEmployeeFigures(emp, days, input.overtime);
    const range = hasDays ? `${dayFirst}${excelRow}:${dayLast}${excelRow}` : '';
    const count = (code: string | number) => `COUNTIF(${range},${typeof code === 'number' ? code : `"${code}"`})`;
    const cell = (key: Exclude<PayrollSummaryKey, 'tripOff' | 'nightRest'>): string => `${columnLetter(colOf(key))}${excelRow}`;
    const formulaOf: Partial<Record<PayrollSummaryKey, string>> = hasDays && formulas
      ? {
          workdays:
            `SUM(${range})+${count('P')}+${count('P/2')}+${count('CT')}+${count('CT/2')}+${count('KL/2')}*0.5+${count('ON/2')}*0.5` +
            // Trừ CT/phép rơi vào ngày nghỉ, thứ Bảy và ngày nghỉ sau ca đêm: số cố định nằm trong công thức (như bảng công
            // tháng 10 của công ty), không có cột riêng; sửa tay số này thì cột tổng tự tính lại.
            (figures.summary.tripOff > 0 ? `-${figures.summary.tripOff}` : '') +
            (figures.summary.nightRest > 0 ? `-${figures.summary.nightRest}` : ''),
          office: `SUM(${range})+(${count('P/2')}+${count('CT/2')}+${count('KL/2')}+${count('ON/2')})*0.5`,
          paidLeave: `${count('P')}+${count('P/2')}*0.5`,
          unpaid: `${count(0)}+${count('x')}+${count('KL')}+${count('KL/2')}*0.5`,
          online: `${count('ON')}+${count('ON/2')}*0.5`,
          trip: `${count('CT')}+${count('CT/2')}*0.5`,
        }
      : {};
    if (formulas && colOf('meal') >= 0 && colOf('workdays') >= 0) formulaOf.meal = cell('workdays');
    const row: PayrollCell[] = [];
    keyAt.forEach((k, c) => {
      if (k === 'no') row.push(text(index + 1, 'num'));
      else if (k === 'name') row.push(text(emp.employeeName, 'text'));
      else if (k === 'code') row.push(text(emp.employeeCode, 'text'));
      else if (k === 'position') row.push(text(emp.positionName ?? '', 'text'));
      else if (k === 'department') row.push(text(emp.departmentName ?? '', 'text'));
      else if (k === 'days') {
        const i = c - firstDay;
        row.push({ v: figures.cells[i]!, s: offColumn(i) ? 'off' : 'num' });
      } else {
        const f = formulaOf[k as PayrollSummaryKey];
        row.push({ v: figures.summary[k as PayrollSummaryKey] ?? '', ...(f ? { f } : {}), s: 'num' });
      }
    });
    rows.push(row);
  });

  // Dòng tổng cộng: cộng các cột tổng của mọi nhân viên (không cộng công chuẩn).
  const lastEmployee = firstEmployee + employees.length;
  const totalRow = keyAt.map((_k, c) => text(c === 0 ? 'TỔNG CỘNG' : '', 'total'));
  const summaryStart = keyAt.findIndex((k) => k !== 'no' && PAYROLL_COLUMNS.find((p) => p.key === k)?.summary);
  const labelEnd = summaryStart >= 0 ? summaryStart - 1 : width - 1;
  if (labelEnd > 0) fullMerge(rows.length, 0, labelEnd);
  keyAt.forEach((k, c) => {
    if (k === 'no' || k === 'standard' || !PAYROLL_COLUMNS.find((p) => p.key === k)?.summary || employees.length === 0) return;
    const sum = employees.reduce((n, _e, idx) => {
      const v = rows[firstEmployee + idx]![c]!.v;
      return n + (typeof v === 'number' ? v : 0);
    }, 0);
    const letter = columnLetter(c);
    totalRow[c] = { v: round2(sum), ...(formulas ? { f: `SUM(${letter}${firstEmployee + 1}:${letter}${lastEmployee})` } : {}), s: 'totalNum' };
  });
  rows.push(pad(totalRow));

  if (options.legend) {
    rows.push(pad([]));
    rows.push(pad([text('GHI CHÚ', 'group')]));
    fullMerge(rows.length - 1, 0, Math.min(2, width - 1));
    const firstLegend = rows.length;
    for (const l of LEGEND) {
      const row = pad([{ v: l.code, s: 'legend' }, text(l.label, 'text'), text('', 'text')]);
      if (width > 2) fullMerge(rows.length, 1, 2);
      rows.push(row);
    }
    // Khối ký tên bên phải bảng ký hiệu, như bảng chấm công mẫu: "PHÒNG HC - TH" và "TRƯỞNG PHÒNG" đặt ngang hàng các cột tổng.
    if (summaryStart > 3 && width - summaryStart >= 2) {
      ['PHÒNG HC - TH', 'TRƯỞNG PHÒNG'].forEach((label, i) => {
        rows[firstLegend + i]![summaryStart] = text(label, 'group');
        fullMerge(firstLegend + i, summaryStart, width - 1);
      });
    }
  }

  const widths = keyAt.map((k) => {
    if (k === 'no') return 5;
    if (k === 'days') return 3.6;
    if (k === 'name') return 24;
    if (k === 'position' || k === 'department') return 18;
    if (k === 'code') return 12;
    return k === 'unpaid' ? 14 : 10;
  });
  return {
    name: 'TH',
    rows,
    merges,
    widths,
    heights: { [headerStart]: headerRows === 2 ? 30 : 42, ...(headerRows === 2 ? { [headerStart + 1]: 20 } : {}) },
    layout: { columnKeys, columnAt: keyAt, headerRows, headerStart, firstEmployee, employeeCount: employees.length },
  };
}

// Theo bảng mẫu: cột "Số ngày" chia hai cột con "Ko GĐĐ" và "Có GĐĐ"; số ngày công tác của đơn nằm ở cột "Có GĐĐ".
const TRIP_HEAD = ['STT', 'Tên nhân viên', 'Mô tả', 'Lý do công tác', 'Từ ngày', 'Đến ngày', 'Số ngày', '', 'Mã dự án liên quan', 'Dự án liên quan'];

function groupByEmployee(
  rows: readonly Record<string, HrmReportCell>[],
  order: readonly HrmBoardEmployee[],
): { emp: HrmBoardEmployee; rows: Record<string, HrmReportCell>[] }[] {
  const byCode = new Map<string, Record<string, HrmReportCell>[]>();
  for (const r of rows) {
    const key = String(r['employeeCode'] ?? '');
    byCode.set(key, [...(byCode.get(key) ?? []), r]);
  }
  return order.flatMap((emp) => {
    const list = byCode.get(emp.employeeCode);
    return list?.length ? [{ emp, rows: list }] : [];
  });
}

function buildTripSheet(input: PayrollInput): PayrollSheet {
  const [year, mm] = input.month.split('-');
  const rows: PayrollCell[][] = [];
  const merges: PayrollSheet['merges'][number][] = [];
  const width = TRIP_HEAD.length;
  const pad = (cells: PayrollCell[]) => [...cells, ...Array.from({ length: width - cells.length }, () => blank())];
  rows.push(pad([text(`BẢNG CÔNG TÁC THÁNG ${mm}/${year}`, 'title')]));
  merges.push({ s: { r: 0, c: 0 }, e: { r: 0, c: width - 1 } });
  rows.push(TRIP_HEAD.map((h) => text(h, 'head')));
  rows.push(TRIP_HEAD.map((_, i) => text(i === 6 ? 'Ko GĐĐ' : i === 7 ? 'Có GĐĐ' : '', 'head')));
  for (let c = 0; c < width; c += 1) {
    if (c === 6) merges.push({ s: { r: 1, c: 6 }, e: { r: 1, c: 7 } });
    else if (c !== 7) merges.push({ s: { r: 1, c }, e: { r: 2, c } });
  }
  for (const group of groupByEmployee(input.trips, input.employees)) {
    rows.push(pad([text(`${group.emp.employeeName} (${group.rows.length})`, 'group')]));
    merges.push({ s: { r: rows.length - 1, c: 0 }, e: { r: rows.length - 1, c: width - 1 } });
    const first = rows.length + 1; // số dòng Excel của đơn đầu tiên
    group.rows.forEach((r, i) => {
      rows.push([
        text(i + 1, 'num'),
        text(group.emp.employeeName, 'text'),
        text(String(r['description'] ?? ''), 'textWrap'),
        text(String(r['reasonName'] ?? ''), 'textWrap'),
        text(dateVn(r['startDate']), 'num'),
        text(dateVn(r['endDate']), 'num'),
        text('', 'num'),
        text(Number(r['days'] ?? 0), 'num'),
        text(String(r['projectCode'] ?? ''), 'textWrap'),
        text(String(r['projectName'] ?? ''), 'textWrap'),
      ]);
    });
    const last = rows.length;
    const sum = group.rows.reduce((n, r) => n + Number(r['days'] ?? 0), 0);
    const total = pad([text('TỔNG', 'total')]);
    for (let c = 1; c < width; c += 1) total[c] = text('', 'total');
    total[6] = { v: 0, f: `SUM(G${first}:G${last})`, s: 'totalNum' };
    total[7] = { v: round2(sum), f: `SUM(H${first}:H${last})`, s: 'totalNum' };
    merges.push({ s: { r: rows.length, c: 0 }, e: { r: rows.length, c: 5 } });
    rows.push(total);
  }
  return { name: 'CT', rows, merges, widths: [6, 22, 34, 24, 12, 12, 9, 9, 18, 40], heights: { 1: 24, 2: 20 } };
}

// Cấu trúc theo bảng mẫu: A-F thông tin đơn, G giờ từng khoảng, H tổng giờ của đơn, I-J giờ làm thêm và giờ ca đêm đã phân loại,
// K giờ làm thêm được tính (trần tháng), L-M phần vượt quy ra nghỉ bù tháng kế tiếp, N ghi chú ngày nghỉ sau ca đêm.
const OT_HEAD = [
  'Họ và tên',
  'Từ ngày',
  'Đến ngày',
  'Mô tả',
  'Dự án liên quan',
  'Thời gian làm thêm',
  'Số giờ làm thêm + Ca đêm',
  'Tổng cộng giờ',
  'Trong đó',
  '',
  'Giờ làm thêm được tính',
  'Giờ làm thêm quy ra ngày nghỉ bù tháng kế tiếp',
  '',
  'Ghi chú',
];
const OT_SUB_HEAD = ['', '', '', '', '', '', '', '', 'Làm thêm giờ', 'Làm ca đêm', '', 'Số giờ', 'Số ngày', ''];

/** "Nghỉ 08 ngày: 06-07-08/10" hoặc "Nghỉ nửa ngày: 05-07/10" từ các ngày nghỉ sau ca đêm (cùng một tháng). */
export function nightRestNote(dates: readonly { readonly date: string; readonly fraction: number }[]): string {
  const part = (list: readonly { readonly date: string }[]) =>
    list.map((d) => d.date.slice(8, 10)).join('-') + '/' + list[0]!.date.slice(5, 7);
  const full = dates.filter((d) => d.fraction >= 1);
  const half = dates.filter((d) => d.fraction < 1);
  const lines: string[] = [];
  if (full.length) lines.push(`Nghỉ ${String(full.length).padStart(2, '0')} ngày: ${part(full)}`);
  if (half.length) lines.push(`Nghỉ nửa ngày: ${part(half)}`);
  return lines.join('\n');
}

function buildOvertimeSheet(input: PayrollInput): PayrollSheet {
  const [year, mm] = input.month.split('-');
  const rows: PayrollCell[][] = [];
  const merges: PayrollSheet['merges'][number][] = [];
  const width = OT_HEAD.length;
  const pad = (cells: PayrollCell[]) => [...cells, ...Array.from({ length: width - cells.length }, () => blank())];
  rows.push(pad([text(`BẢNG LÀM THÊM GIỜ - CA ĐÊM THÁNG ${mm}/${year}`, 'title')]));
  merges.push({ s: { r: 0, c: 0 }, e: { r: 0, c: width - 1 } });
  rows.push(OT_HEAD.map((h) => text(h, 'head')));
  rows.push(OT_SUB_HEAD.map((h) => text(h, 'head')));
  for (let c = 0; c < width; c += 1) {
    if (c === 8 || c === 11) merges.push({ s: { r: 1, c }, e: { r: 1, c: c + 1 } });
    else if (c !== 9 && c !== 12) merges.push({ s: { r: 1, c }, e: { r: 2, c } });
  }
  for (const group of groupByEmployee(input.overtimeRequests, input.employees)) {
    const first = rows.length + 1;
    for (const r of group.rows) {
      const total = Number(r['totalHours'] ?? 0);
      // Đơn đã có ca phân loại thì lấy theo đó; chưa có (tháng chưa bật quy tắc) thì toàn bộ là giờ làm thêm.
      const night = r['nightHoursFinal'] === null || r['nightHoursFinal'] === undefined ? 0 : Number(r['nightHoursFinal']);
      const ot = r['otHoursFinal'] === null || r['otHoursFinal'] === undefined ? total : Number(r['otHoursFinal']);
      rows.push(
        pad([
          text(group.emp.employeeName, 'text'),
          text(dateVn(r['startDate']), 'num'),
          text(dateVn(r['endDate']), 'num'),
          text(String(r['description'] ?? ''), 'textWrap'),
          text(String(r['projectName'] ?? ''), 'textWrap'),
          text(String(r['windows'] ?? ''), 'textWrap'),
          text(String(r['hours'] ?? ''), 'num'),
          text(total, 'num'),
          text(round2(ot), 'num'),
          text(round2(night), 'num'),
        ]),
      );
    }
    const last = rows.length;
    const totalRow = rows.length; // chỉ số dòng (0-based) của dòng TỔNG; số dòng Excel là +1
    const excelTotal = totalRow + 1;
    const sumOt = round2(group.rows.reduce((n, r) => n + (r['otHoursFinal'] == null ? Number(r['totalHours'] ?? 0) : Number(r['otHoursFinal'])), 0));
    const sumNight = round2(group.rows.reduce((n, r) => n + (r['nightHoursFinal'] == null ? 0 : Number(r['nightHoursFinal'])), 0));
    const total = pad([text('TỔNG', 'total')]);
    for (let c = 1; c < width; c += 1) total[c] = text('', 'total');
    total[8] = { v: sumOt, f: `SUM(I${first}:I${last})`, s: 'totalNum' };
    total[9] = { v: sumNight, f: `SUM(J${first}:J${last})`, s: 'totalNum' };
    const policy = input.overtime?.find((s) => s.employeeId === group.emp.employeeId) ?? null;
    if (policy) {
      // K-N nằm ở dòng đầu của nhân viên và gộp dọc hết các dòng đơn, như bảng mẫu.
      const counted = round2(policy.countedOtHours);
      const over = round2(sumOt - counted);
      const head = rows[first - 1]!;
      head[10] = { v: counted, s: 'num' };
      head[11] = { v: over, f: `I${excelTotal}-K${first}`, s: 'num' };
      head[12] = { v: round2((over / 8) * 1.5), f: `L${first}/8*1.5`, s: 'num' };
      head[13] = text(nightRestNote(policy.nightRestDates), 'textWrap');
      for (const c of [10, 11, 12, 13]) if (last > first) merges.push({ s: { r: first - 1, c }, e: { r: last - 1, c } });
    }
    merges.push({ s: { r: rows.length, c: 0 }, e: { r: rows.length, c: 6 } });
    rows.push(total);
  }
  return {
    name: 'LTG-CĐ',
    rows,
    merges,
    widths: [22, 12, 12, 34, 34, 28, 16, 12, 12, 12, 14, 12, 12, 30],
    heights: { 1: 30, 2: 20 },
  };
}


const FUND_HEAD = [
  'Họ và tên',
  'Giờ làm thêm thực tế',
  'Giờ làm thêm tính lương (đã áp trần)',
  'Giờ vượt trần',
  'Giờ ca đêm',
  'Giờ làm thêm/ Ca đêm (cột trên bảng công)',
  'Ngày nghỉ bù đề xuất từ giờ vượt trần',
  'Ngày nghỉ sau ca đêm',
  'Nghỉ bù đã nghỉ trong tháng (ngày)',
  'Trong đó chưa trừ vào quỹ (ngày)',
  'Nghỉ bù chờ duyệt (ngày)',
  'Đã chuyển vào quỹ cho tháng này (ngày)',
  'Quỹ còn dùng được (ngày)',
  'Đang giữ chỗ (ngày)',
];

/**
 * Trang quỹ nghỉ bù: giờ làm thêm theo chính sách (giờ thực tế, trần, giờ vượt trần, ca đêm), ngày nghỉ bù đã nghỉ trong tháng
 * (đã gồm trong cột Phép (ô P) của trang TH) và số dư quỹ. Tháng chưa bật quy tắc làm thêm thì chỉ có giờ làm thêm theo đơn đã duyệt.
 */
function buildFundSheet(input: PayrollInput): PayrollSheet {
  const [year, mm] = input.month.split('-');
  const report = input.fund ?? null;
  const byEmployee = new Map((report?.rows ?? []).map((r) => [r.employeeId, r]));
  const width = FUND_HEAD.length;
  const rows: PayrollCell[][] = [];
  const merges: PayrollSheet['merges'][number][] = [];
  const pad = (cells: PayrollCell[]) => [...cells, ...Array.from({ length: width - cells.length }, () => blank())];
  rows.push(pad([text(`QUỸ NGHỈ BÙ VÀ LÀM THÊM GIỜ THÁNG ${mm}/${year}`, 'title')]));
  merges.push({ s: { r: 0, c: 0 }, e: { r: 0, c: width - 1 } });
  rows.push(FUND_HEAD.map((h) => text(h, 'head')));
  const policyOn = report?.policyEnabled === true;
  const num = (v: number | null | undefined) => text(v === null || v === undefined ? '' : round2(v), 'num');
  input.employees.forEach((emp) => {
    const r = byEmployee.get(emp.employeeId);
    const rawHours = round2(emp.totals.otMinutes / 60);
    rows.push([
      text(emp.employeeName, 'text'),
      // Chưa bật quy tắc: chỉ biết giờ làm thêm đã duyệt, không có trần, giờ vượt trần hay ca đêm.
      num(policyOn ? (r?.actualOtHours ?? 0) : rawHours),
      num(policyOn ? (r?.countedOtHours ?? 0) : null),
      num(policyOn ? (r?.excessOtHours ?? 0) : null),
      num(policyOn ? (r?.nightHours ?? 0) : null),
      num(payrollOvertimeHours(emp, input.overtime)),
      num(policyOn ? (r?.proposedCompDays ?? 0) : null),
      num(policyOn ? (r?.nightRestDays ?? 0) : null),
      num(r?.compOffDaysTaken ?? 0),
      num(r?.compOffDaysNotInFund ?? 0),
      num(r?.compOffDaysPending ?? 0),
      num(r?.fundAccruedForMonth ?? 0),
      num(r?.fundAvailable ?? 0),
      num(r?.fundReserved ?? 0),
    ]);
  });
  const first = 3;
  const last = 2 + input.employees.length;
  const total = pad([text('TỔNG', 'total')]);
  for (let c = 1; c < width; c += 1) {
    const sum = input.employees.length
      ? rows.slice(2).reduce((n, row) => n + (typeof row[c]!.v === 'number' ? (row[c]!.v as number) : 0), 0)
      : 0;
    const letter = columnLetter(c);
    total[c] = input.employees.length
      ? { v: round2(sum), f: `SUM(${letter}${first}:${letter}${last})`, s: 'totalNum' }
      : text('', 'total');
  }
  rows.push(total);
  rows.push(pad([]));
  const notes = [
    !policyOn && 'Quy tắc làm thêm và nghỉ bù chưa bật ở tháng này: chỉ có giờ làm thêm theo đơn đã duyệt, chưa áp trần và chưa phân loại ca đêm.',
    report?.locked && 'Tháng đã chốt công: giờ làm thêm lấy theo ảnh chụp lúc chốt công.',
    'Nghỉ bù đã nghỉ trong tháng tính theo ngày nghỉ của đơn đã duyệt, đã gồm trong cột Phép (ô P) của trang TH.',
    '"Chưa trừ vào quỹ" là đơn nghỉ bù tạo trước khi bật quản lý quỹ: cần kiểm tra số dư đầu kỳ đã trừ các ngày này chưa.',
    'Quỹ còn dùng được và đang giữ chỗ là số tại thời điểm xuất (sổ quỹ không lưu số dư theo từng ngày).',
  ].filter((n): n is string => typeof n === 'string');
  for (const note of notes) {
    rows.push(pad([text(note, 'textWrap')]));
    merges.push({ s: { r: rows.length - 1, c: 0 }, e: { r: rows.length - 1, c: width - 1 } });
  }
  return {
    name: 'QUY-NB',
    rows,
    merges,
    widths: [24, 12, 14, 11, 11, 14, 16, 12, 14, 14, 12, 16, 12, 12],
    heights: { 1: 62 },
  };
}

/** Các trang của tệp xuất lương: TH (bảng chấm công), CT (công tác), LTG-CĐ (làm thêm giờ, ca đêm), QUY-NB (quỹ nghỉ bù). */
export function buildPayrollWorkbook(input: PayrollInput): PayrollWorkbook {
  const options = input.options ?? DEFAULT_PAYROLL_OPTIONS;
  const sheets: PayrollSheet[] = [buildPayrollMainSheet(input)];
  if (options.tripsSheet) sheets.push(buildTripSheet(input));
  if (options.overtimeSheet) sheets.push(buildOvertimeSheet(input));
  if (options.fundSheet) sheets.push(buildFundSheet(input));
  return { sheets };
}
