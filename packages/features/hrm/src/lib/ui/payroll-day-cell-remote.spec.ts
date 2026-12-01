import type { HrmBoardDay, HrmBoardEmployee } from '@enterprise-platform/contracts-hrm';
import { payrollDayCell, payrollEmployeeFigures, payrollRowTotals } from './payroll-timesheet-sheet';

const day = (over: Partial<HrmBoardDay> = {}): HrmBoardDay => ({
  date: '2026-09-09',
  kind: 'WORK',
  status: 'ABSENT',
  shiftCode: 'HC',
  shiftName: 'Hành chính',
  shiftStart: '08:00',
  shiftEnd: '17:00',
  checkIn: null,
  checkOut: null,
  scheduledMinutes: 480,
  workedMinutes: 0,
  paidMinutes: 0,
  workdayUnits: 0,
  lateMinutes: 0,
  earlyLeaveMinutes: 0,
  otMinutes: 0,
  anomalies: [],
  leave: null,
  tripId: null,
  holidayName: null,
  adjusted: false,
  remote: true,
  ...over,
});
const leave = (paid: boolean, days: number, compOffDays?: number) => ({
  requestId: 'l1',
  reasonName: 'Nghỉ',
  paid,
  annual: false,
  days,
  ...(compOffDays === undefined ? {} : { compOffDays }),
});
const trip = (minutes: number | null) => ({ kind: 'TRIP' as const, id: 't1', minutes, label: null });

describe('payrollDayCell: làm việc từ xa (ON)', () => {
  it('ngày làm việc có đơn remote đã duyệt ra ON (không chấm công, thiếu công vào/ra, ngày chưa tới)', () => {
    expect(payrollDayCell(day({ status: 'ABSENT' }))).toBe('ON');
    expect(payrollDayCell(day({ status: 'ABNORMAL', checkIn: '08:05', anomalies: ['Thiếu giờ ra'] }))).toBe('ON');
    expect(payrollDayCell(day({ status: 'FUTURE' }))).toBe('ON');
  });

  it('không có cờ remote thì giữ nguyên ký hiệu cũ', () => {
    expect(payrollDayCell(day({ remote: undefined, status: 'ABSENT' }))).toBe('x');
    expect(payrollDayCell(day({ remote: false, status: 'ABNORMAL' }))).toBe(0);
    expect(payrollDayCell(day({ remote: undefined, status: 'FUTURE' }))).toBe('');
  });

  it('ngày có đơn remote đã duyệt luôn là ON kể cả khi có chấm công; ngày không có đơn remote giữ số công', () => {
    expect(payrollDayCell(day({ status: 'PRESENT', workdayUnits: 1, checkIn: '08:00', checkOut: '17:00' }))).toBe('ON');
    expect(payrollDayCell(day({ status: 'LATE', workdayUnits: 0.75 }))).toBe('ON');
    expect(payrollDayCell(day({ remote: undefined, status: 'PRESENT', workdayUnits: 1 }))).toBe(1);
    expect(payrollDayCell(day({ remote: undefined, status: 'EARLY_LEAVE', workdayUnits: 0.5 }))).toBe(0.5);
  });

  it('công tác, nghỉ bù, nghỉ phép, nghỉ không lương cùng ngày thắng ON (kể cả nửa ngày)', () => {
    expect(payrollDayCell(day({ tripId: 't1', status: 'TRIP', sources: [trip(480)] }))).toBe('CT');
    expect(payrollDayCell(day({ tripId: 't1', status: 'TRIP', sources: [trip(240)] }))).toBe('CT/2');
    expect(payrollDayCell(day({ status: 'LEAVE' as never, leave: leave(true, 1, 1) }))).toBe('P');
    expect(payrollDayCell(day({ leave: leave(true, 1) }))).toBe('P');
    expect(payrollDayCell(day({ leave: leave(true, 0.5) }))).toBe('P/2');
    expect(payrollDayCell(day({ leave: leave(false, 1) }))).toBe('KL');
    expect(payrollDayCell(day({ leave: leave(false, 0.5) }))).toBe('KL/2');
  });

  it('ngày nghỉ tuần, ngày lễ, chưa có lịch không ra ON dù có cờ', () => {
    expect(payrollDayCell(day({ kind: 'OFF', status: 'OFF', scheduledMinutes: 0 }))).toBe('N');
    expect(payrollDayCell(day({ kind: 'HOLIDAY', status: 'HOLIDAY', scheduledMinutes: 0 }))).toBe('N');
    expect(payrollDayCell(day({ kind: 'NO_SCHEDULE', status: 'NO_SCHEDULE', scheduledMinutes: 0 }))).toBe('');
    // Cờ remote lạc sang ngày không phải ngày làm việc: bỏ qua.
    expect(payrollDayCell(day({ kind: 'OFF', status: 'ABSENT' }))).toBe('x');
  });
});

describe('ON không tính vào ngày công', () => {
  it('payrollRowTotals: ON chỉ vào cột Làm Online, không cộng ngày công / công văn phòng', () => {
    const totals = payrollRowTotals([1, 1, 'ON', 'ON', 'P']);
    expect(totals).toMatchObject({ workdays: 3, office: 2, paidLeave: 1, online: 2 });
  });

  it('một dòng nhân viên: ô ON, cột Làm Online đếm, Ngày công làm việc không có ON', () => {
    const days: Record<string, HrmBoardDay> = {
      '2026-09-07': day({ date: '2026-09-07', remote: undefined, status: 'PRESENT', workdayUnits: 1, workedMinutes: 480, paidMinutes: 480 }),
      '2026-09-08': day({ date: '2026-09-08' }),
      '2026-09-09': day({ date: '2026-09-09' }),
      '2026-09-10': day({ date: '2026-09-10', leave: leave(true, 1) }),
    };
    const emp = {
      employeeId: 'e1',
      employeeCode: 'NV1',
      employeeName: 'NV Thử',
      departmentName: null,
      positionName: null,
      days,
      totals: { otMinutes: 0 },
      standard: { mode: 'DYNAMIC', workdays: 22 },
    } as unknown as HrmBoardEmployee;
    const figures = payrollEmployeeFigures(emp, Object.keys(days).map((date) => ({ date })), null);
    expect(figures.cells).toEqual([1, 'ON', 'ON', 'P']);
    expect(figures.summary).toMatchObject({ online: 2, workdays: 2, office: 1, paidLeave: 1 });
  });
});
