import type { HrmBoardDay, HrmBoardEmployee } from '@enterprise-platform/contracts-hrm';
import {
  buildPayrollWorkbook,
  DEFAULT_PAYROLL_OPTIONS,
  sortPayrollEmployees,
  type PayrollMainSheet,
  columnLetter,
  dayCapacity,
  payrollEmployeeFigures,
  payrollOffDayDeduction,
  dateVn,
  payrollDayCell,
  payrollOvertimeHours,
  payrollRowTotals,
} from './payroll-timesheet-sheet';

const day = (over: Partial<HrmBoardDay> = {}): HrmBoardDay => ({
  date: '2026-10-05',
  kind: 'WORK',
  status: 'PRESENT',
  shiftCode: 'HC',
  shiftName: 'Hành chính',
  shiftStart: '08:00',
  shiftEnd: '17:00',
  checkIn: '08:00',
  checkOut: '17:00',
  scheduledMinutes: 480,
  workedMinutes: 480,
  paidMinutes: 480,
  workdayUnits: 1,
  lateMinutes: 0,
  earlyLeaveMinutes: 0,
  otMinutes: 0,
  anomalies: [],
  leave: null,
  tripId: null,
  holidayName: null,
  adjusted: false,
  ...over,
});

const leave = (paid: boolean, days: number) => ({ requestId: 'l1', reasonName: 'Nghỉ', paid, annual: false, days });
const trip = (minutes: number | null) => ({ kind: 'TRIP' as const, id: 't1', minutes, label: null });

describe('payrollDayCell', () => {
  it('lấy đúng số công thực tế, kể cả số lẻ', () => {
    expect(payrollDayCell(day({ workdayUnits: 1 }))).toBe(1);
    expect(payrollDayCell(day({ workdayUnits: 0.5 }))).toBe(0.5);
    expect(payrollDayCell(day({ workdayUnits: 0.75 }))).toBe(0.75);
  });

  it('công tác cả ngày là CT, nửa ngày là CT/2', () => {
    expect(payrollDayCell(day({ tripId: 't1', status: 'TRIP', sources: [trip(480)] }))).toBe('CT');
    expect(payrollDayCell(day({ tripId: 't1', status: 'TRIP', sources: [trip(240)] }))).toBe('CT/2');
  });

  it('ngày nghỉ tuần có đơn công tác phủ tới vẫn là CT', () => {
    expect(payrollDayCell(day({ kind: 'OFF', status: 'OFF', scheduledMinutes: 0, tripId: 't1', sources: [trip(null)] }))).toBe('CT');
  });

  it('nghỉ có lương P, nửa ngày P/2; không lương KL, nửa ngày KL/2', () => {
    expect(payrollDayCell(day({ status: 'PAID_LEAVE', leave: leave(true, 1) }))).toBe('P');
    expect(payrollDayCell(day({ status: 'PAID_LEAVE', leave: leave(true, 0.5) }))).toBe('P/2');
    expect(payrollDayCell(day({ status: 'UNPAID_LEAVE', leave: leave(false, 1) }))).toBe('KL');
    expect(payrollDayCell(day({ status: 'UNPAID_LEAVE', leave: leave(false, 0.5) }))).toBe('KL/2');
  });

  it('phép năm tính là P', () => {
    expect(payrollDayCell(day({ status: 'ANNUAL_LEAVE', leave: { ...leave(true, 1), annual: true } }))).toBe('P');
  });

  it('ngày nghỉ tuần N, không chấm công x, thiếu công vào/ra 0, chưa có lịch hoặc chưa tới thì để trống', () => {
    expect(payrollDayCell(day({ kind: 'OFF', status: 'OFF', workdayUnits: 0 }))).toBe('N');
    expect(payrollDayCell(day({ status: 'ABSENT', workdayUnits: 0 }))).toBe('x');
    expect(payrollDayCell(day({ status: 'ABNORMAL', workdayUnits: 0 }))).toBe(0);
    expect(payrollDayCell(day({ status: 'NO_SCHEDULE', workdayUnits: 0 }))).toBe('');
    expect(payrollDayCell(day({ status: 'FUTURE', workdayUnits: 0 }))).toBe('');
    expect(payrollDayCell(undefined)).toBe('');
  });

  it('lễ hưởng lương lấy số công, lễ không lương là N', () => {
    expect(payrollDayCell(day({ kind: 'HOLIDAY', status: 'HOLIDAY', workdayUnits: 1 }))).toBe(1);
    expect(payrollDayCell(day({ kind: 'HOLIDAY', status: 'HOLIDAY', workdayUnits: 0 }))).toBe('N');
  });
});

describe('payrollRowTotals', () => {
  it('cộng công, công tác lẻ 0.5, phép, không lương như mẫu', () => {
    const cells = [1, 1, 0.5, 'N', 'CT', 'CT', 'CT/2', 'P', 'P/2', 'KL', 'KL/2', 'x', 0, 'ON'];
    const t = payrollRowTotals(cells);
    // Số 2.5 + P 1 + P/2 1 + CT 2 + CT/2 1 + KL/2 0.5.
    expect(t.workdays).toBe(8);
    // Số 2.5 + nửa của P/2, CT/2, KL/2 = 1.5.
    expect(t.office).toBe(4);
    expect(t.paidLeave).toBe(1.5);
    expect(t.unpaid).toBe(3.5);
    expect(t.online).toBe(1);
    expect(t.trip).toBe(2.5);
  });

  it('công tác 15 ngày rưỡi', () => {
    const cells = [...Array.from({ length: 15 }, () => 'CT'), 'CT/2'];
    expect(payrollRowTotals(cells).trip).toBe(15.5);
  });
});

describe('helpers', () => {
  it('đổi chỉ số cột sang chữ cái', () => {
    expect(columnLetter(0)).toBe('A');
    expect(columnLetter(25)).toBe('Z');
    expect(columnLetter(26)).toBe('AA');
    expect(columnLetter(42)).toBe('AQ');
  });

  it('ngày dd/MM/yyyy', () => {
    expect(dateVn('2026-10-02')).toBe('02/10/2026');
    expect(dateVn(null)).toBe('');
  });
});

function employee(): HrmBoardEmployee {
  const days: Record<string, HrmBoardDay> = {};
  for (let d = 1; d <= 31; d += 1) {
    const date = `2026-10-${String(d).padStart(2, '0')}`;
    days[date] = day({ date, workdayUnits: d % 7 === 0 ? 0.5 : 1 });
  }
  days['2026-10-02'] = day({ date: '2026-10-02', status: 'PAID_LEAVE', leave: leave(true, 1) });
  days['2026-10-03'] = day({ date: '2026-10-03', status: 'TRIP', tripId: 't1', sources: [trip(480)] });
  return {
    employeeId: 'e1',
    employeeCode: 'NV001',
    employeeName: 'Nguyễn Văn A',
    departmentName: 'Phòng A',
    positionName: 'Nhân viên',
    days,
    standard: { mode: 'DYNAMIC', workdays: 24.5 },
    totals: { otMinutes: 90 } as HrmBoardEmployee['totals'],
  };
}

describe('buildPayrollWorkbook', () => {
  const calendar = Array.from({ length: 31 }, (_, i) => ({
    date: `2026-10-${String(i + 1).padStart(2, '0')}`,
    weekday: (4 + i) % 7,
    kind: 'WORK' as const,
  })) as never;

  it('dựng ba trang TH, CT, LTG-CĐ với công thức tổng và bảng ký hiệu', () => {
    const wb = buildPayrollWorkbook({
      board: { calendar },
      employees: [employee()],
      month: '2026-10',
      overtime: null,
      trips: [],
      overtimeRequests: [],
    });
    expect(wb.sheets.map((s) => s.name)).toEqual(['TH', 'CT', 'LTG-CĐ']);
    const main = wb.sheets[0]!;
    const row = main.rows[5]!;
    expect(row[1]!.v).toBe('Nguyễn Văn A');
    expect(row[3 + 1]!.v).toBe('P');
    expect(row[3 + 2]!.v).toBe('CT');
    // Công chuẩn lấy từ cấu hình; giờ làm thêm lấy theo bảng công khi chưa bật chính sách: 90 phút = 1.5 giờ.
    expect(row[3 + 31]!.v).toBe(24.5);
    expect(row[3 + 34]!.v).toBe(1.5);
    const formula = row[3 + 32]!.f!;
    expect(formula).toContain('SUM(D6:AH6)');
    expect(formula).toContain('COUNTIF(D6:AH6,"CT/2")');
  });

  it('chọn cột: bỏ cột ngày thì cột tổng là giá trị, thêm mã và phòng ban, bỏ bảng ký hiệu và trang phụ', () => {
    const wb = buildPayrollWorkbook({
      board: { calendar },
      employees: [employee()],
      month: '2026-10',
      overtime: null,
      trips: [],
      overtimeRequests: [],
      options: {
        ...DEFAULT_PAYROLL_OPTIONS,
        columns: ['name', 'code', 'department', 'workdays', 'trip'],
        legend: false,
        tripsSheet: false,
        overtimeSheet: false,
      },
    });
    expect(wb.sheets.map((s) => s.name)).toEqual(['TH']);
    const main = wb.sheets[0] as PayrollMainSheet;
    expect(main.layout.columnKeys).toEqual(['name', 'code', 'department', 'workdays', 'trip']);
    expect(main.rows[3]!.map((c) => c.v)).toEqual(['No.', 'Họ và tên', 'Mã nhân viên', 'Phòng ban', 'Ngày công làm việc', 'Công tác']);
    const row = main.rows[main.layout.firstEmployee]!;
    expect(row.map((c) => c.v).slice(0, 4)).toEqual([1, 'Nguyễn Văn A', 'NV001', 'Phòng A']);
    expect(row[4]!.f).toBeUndefined();
    expect(main.rows.at(-1)![0]!.v).toBe('TỔNG CỘNG');
  });

  it('tắt công thức thì chỉ ghi giá trị; ẩn dòng thứ thì tiêu đề một dòng', () => {
    const wb = buildPayrollWorkbook({
      board: { calendar },
      employees: [employee()],
      month: '2026-10',
      overtime: null,
      trips: [],
      overtimeRequests: [],
      options: { ...DEFAULT_PAYROLL_OPTIONS, formulas: false, weekdayRow: false },
    });
    const main = wb.sheets[0] as PayrollMainSheet;
    expect(main.layout.headerRows).toBe(1);
    expect(main.layout.firstEmployee).toBe(4);
    expect(main.rows.flat().some((c) => c.f)).toBe(false);
  });

  it('sắp xếp nhân viên theo cột tổng giảm dần', () => {
    const a = { ...employee(), employeeId: 'a', employeeName: 'An', totals: { otMinutes: 60 } as HrmBoardEmployee['totals'] };
    const b = { ...employee(), employeeId: 'b', employeeName: 'Bình', totals: { otMinutes: 600 } as HrmBoardEmployee['totals'] };
    const ctx = { board: { calendar }, overtime: null };
    expect(sortPayrollEmployees([a, b], 'overtime', 'desc', ctx).map((e) => e.employeeName)).toEqual(['Bình', 'An']);
    expect(sortPayrollEmployees([b, a], 'name', 'asc', ctx).map((e) => e.employeeName)).toEqual(['An', 'Bình']);
  });

  it('giờ làm thêm theo chính sách khi đã bật', () => {
    expect(payrollOvertimeHours(employee(), [{ employeeId: 'e1', payrollHours: 91.5 } as never])).toBe(91.5);
    expect(payrollOvertimeHours(employee(), [])).toBe(0);
  });
});

describe('trừ CT ngày nghỉ và nghỉ sau ca đêm (theo bảng công tháng 10)', () => {
  it('sức chứa công theo ca: ngày đủ 1, ca sáng thứ Bảy 0,5, ngày nghỉ 0', () => {
    expect(dayCapacity(480)).toBe(1);
    expect(dayCapacity(240)).toBe(0.5);
    expect(dayCapacity(0)).toBe(0);
  });

  it('CT chủ nhật trừ 1, CT và phép thứ Bảy trừ 0,5, ngày thường không trừ', () => {
    const cells = ['CT', 'CT', 'CT', 1, 'P'];
    expect(payrollOffDayDeduction(cells, [1, 0.5, 0, 1, 0.5])).toBe(2);
  });

  it('ngày công làm việc = công + CT/phép - CT chủ nhật, thứ Bảy - ngày nghỉ sau ca đêm', () => {
    const days: Record<string, HrmBoardDay> = {};
    const calendar: { date: string }[] = [];
    // Tuần có thứ Sáu CT, thứ Bảy CT (ca 4 giờ), chủ nhật CT (không ca), thứ Hai CT.
    const spec: [string, number, boolean][] = [
      ['2026-10-02', 480, true],
      ['2026-10-03', 240, true],
      ['2026-10-04', 0, true],
      ['2026-10-05', 480, true],
    ];
    for (const [date, scheduled] of spec) {
      calendar.push({ date });
      days[date] = day({ date, scheduledMinutes: scheduled, status: 'TRIP', tripId: 't', sources: [trip(scheduled || null)], kind: scheduled ? 'WORK' : 'OFF' });
    }
    const emp = { ...employee(), days };
    const figures = payrollEmployeeFigures(emp, calendar, [{ employeeId: 'e1', nightRestDays: 1 } as never]);
    // 4 ô CT = 4; trừ chủ nhật 1 và thứ Bảy 0,5; trừ 1 ngày nghỉ sau ca đêm => 1,5. Cột Công tác vẫn đếm 4 ngày theo đơn.
    expect(figures.summary.tripOff).toBe(1.5);
    expect(figures.summary.nightRest).toBe(1);
    expect(figures.summary.workdays).toBe(1.5);
    expect(figures.summary.trip).toBe(4);
  });
});
