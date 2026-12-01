/**
 * Bảng chấm công xuất lương (Excel): trang TH (mỗi nhân viên một dòng, mỗi ngày một ô, các cột tổng là công thức Excel
 * để sửa tay ô ngày thì cột tổng tự cập nhật), trang CT (đơn công tác) và trang LTG-CĐ (làm thêm giờ, ca đêm).
 * Chỉ dựng dữ liệu thuần; việc ghi ra tệp nằm ở `downloadPayrollWorkbook` trong hrm-xlsx.ts.
 */
import type {
  HrmBoardDay,
  HrmBoardEmployee,
  HrmOvertimeMonthSummary,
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
  compOff: 'NB',
  online: 'ON',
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
 * Nội dung ô ngày theo bảng ký hiệu: CT / CT/2 công tác, P / P/2 nghỉ có lương, KL / KL/2 nghỉ không lương, N ngày nghỉ tuần,
 * x không chấm công, 0 thiếu công vào/ra, còn lại là số công thực tế (giữ nguyên số lẻ). Ô rỗng: chưa tới ngày hoặc chưa có lịch.
 */
export function payrollDayCell(day: HrmBoardDay | undefined): string | number {
  if (!day) return '';
  const trip = tripShare(day);
  if (trip >= 1) return PAYROLL_CODES.trip;
  const leave = day.leave && day.leave.days > 0 ? day.leave : null;
  if (leave && leave.days >= 1) return leave.paid || leave.annual ? PAYROLL_CODES.paid : PAYROLL_CODES.unpaid;
  if (trip > 0) return PAYROLL_CODES.tripHalf;
  if (leave) return leave.paid || leave.annual ? PAYROLL_CODES.paidHalf : PAYROLL_CODES.unpaidHalf;
  switch (day.status) {
    case 'OFF':
      return PAYROLL_CODES.off;
    case 'HOLIDAY':
      return day.workdayUnits > 0 ? round2(day.workdayUnits) : PAYROLL_CODES.off;
    case 'ABNORMAL':
      return PAYROLL_CODES.missing;
    case 'ABSENT':
      return PAYROLL_CODES.noPunch;
    case 'NO_SCHEDULE':
    case 'FUTURE':
      return '';
    default:
      return round2(day.workdayUnits);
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
  const halves = count(PAYROLL_CODES.paidHalf) + count(PAYROLL_CODES.tripHalf) + count(PAYROLL_CODES.unpaidHalf);
  return {
    workdays: round2(
      numeric +
        count(PAYROLL_CODES.paid) +
        count(PAYROLL_CODES.paidHalf) +
        count(PAYROLL_CODES.trip) +
        count(PAYROLL_CODES.tripHalf) +
        count(PAYROLL_CODES.unpaidHalf) * 0.5,
    ),
    office: round2(numeric + halves * 0.5),
    paidLeave: round2(count(PAYROLL_CODES.paid) + count(PAYROLL_CODES.paidHalf) * 0.5),
    unpaid: round2(
      count(PAYROLL_CODES.missing) + count(PAYROLL_CODES.noPunch) + count(PAYROLL_CODES.unpaid) + count(PAYROLL_CODES.unpaidHalf) * 0.5,
    ),
    online: count(PAYROLL_CODES.online),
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
 * Số công phải trừ khỏi "Ngày công làm việc" vì ô P, P/2, CT, CT/2 rơi vào ngày nghỉ hoặc thứ Bảy: mỗi ô tính 1 trong công thức,
 * nhưng ngày đó chỉ có sức chứa 0 (Chủ nhật, lễ) hoặc 0,5 (thứ Bảy). Theo bảng công tháng 10 của công ty: CT chủ nhật không tính
 * công (giờ làm đã vào giờ làm thêm), CT thứ Bảy tính 0,5.
 */
export function payrollOffDayDeduction(cells: readonly (string | number)[], capacities: readonly number[]): number {
  const counted = new Set<string | number>([PAYROLL_CODES.paid, PAYROLL_CODES.paidHalf, PAYROLL_CODES.trip, PAYROLL_CODES.tripHalf]);
  let total = 0;
  cells.forEach((c, i) => {
    if (counted.has(c)) total += Math.max(0, 1 - (capacities[i] ?? 1));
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
  { code: PAYROLL_CODES.trip, label: 'Công tác' },
  { code: PAYROLL_CODES.noPunch, label: 'Không chấm công' },
  { code: PAYROLL_CODES.tripHalf, label: 'Nửa công tác' },
  { code: PAYROLL_CODES.unpaid, label: 'Nghỉ không lương' },
  { code: PAYROLL_CODES.unpaidHalf, label: 'Nửa ngày nghỉ không lương' },
  { code: PAYROLL_CODES.compOff, label: 'Nghỉ bù cho ngày làm thêm' },
  { code: PAYROLL_CODES.online, label: 'Làm online (điền tay)' },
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
  | 'trip'
  | 'tripOff'
  | 'nightRest';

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
  { key: 'trip', label: 'Công tác', summary: true },
  { key: 'tripOff', label: 'Trừ CT/phép ngày nghỉ, thứ Bảy', summary: true },
  { key: 'nightRest', label: 'Trừ ngày nghỉ sau ca đêm', summary: true },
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
}

export const DEFAULT_PAYROLL_OPTIONS: PayrollOptions = {
  columns: ['name', 'position', 'days', 'standard', 'workdays', 'meal', 'overtime', 'office', 'paidLeave', 'unpaid', 'online', 'trip', 'tripOff', 'nightRest'],
  weekdayRow: true,
  legend: true,
  formulas: true,
  tripsSheet: true,
  overtimeSheet: true,
};

export interface PayrollInput {
  readonly board: Pick<HrmTimesheetBoard, 'calendar'>;
  readonly employees: readonly HrmBoardEmployee[];
  readonly month: string;
  /** Tổng hợp làm thêm theo chính sách; null khi chưa bật quy tắc làm thêm hoặc không đọc được. */
  readonly overtime: readonly HrmOvertimeMonthSummary[] | null;
  readonly trips: readonly Record<string, HrmReportCell>[];
  readonly overtimeRequests: readonly Record<string, HrmReportCell>[];
  readonly options?: PayrollOptions;
}

/** Giờ làm thêm/ca đêm của nhân viên: theo chính sách làm thêm khi đã bật, ngược lại cộng giờ làm thêm đã duyệt trong bảng công. */
export function payrollOvertimeHours(
  emp: HrmBoardEmployee,
  summary: readonly HrmOvertimeMonthSummary[] | null,
): number {
  if (summary) return round2(summary.find((s) => s.employeeId === emp.employeeId)?.payrollHours ?? 0);
  return round2(emp.totals.otMinutes / 60);
}

/** Số liệu một nhân viên của bảng chấm công: các ô ngày và giá trị các cột tổng (dùng để sắp xếp, xem trước và xuất). */
export function payrollEmployeeFigures(
  emp: HrmBoardEmployee,
  calendar: readonly { readonly date: string }[],
  overtime: readonly HrmOvertimeMonthSummary[] | null,
) {
  const cells = calendar.map((d) => payrollDayCell(emp.days[d.date]));
  const totals = payrollRowTotals(cells);
  const tripOff = payrollOffDayDeduction(
    cells,
    calendar.map((d) => dayCapacity(emp.days[d.date]?.scheduledMinutes ?? 0)),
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

  rows.push(pad([text('BẢNG CHẤM CÔNG', 'title')]));
  fullMerge(0, 0, width - 1);
  rows.push(pad([text(`THÁNG ${mm} NĂM ${year}`, 'subtitle')]));
  fullMerge(1, 0, width - 1);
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
    const cell = (key: PayrollSummaryKey): string => `${columnLetter(colOf(key))}${excelRow}`;
    const formulaOf: Partial<Record<PayrollSummaryKey, string>> = hasDays && formulas
      ? {
          workdays:
            `SUM(${range})+${count('P')}+${count('P/2')}+${count('CT')}+${count('CT/2')}+${count('KL/2')}*0.5` +
            // Trừ CT/phép rơi vào ngày nghỉ, thứ Bảy và ngày nghỉ sau ca đêm: lấy từ ô cột trừ, hoặc số cố định khi cột bị ẩn.
            `-${colOf('tripOff') >= 0 ? cell('tripOff') : figures.summary.tripOff}` +
            `-${colOf('nightRest') >= 0 ? cell('nightRest') : figures.summary.nightRest}`,
          office: `SUM(${range})+(${count('P/2')}+${count('CT/2')}+${count('KL/2')})*0.5`,
          paidLeave: `${count('P')}+${count('P/2')}*0.5`,
          unpaid: `${count(0)}+${count('x')}+${count('KL')}+${count('KL/2')}*0.5`,
          online: count('ON'),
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
    for (const l of LEGEND) {
      const row = pad([{ v: l.code, s: 'legend' }, text(l.label, 'text'), text('', 'text')]);
      if (width > 2) fullMerge(rows.length, 1, 2);
      rows.push(row);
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

const TRIP_HEAD = ['STT', 'Tên nhân viên', 'Mô tả', 'Lý do công tác', 'Từ ngày', 'Đến ngày', 'Số ngày', 'Mã dự án liên quan', 'Dự án liên quan'];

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
        text(Number(r['days'] ?? 0), 'num'),
        text(String(r['projectCode'] ?? ''), 'textWrap'),
        text(String(r['projectName'] ?? ''), 'textWrap'),
      ]);
    });
    const last = rows.length;
    const sum = group.rows.reduce((n, r) => n + Number(r['days'] ?? 0), 0);
    const total = pad([text('TỔNG', 'total')]);
    for (let c = 1; c < width; c += 1) total[c] = text('', 'total');
    total[6] = { v: round2(sum), f: `SUM(G${first}:G${last})`, s: 'totalNum' };
    merges.push({ s: { r: rows.length, c: 0 }, e: { r: rows.length, c: 5 } });
    rows.push(total);
  }
  return { name: 'CT', rows, merges, widths: [6, 22, 34, 24, 12, 12, 9, 18, 40], heights: { 1: 28 } };
}

const OT_HEAD = [
  'Họ và tên',
  'Từ ngày',
  'Đến ngày',
  'Mô tả',
  'Dự án liên quan',
  'Thời gian làm thêm',
  'Số giờ làm thêm + Ca đêm',
  'Tổng cộng giờ',
];
const OT_SUMMARY = ['Làm thêm giờ', 'Làm ca đêm', 'Giờ tính lương (làm thêm + ca đêm)', 'Giờ làm thêm vượt trần', 'Ngày nghỉ bù đề xuất'];

function buildOvertimeSheet(input: PayrollInput): PayrollSheet {
  const [year, mm] = input.month.split('-');
  const rows: PayrollCell[][] = [];
  const merges: PayrollSheet['merges'][number][] = [];
  const width = OT_HEAD.length + OT_SUMMARY.length;
  const pad = (cells: PayrollCell[]) => [...cells, ...Array.from({ length: width - cells.length }, () => blank())];
  rows.push(pad([text(`BẢNG LÀM THÊM GIỜ - CA ĐÊM THÁNG ${mm}/${year}`, 'title')]));
  merges.push({ s: { r: 0, c: 0 }, e: { r: 0, c: width - 1 } });
  rows.push([...OT_HEAD, ...OT_SUMMARY].map((h) => text(h, 'head')));
  for (const group of groupByEmployee(input.overtimeRequests, input.employees)) {
    const first = rows.length + 1;
    for (const r of group.rows) {
      rows.push(
        pad([
          text(group.emp.employeeName, 'text'),
          text(dateVn(r['startDate']), 'num'),
          text(dateVn(r['endDate']), 'num'),
          text(String(r['description'] ?? ''), 'textWrap'),
          text(String(r['projectName'] ?? ''), 'textWrap'),
          text(String(r['windows'] ?? ''), 'textWrap'),
          text(String(r['hours'] ?? ''), 'num'),
          text(Number(r['totalHours'] ?? 0), 'num'),
        ]),
      );
    }
    const last = rows.length;
    const hours = group.rows.reduce((n, r) => n + Number(r['totalHours'] ?? 0), 0);
    const policy = input.overtime?.find((s) => s.employeeId === group.emp.employeeId) ?? null;
    const total = pad([text('TỔNG', 'total')]);
    for (let c = 1; c < width; c += 1) total[c] = text('', 'total');
    total[7] = { v: round2(hours), f: `SUM(H${first}:H${last})`, s: 'totalNum' };
    if (policy) {
      const values = [policy.countedOtHours, policy.nightHours, policy.payrollHours, policy.excessOtHours, policy.compDays];
      values.forEach((v, i) => (total[OT_HEAD.length + i] = text(round2(v), 'totalNum')));
    }
    merges.push({ s: { r: rows.length, c: 0 }, e: { r: rows.length, c: 6 } });
    rows.push(total);
  }
  return {
    name: 'LTG-CĐ',
    rows,
    merges,
    widths: [22, 12, 12, 34, 34, 28, 16, 12, 12, 12, 16, 14, 14],
    heights: { 1: 44 },
  };
}

/** Ba trang của tệp xuất lương: TH (bảng chấm công), CT (công tác), LTG-CĐ (làm thêm giờ, ca đêm). */
export function buildPayrollWorkbook(input: PayrollInput): PayrollWorkbook {
  const options = input.options ?? DEFAULT_PAYROLL_OPTIONS;
  const sheets: PayrollSheet[] = [buildPayrollMainSheet(input)];
  if (options.tripsSheet) sheets.push(buildTripSheet(input));
  if (options.overtimeSheet) sheets.push(buildOvertimeSheet(input));
  return { sheets };
}
