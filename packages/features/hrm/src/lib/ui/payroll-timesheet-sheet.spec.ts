import type { HrmBoardDay, HrmBoardEmployee } from '@enterprise-platform/contracts-hrm';
import {
  buildPayrollWorkbook,
  PAYROLL_COLUMNS,
  nightRestNote,
  DEFAULT_PAYROLL_OPTIONS,
  sortPayrollEmployees,
  type PayrollMainSheet,
  columnLetter,
  dayCapacity,
  payrollDayCapacity,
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

describe('payrollDayCell: làm việc từ xa ON / ON/2', () => {
  const remote = (over: Partial<HrmBoardDay> = {}) => day({ remote: true, ...over });

  it('remoteShare 1 hoặc thiếu (dữ liệu cũ, app mobile) là ON; nửa ngày là ON/2; kể cả khi đã có chấm công', () => {
    expect(payrollDayCell(remote({ remoteShare: 1 }))).toBe('ON');
    expect(payrollDayCell(remote())).toBe('ON');
    expect(payrollDayCell(remote({ remoteShare: 0.5 }))).toBe('ON/2');
    expect(payrollDayCell(remote({ remoteShare: 0.5, status: 'LATE', workdayUnits: 0.75 }))).toBe('ON/2');
  });

  it('chưa chấm công, thiếu công, vắng hay chưa tới ngày: vẫn ON / ON/2 (đơn đã duyệt thay cho chấm công)', () => {
    for (const status of ['ABSENT', 'ABNORMAL', 'FUTURE'] as const) {
      expect(payrollDayCell(remote({ status, workdayUnits: 0 }))).toBe('ON');
      expect(payrollDayCell(remote({ status, workdayUnits: 0, remoteShare: 0.5 }))).toBe('ON/2');
    }
  });

  it('không có phần remote (remoteShare 0) hoặc không phải ngày làm việc thì không ra ON', () => {
    expect(payrollDayCell(remote({ remoteShare: 0 }))).toBe(1);
    expect(payrollDayCell(remote({ kind: 'OFF', status: 'OFF', workdayUnits: 0 }))).toBe('N');
    expect(payrollDayCell(remote({ status: 'NO_SCHEDULE', kind: 'NO_SCHEDULE', workdayUnits: 0 }))).toBe('');
    expect(payrollDayCell(day({ remoteShare: 0.5 }))).toBe(1);
  });

  it('công tác, nghỉ phép (kể cả nghỉ bù), nghỉ không lương cùng ngày thắng ON; nửa ngày remote + nửa ngày nghỉ giữ ký hiệu nghỉ', () => {
    expect(payrollDayCell(remote({ tripId: 't1', status: 'TRIP', sources: [trip(480)] }))).toBe('CT');
    expect(payrollDayCell(remote({ tripId: 't1', status: 'TRIP', sources: [trip(240)], remoteShare: 0.5 }))).toBe('CT/2');
    expect(payrollDayCell(remote({ status: 'PAID_LEAVE', leave: leave(true, 1) }))).toBe('P');
    expect(payrollDayCell(remote({ status: 'PAID_LEAVE', leave: leave(true, 0.5), remoteShare: 0.5 }))).toBe('P/2');
    expect(payrollDayCell(remote({ status: 'PAID_LEAVE', leave: { ...leave(true, 0.5), compOffDays: 0.5 }, remoteShare: 0.5 }))).toBe('P/2');
    expect(payrollDayCell(remote({ status: 'UNPAID_LEAVE', leave: leave(false, 1) }))).toBe('KL');
    expect(payrollDayCell(remote({ status: 'UNPAID_LEAVE', leave: leave(false, 0.5), remoteShare: 0.5 }))).toBe('KL/2');
  });
});

describe('payrollRowTotals', () => {
  it('ON/2: cộng 0,5 vào Làm Online, 0,5 vào ngày công làm việc và 0,5 vào Văn phòng; ON cả ngày chỉ vào Làm Online', () => {
    const t = payrollRowTotals([1, 'ON', 'ON/2', 'ON/2', 'N']);
    expect(t.online).toBe(2);
    expect(t.workdays).toBe(2);
    expect(t.office).toBe(2);
    expect(payrollRowTotals(['ON', 'ON']).workdays).toBe(0);
    expect(payrollRowTotals(['ON/2']).online).toBe(0.5);
  });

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

  it('dựng bốn trang TH, CT, LTG-CĐ, QUY-NB với công thức tổng và bảng ký hiệu', () => {
    const wb = buildPayrollWorkbook({
      board: { calendar },
      employees: [employee()],
      month: '2026-10',
      overtime: null,
      trips: [],
      overtimeRequests: [],
    });
    expect(wb.sheets.map((s) => s.name)).toEqual(['TH', 'CT', 'LTG-CĐ', 'QUY-NB']);
    const main = wb.sheets[0]!;
    const row = main.rows[7]!;
    expect(row[1]!.v).toBe('Nguyễn Văn A');
    expect(row[3 + 1]!.v).toBe('P');
    expect(row[3 + 2]!.v).toBe('CT');
    // Công chuẩn lấy từ cấu hình; giờ làm thêm lấy theo bảng công khi chưa bật chính sách: 90 phút = 1.5 giờ.
    expect(row[3 + 31]!.v).toBe(24.5);
    expect(row[3 + 34]!.v).toBe(1.5);
    const formula = row[3 + 32]!.f!;
    expect(formula).toContain('SUM(D8:AH8)');
    expect(formula).toContain('COUNTIF(D8:AH8,"CT/2")');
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
        fundSheet: false,
      },
    });
    expect(wb.sheets.map((s) => s.name)).toEqual(['TH']);
    const main = wb.sheets[0] as PayrollMainSheet;
    expect(main.layout.columnKeys).toEqual(['name', 'code', 'department', 'workdays', 'trip']);
    expect(main.rows[(main as PayrollMainSheet).layout.headerStart]!.map((c) => c.v)).toEqual(['No.', 'Họ và tên', 'Mã nhân viên', 'Phòng ban', 'Ngày công làm việc', 'Số ngày công tác']);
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
    expect(main.layout.firstEmployee).toBe(6);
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

describe('công tác vào ngày nghỉ / lễ: ô CT, không cộng ngày công, vẫn đếm số ngày công tác', () => {
  const restTrip = (date: string, over: Partial<HrmBoardDay>) =>
    day({ date, status: 'TRIP', tripId: 't', sources: [trip(null)], workedMinutes: 0, ...over });

  it('ô ngày ghi CT cho ngày nghỉ tuần, lễ không ca và lễ còn ca', () => {
    expect(payrollDayCell(restTrip('2026-10-04', { kind: 'OFF', scheduledMinutes: 0, paidMinutes: 0, workdayUnits: 0 }))).toBe('CT');
    expect(payrollDayCell(restTrip('2026-09-02', { kind: 'HOLIDAY', scheduledMinutes: 0, paidMinutes: 0, workdayUnits: 0 }))).toBe('CT');
    expect(payrollDayCell(restTrip('2026-09-02', { kind: 'HOLIDAY', sources: [trip(480)], workdayUnits: 1 }))).toBe('CT');
  });

  it('sức chứa trừ của ô CT ngày nghỉ / lễ = số công thật của ngày; ngày làm việc và ô khác theo ca', () => {
    expect(payrollDayCapacity(restTrip('2026-10-04', { kind: 'OFF', scheduledMinutes: 0, workdayUnits: 0 }), 'CT')).toBe(0);
    // Lễ còn ca: có lương giữ 1 công lễ, không lương 0 công.
    expect(payrollDayCapacity(restTrip('2026-09-02', { kind: 'HOLIDAY', workdayUnits: 1 }), 'CT')).toBe(1);
    expect(payrollDayCapacity(restTrip('2026-09-02', { kind: 'HOLIDAY', workdayUnits: 0, paidMinutes: 0 }), 'CT')).toBe(0);
    expect(payrollDayCapacity(day({ status: 'TRIP', tripId: 't', sources: [trip(480)] }), 'CT')).toBe(1);
    expect(payrollDayCapacity(day({ kind: 'HOLIDAY', status: 'HOLIDAY', workdayUnits: 0 }), 0)).toBe(1);
    expect(payrollDayCapacity(undefined, '')).toBe(0);
  });

  it('cột Ngày công làm việc không cộng CT ngày nghỉ / lễ không lương; cột Số ngày công tác đếm mọi ô CT', () => {
    const days: Record<string, HrmBoardDay> = {
      '2026-10-02': day({ date: '2026-10-02', status: 'TRIP', tripId: 't', sources: [trip(480)] }),
      '2026-10-04': restTrip('2026-10-04', { kind: 'OFF', scheduledMinutes: 0, paidMinutes: 0, workdayUnits: 0, otMinutes: 120 }),
      '2026-10-05': day({ date: '2026-10-05' }),
      '2026-10-06': restTrip('2026-10-06', { kind: 'HOLIDAY', paidMinutes: 0, workdayUnits: 0, sources: [trip(480)] }),
      '2026-10-07': restTrip('2026-10-07', { kind: 'HOLIDAY', paidMinutes: 480, workdayUnits: 1, sources: [trip(480)] }),
    };
    const calendar = Object.keys(days).map((date) => ({ date }));
    const figures = payrollEmployeeFigures({ ...employee(), days }, calendar, null);
    expect(figures.cells).toEqual(['CT', 'CT', 1, 'CT', 'CT']);
    // 1 (ngày thường) + 1 (CT ngày làm việc) + 1 (lễ có lương giữ công lễ); CT Chủ nhật và lễ không lương không cộng.
    expect(figures.summary.workdays).toBe(3);
    expect(figures.summary.tripOff).toBe(2);
    expect(figures.summary.trip).toBe(4);
  });

  it('cột tổng mang nhãn "Số ngày công tác"', () => {
    expect(PAYROLL_COLUMNS.find((c) => c.key === 'trip')?.label).toBe('Số ngày công tác');
  });
});

describe('nghỉ bù: ghi P trên tab TH và trang quỹ QUY-NB', () => {
  const calendar = [
    { date: '2026-11-10', weekday: 2, kind: 'WORK' },
    { date: '2026-11-11', weekday: 3, kind: 'WORK' },
    { date: '2026-11-12', weekday: 4, kind: 'WORK' },
  ] as never;
  const compOff = (days: number) => ({ requestId: 'c1', reasonName: 'Nghỉ bù', paid: true, annual: false, days, compOffDays: days });

  it('nghỉ bù là nghỉ có phép: cả ngày ghi P, nửa ngày ghi P/2, tab TH không có ký hiệu NB', () => {
    expect(payrollDayCell(day({ status: 'PAID_LEAVE', leave: compOff(1) }))).toBe('P');
    expect(payrollDayCell(day({ status: 'PAID_LEAVE', leave: compOff(0.5) }))).toBe('P/2');
    // Cờ nghỉ bù có nhưng loại nghỉ không đánh dấu có lương vẫn là phép (nghỉ bù luôn là nghỉ có lương).
    expect(payrollDayCell(day({ status: 'PAID_LEAVE', leave: { ...compOff(1), paid: false } }))).toBe('P');
    expect(payrollDayCell(day({ status: 'PAID_LEAVE', leave: leave(true, 1) }))).toBe('P');
  });

  it('tab TH không có cột nghỉ bù: nghỉ bù nằm trong cột Phép', () => {
    expect(PAYROLL_COLUMNS.some((c) => (c.key as string) === 'compOff')).toBe(false);
    const totals = payrollRowTotals([1, 'P', 'P/2', 'N']);
    expect(totals.paidLeave).toBe(1.5);
    expect(totals.workdays).toBe(3);
  });

  it('P rơi vào thứ Bảy hoặc Chủ nhật bị trừ phần vượt sức chứa của ngày', () => {
    expect(payrollOffDayDeduction(['P', 'P/2'], [0.5, 0])).toBe(1.5);
  });

  it('ON/2 chỉ cộng 0,5 công nên chỉ trừ nửa phần chênh sức chứa: thứ Bảy (0,5) trừ 0,25; ngày thường không trừ; ON cả ngày không trừ', () => {
    expect(payrollOffDayDeduction(['ON/2', 'ON/2', 'ON'], [0.5, 1, 0.5])).toBe(0.25);
  });

  it('trang QUY-NB: giờ làm thêm theo chính sách, ngày nghỉ bù đã nghỉ, số dư quỹ; chưa bật quy tắc thì chỉ có giờ theo đơn', () => {
    const emp = employee();
    const row = {
      employeeId: 'e1', employeeCode: 'NV001', employeeName: 'Nguyễn Văn A',
      actualOtHours: 50, countedOtHours: 40, excessOtHours: 10, nightHours: 8, payrollHours: 48,
      proposedCompDays: 1.9, nightRestDays: 1, nightRestDates: [] as { date: string; fraction: number }[], compOffDaysTaken: 2, compOffDaysNotInFund: 1, compOffDaysPending: 0.5,
      fundAccruedForMonth: 0, fundAvailable: 3.5, fundReserved: 0.5,
    };
    const input = { board: { calendar }, employees: [emp], month: '2026-11', trips: [], overtimeRequests: [] };
    const on = buildPayrollWorkbook({
      ...input,
      overtime: [row],
      fund: { month: '2026-11', policyEnabled: true, fundEnabled: true, locked: false, rows: [row] },
    }).sheets.find((s) => s.name === 'QUY-NB')!;
    const body = on.rows[2]!.map((c) => c.v);
    expect(body).toEqual(['Nguyễn Văn A', 50, 40, 10, 8, 48, 1.9, 1, 2, 1, 0.5, 0, 3.5, 0.5]);
    expect(on.rows[3]![0]!.v).toBe('TỔNG');
    expect(on.rows[3]![1]!.f).toBe('SUM(B3:B3)');

    const off = buildPayrollWorkbook({
      ...input,
      overtime: null,
      fund: { month: '2026-11', policyEnabled: false, fundEnabled: false, locked: false, rows: [] },
    }).sheets.find((s) => s.name === 'QUY-NB')!;
    // 90 phút đã duyệt = 1,5 giờ; không có trần, giờ vượt, ca đêm.
    expect(off.rows[2]!.map((c) => c.v).slice(0, 6)).toEqual(['Nguyễn Văn A', 1.5, '', '', '', 1.5]);
    expect(off.rows.flat().some((c) => String(c.v).includes('chưa bật'))).toBe(true);
  });

  it('không có cột trừ riêng: số trừ CT ngày nghỉ và nghỉ sau ca đêm nằm thẳng trong công thức Ngày công làm việc', () => {
    const days = {
      '2026-10-03': day({ date: '2026-10-03', scheduledMinutes: 240, status: 'TRIP', tripId: 't', sources: [trip(240)] }),
      '2026-10-04': day({ date: '2026-10-04', kind: 'OFF', status: 'TRIP', scheduledMinutes: 0, tripId: 't', sources: [trip(null)] }),
    };
    const cal = [{ date: '2026-10-03' }, { date: '2026-10-04' }] as never;
    const emp = { ...employee(), days };
    const wb = buildPayrollWorkbook({
      board: { calendar: cal },
      employees: [emp],
      month: '2026-10',
      overtime: [{ employeeId: 'e1', nightRestDays: 1 } as never],
      trips: [],
      overtimeRequests: [],
    });
    const main = wb.sheets[0] as PayrollMainSheet;
    expect(main.layout.columnKeys).not.toContain('tripOff');
    expect(main.rows[main.layout.headerStart]!.map((c) => String(c.v)).join('|')).not.toContain('Trừ');
    const header = main.rows[main.layout.headerStart]!.map((c) => String(c.v));
    const workdays = main.rows[main.layout.firstEmployee]![header.indexOf('Ngày công làm việc')]!;
    // 2 ô CT = 2; trừ thứ Bảy 0,5 và Chủ nhật 1; trừ 1 ngày nghỉ sau ca đêm => còn 0 (không âm).
    expect(workdays.f).toContain('-1.5-1');
    expect(workdays.v).toBe(0);
  });
});

describe('cấu trúc theo bảng mẫu', () => {
  const base = { board: { calendar: [] as never }, employees: [employee()], month: '2026-10' };

  it('CT: tiêu đề hai tầng Ko GĐĐ / Có GĐĐ, số ngày nằm ở Có GĐĐ và dòng TỔNG cộng cả hai', () => {
    const wb = buildPayrollWorkbook({
      ...base,
      overtime: null,
      overtimeRequests: [],
      trips: [{ employeeCode: 'NV001', description: 'Thí nghiệm', startDate: '2026-10-02', endDate: '2026-10-05', days: 4, projectCode: 'P1', projectName: 'Dự án 1' }],
    });
    const ct = wb.sheets.find((s) => s.name === 'CT')!;
    expect(ct.rows[2]!.map((c) => c.v).slice(6, 8)).toEqual(['Ko GĐĐ', 'Có GĐĐ']);
    const data = ct.rows[4]!;
    expect(data[6]!.v).toBe('');
    expect(data[7]!.v).toBe(4);
    expect(ct.rows[5]![7]!.f).toBe('SUM(H5:H5)');
  });

  it('LTG-CĐ: giờ làm thêm và ca đêm theo ca phân loại, giờ tính lương, giờ quy nghỉ bù và ghi chú ngày nghỉ', () => {
    const policy = {
      employeeId: 'e1', employeeCode: 'NV001', employeeName: 'Nguyễn Văn A',
      actualOtHours: 63, countedOtHours: 40, excessOtHours: 23, nightHours: 60, payrollHours: 100,
      proposedCompDays: 4.3, nightRestDays: 1.5,
      nightRestDates: [
        { date: '2026-10-06', fraction: 1 },
        { date: '2026-10-07', fraction: 1 },
        { date: '2026-10-09', fraction: 0.5 },
      ],
      compOffDaysTaken: 0, compOffDaysNotInFund: 0, compOffDaysPending: 0, fundAccruedForMonth: 0, fundAvailable: 0, fundReserved: 0,
    };
    const request = (extra: Record<string, unknown>) => ({
      employeeCode: 'NV001', startDate: '2026-10-03', endDate: '2026-10-04', description: 'x', projectName: '', windows: 'Từ 18:00 đến 04:00', hours: '10', ...extra,
    });
    const wb = buildPayrollWorkbook({
      ...base,
      overtime: [policy],
      trips: [],
      overtimeRequests: [request({ totalHours: 10, otHoursFinal: 2, nightHoursFinal: 8 }), request({ totalHours: 6, otHoursFinal: null, nightHoursFinal: null })],
    });
    const ot = wb.sheets.find((s) => s.name === 'LTG-CĐ')!;
    expect(ot.rows[1]!.map((c) => c.v).slice(8, 14)).toEqual(['Trong đó', '', 'Giờ làm thêm được tính', 'Giờ làm thêm quy ra ngày nghỉ bù tháng kế tiếp', '', 'Ghi chú']);
    expect(ot.rows[3]!.slice(7, 10).map((c) => c.v)).toEqual([10, 2, 8]);
    // Đơn chưa có ca phân loại: toàn bộ là giờ làm thêm.
    expect(ot.rows[4]!.slice(7, 10).map((c) => c.v)).toEqual([6, 6, 0]);
    const first = ot.rows[3]!;
    expect(first[10]!.v).toBe(40);
    expect(first[11]!.f).toBe('I6-K4');
    expect(first[12]!.f).toBe('L4/8*1.5');
    expect(first[13]!.v).toBe('Nghỉ 02 ngày: 06-07/10\nNghỉ nửa ngày: 09/10');
    expect(ot.rows[5]![8]!.f).toBe('SUM(I4:I5)');
  });

  it('nightRestNote: để trống khi không có ngày nghỉ', () => {
    expect(nightRestNote([])).toBe('');
  });
});

describe('làm việc từ xa (ON, ON/2) và cơm ca', () => {
  const build = (columns: string[], days: Record<string, HrmBoardDay>, formulas = true) => {
    const cal = Object.keys(days).map((date) => ({ date })) as never;
    const wb = buildPayrollWorkbook({
      board: { calendar: cal },
      employees: [{ ...employee(), days }],
      month: '2026-10',
      overtime: null,
      trips: [],
      overtimeRequests: [],
      options: { ...DEFAULT_PAYROLL_OPTIONS, formulas, columns: columns as never },
    });
    const main = wb.sheets[0] as PayrollMainSheet;
    const header = main.rows[main.layout.headerStart]!.map((c) => String(c.v));
    const row = main.rows[main.layout.firstEmployee]!;
    const at = (label: string) => row[header.indexOf(label)]!;
    return { row, at };
  };

  it('ngày ON không vào Ngày công làm việc và Ngày tính cơm ca, chỉ vào cột Làm Online', () => {
    const { row, at } = build(['name', 'days', 'workdays', 'meal', 'online'], {
      '2026-10-05': day({ date: '2026-10-05' }),
      '2026-10-06': day({ date: '2026-10-06', remote: true }),
      // Ngày có đơn remote đã duyệt vẫn ra ON dù có chấm công.
      '2026-10-07': day({ date: '2026-10-07', remote: true, remoteShare: 1, status: 'LATE', workdayUnits: 0.75 }),
    });
    // Cột đầu là số thứ tự.
    expect(row.slice(1, 5).map((c) => c.v)).toEqual(['Nguyễn Văn A', 1, 'ON', 'ON']);
    expect(at('Ngày công làm việc').v).toBe(1);
    expect(at('Ngày tính cơm ca').v).toBe(1);
    expect(at('Làm Online').v).toBe(2);
  });

  it('ON/2: nửa ngày tại văn phòng tính 0,5 ngày công, 0,5 cơm ca, 0,5 văn phòng; nửa còn lại vào Làm Online', () => {
    const { row, at } = build(['name', 'days', 'workdays', 'meal', 'office', 'online'], {
      '2026-10-05': day({ date: '2026-10-05' }),
      '2026-10-06': day({ date: '2026-10-06', remote: true, remoteShare: 1 }),
      '2026-10-07': day({ date: '2026-10-07', remote: true, remoteShare: 0.5 }),
      '2026-10-08': day({ date: '2026-10-08', remote: true, remoteShare: 0.5, status: 'ABSENT', workdayUnits: 0 }),
    });
    expect(row.slice(2, 6).map((c) => c.v)).toEqual([1, 'ON', 'ON/2', 'ON/2']);
    expect(at('Ngày công làm việc').v).toBe(2);
    expect(at('Ngày tính cơm ca').v).toBe(2);
    expect(at('Văn phòng').v).toBe(2);
    expect(at('Làm Online').v).toBe(2);
    // Công thức Excel khớp giá trị: ON/2 đếm bằng COUNTIF riêng.
    expect(at('Ngày công làm việc').f).toContain('COUNTIF(C8:F8,"ON/2")*0.5');
    expect(at('Ngày tính cơm ca').f).toMatch(/^[A-Z]+\d+$/);
    expect(at('Văn phòng').f).toContain('COUNTIF(C8:F8,"ON/2")');
    expect(at('Làm Online').f).toBe('COUNTIF(C8:F8,"ON")+COUNTIF(C8:F8,"ON/2")*0.5');
  });

  it('ON/2 thứ Bảy (ca 4 giờ) trừ 0,25 khỏi ngày công trong công thức', () => {
    const { at } = build(['name', 'days', 'workdays'], {
      '2026-10-03': day({ date: '2026-10-03', remote: true, remoteShare: 0.5, scheduledMinutes: 240 }),
      '2026-10-05': day({ date: '2026-10-05' }),
    });
    expect(at('Ngày công làm việc').v).toBe(1.25);
    expect(at('Ngày công làm việc').f).toMatch(/-0\.25$/);
  });

  it('chú giải có ON/2', () => {
    const cal = [{ date: '2026-10-05' }] as never;
    const wb = buildPayrollWorkbook({
      board: { calendar: cal },
      employees: [{ ...employee(), days: { '2026-10-05': day() } }],
      month: '2026-10',
      overtime: null,
      trips: [],
      overtimeRequests: [],
    });
    const main = wb.sheets[0] as PayrollMainSheet;
    const texts = main.rows.flatMap((r) => r.map((c) => c.v));
    expect(texts).toContain('ON/2');
    expect(texts).toContain('Nửa ngày làm việc từ xa');
  });
});
