import type { HrmBoardDayStatus } from '@enterprise-platform/contracts-hrm';
import {
  leavePayrollCategory,
  otDayKind,
  PAYROLL_TIMESHEET_INPUT_NAMES,
  payrollTimesheetInputs,
  summarizePayrollTimesheet,
  type PayrollLeaveFact,
  type PayrollTimesheetDay,
} from './payroll-timesheet-facts';
import { PAY_POLICY_RESERVED_NAMES } from './pay-policy';
import { payrollSystemInputs } from '../infrastructure/hrm-payroll-calculation';

const day = (date: string, status: HrmBoardDayStatus, over: Partial<PayrollTimesheetDay> = {}): PayrollTimesheetDay => ({
  date,
  status,
  scheduledMinutes: 480,
  workedMinutes: 480,
  paidMinutes: 480,
  workdayUnits: 1,
  lateMinutes: 0,
  earlyLeaveMinutes: 0,
  otMinutes: 0,
  weightedOtMinutes: 0,
  leaves: [],
  ...over,
});
const leave = (category: PayrollLeaveFact['category'], days = 1, paidMinutes = 0): PayrollLeaveFact => ({
  requestId: `r-${category}-${days}`,
  category,
  days,
  paidMinutes,
});

describe('leavePayrollCategory: nhóm tính lương của loại nghỉ', () => {
  it('để trống thì suy từ cờ cũ: phép năm > nghỉ bù > có lương > không lương', () => {
    expect(leavePayrollCategory({ isAnnual: true, paid: true })).toBe('ANNUAL');
    expect(leavePayrollCategory({ compOff: true, paid: true })).toBe('COMP_OFF');
    expect(leavePayrollCategory({ paid: true })).toBe('PAID_PERSONAL');
    expect(leavePayrollCategory({ paid: false })).toBe('UNPAID');
    expect(leavePayrollCategory({ payrollCategory: null, paid: false })).toBe('UNPAID');
  });

  it('đã chọn thì dùng giá trị chọn (vd nghỉ chế độ BHXH, cờ cũ chỉ là không lương)', () => {
    expect(leavePayrollCategory({ payrollCategory: 'SOCIAL_INSURANCE', paid: false })).toBe('SOCIAL_INSURANCE');
    expect(leavePayrollCategory({ payrollCategory: 'UNPAID', paid: true })).toBe('UNPAID');
  });

  it('giá trị lạ thì bỏ qua, suy từ cờ', () => {
    expect(leavePayrollCategory({ payrollCategory: 'XYZ', isAnnual: true })).toBe('ANNUAL');
  });
});

describe('summarizePayrollTimesheet: biến GĐ4 từ bảng công đã khoá', () => {
  it('ngày nghỉ tách theo nhóm tính lương; ngày nửa phép năm nửa không lương tách đúng hai nhóm', () => {
    const totals = summarizePayrollTimesheet([
      day('2026-12-01', 'ANNUAL_LEAVE', { workedMinutes: 0, leaves: [leave('ANNUAL', 1, 480)] }),
      day('2026-12-02', 'PAID_LEAVE', { workedMinutes: 0, leaves: [leave('PAID_PERSONAL', 1, 480)] }),
      day('2026-12-03', 'UNPAID_LEAVE', { workedMinutes: 0, paidMinutes: 0, workdayUnits: 0, leaves: [leave('UNPAID')] }),
      day('2026-12-04', 'UNPAID_LEAVE', { workedMinutes: 0, paidMinutes: 0, workdayUnits: 0, leaves: [leave('SOCIAL_INSURANCE')] }),
      day('2026-12-07', 'ANNUAL_LEAVE', {
        workedMinutes: 0,
        paidMinutes: 240,
        workdayUnits: 0.5,
        leaves: [leave('ANNUAL', 0.5, 240), leave('UNPAID', 0.5, 0)],
      }),
      day('2026-12-08', 'PAID_LEAVE', { workedMinutes: 0, leaves: [leave('COMP_OFF', 1, 480)] }),
    ]);
    expect(totals.ANNUAL_LEAVE_DAYS).toBe(1.5);
    expect(totals.PAID_PERSONAL_LEAVE_DAYS).toBe(1);
    expect(totals.UNPAID_LEAVE_DAYS).toBe(1.5);
    expect(totals.SOCIAL_INSURANCE_LEAVE_DAYS).toBe(1);
    expect(totals.compOffLeaveDays).toBe(1);
    expect(totals.PAID_LEAVE_MINUTES).toBe(480 + 480 + 240 + 480);
  });

  it('chỉ đếm ngày nghỉ ở ngày Bảng công xếp là ngày nghỉ (đơn rơi vào ngày lễ/bất thường/công tác không đếm)', () => {
    const totals = summarizePayrollTimesheet([
      day('2026-12-01', 'HOLIDAY', { leaves: [leave('ANNUAL')] }),
      day('2026-12-02', 'ABNORMAL', { paidMinutes: 0, workdayUnits: 0, leaves: [leave('ANNUAL')] }),
      day('2026-12-03', 'TRIP', { leaves: [leave('UNPAID')] }),
    ]);
    expect(totals.ANNUAL_LEAVE_DAYS).toBe(0);
    expect(totals.UNPAID_LEAVE_DAYS).toBe(0);
    expect(totals.TRIP_DAYS).toBe(1);
    expect(totals.ABNORMAL_DAYS).toBe(1);
    expect(totals.abnormalZeroDays).toBe(1);
  });

  it('dòng nghỉ đã khoá nhưng đơn không còn duyệt: giữ phân loại của Bảng công (1 ngày)', () => {
    expect(summarizePayrollTimesheet([day('2026-12-01', 'PAID_LEAVE')]).PAID_PERSONAL_LEAVE_DAYS).toBe(1);
  });

  it('không tính trùng: phút nghỉ có lương nằm TRONG phút hưởng lương, không vượt phút hưởng lương của ngày', () => {
    const days = [
      ...Array.from({ length: 20 }, (_, i) => day(`2026-12-${String(i + 1).padStart(2, '0')}`, 'PRESENT')),
      day('2026-12-21', 'PAID_LEAVE', { workedMinutes: 0, paidMinutes: 480, leaves: [leave('PAID_PERSONAL', 1, 480)] }),
      // Dữ liệu lệch: đơn ghi 600 phút có lương nhưng bảng công chỉ trả 480 (tối đa bằng ca).
      day('2026-12-22', 'ANNUAL_LEAVE', { workedMinutes: 0, paidMinutes: 480, leaves: [leave('ANNUAL', 1, 600)] }),
    ];
    const totals = summarizePayrollTimesheet(days);
    const paidMinutes = days.reduce((n, d) => n + d.paidMinutes, 0);
    expect(paidMinutes).toBe(22 * 480);
    expect(totals.PAID_LEAVE_MINUTES).toBe(960);
    expect(totals.PAID_LEAVE_MINUTES).toBeLessThanOrEqual(paidMinutes);
    expect(totals.ACTUAL_WORK_MINUTES).toBe(20 * 480);
    // Công hưởng lương (22) = 20 ngày làm + 2 ngày nghỉ có lương, KHÔNG phải 22 + 2.
    expect(days.reduce((n, d) => n + d.workdayUnits, 0)).toBe(22);
  });

  it('lần đi muộn / về sớm = số ngày có phút đi muộn / về sớm; phút lễ có lương', () => {
    const totals = summarizePayrollTimesheet([
      day('2026-12-01', 'LATE', { lateMinutes: 10 }),
      day('2026-12-02', 'LATE_EARLY', { lateMinutes: 5, earlyLeaveMinutes: 20 }),
      day('2026-12-03', 'EARLY_LEAVE', { earlyLeaveMinutes: 15 }),
      day('2026-12-04', 'HOLIDAY', { workedMinutes: 0, paidMinutes: 480 }),
      day('2026-12-05', 'OFF', { scheduledMinutes: 0, workedMinutes: 0, paidMinutes: 0, workdayUnits: 0 }),
    ]);
    expect(totals.LATE_TIMES).toBe(2);
    expect(totals.EARLY_TIMES).toBe(2);
    expect(totals.HOLIDAY_PAID_MINUTES).toBe(480);
  });

  it('biến mới có trong biến hệ thống của bảng lương và đã được chặn làm mã khoản lương', () => {
    const inputs = payrollTimesheetInputs(summarizePayrollTimesheet([]));
    expect(Object.keys(inputs).sort()).toEqual([...PAYROLL_TIMESHEET_INPUT_NAMES].sort());
    for (const name of PAYROLL_TIMESHEET_INPUT_NAMES) {
      expect(payrollSystemInputs).toContain(name);
      expect(PAY_POLICY_RESERVED_NAMES).toContain(name);
    }
  });
});

describe('summarizePayrollTimesheet: đơn vắng mặt và hạn mức đi muộn / về sớm', () => {
  const days = [
    // Có đơn vắng 07:30-08:30 (không lương), vào 08:31: trễ 1 phút sau khi trừ phần đơn phủ.
    day('2026-12-01', 'LATE', { workedMinutes: 179, paidMinutes: 179, lateMinutes: 1, absence: { paidMinutes: 0, unpaidMinutes: 60 } }),
    // Đi việc công ty giữa ca (tính công) và khám bệnh (có lương, không tính công) cùng ngày.
    day('2026-12-02', 'PRESENT', { absence: { paidMinutes: 90, unpaidMinutes: 0 } }),
    // Không có đơn: vắng không phép = trễ + sớm.
    day('2026-12-03', 'LATE_EARLY', { lateMinutes: 60, earlyLeaveMinutes: 15 }),
    day('2026-12-04', 'EARLY_LEAVE', { earlyLeaveMinutes: 5 }),
    day('2026-12-05', 'PRESENT'),
  ];

  it('cộng phút vắng có phép có lương / không lương, tổng có phép, và vắng không phép = trễ + sớm còn lại', () => {
    const totals = summarizePayrollTimesheet(days);
    expect(totals.ABSENCE_PAID_MINUTES).toBe(90);
    expect(totals.ABSENCE_UNPAID_MINUTES).toBe(60);
    expect(totals.ABSENCE_AUTHORIZED_MINUTES).toBe(150);
    expect(totals).not.toHaveProperty('ABSENCE_WORK_MINUTES');
    expect(totals.ABSENCE_UNAUTHORIZED_MINUTES).toBe(1 + 60 + 15 + 5);
  });

  it('LATE_EARLY_TIMES cộng lần trễ và lần sớm; vượt hạn mức chỉ khi có hạn mức', () => {
    const none = summarizePayrollTimesheet(days);
    expect(none.LATE_TIMES).toBe(2);
    expect(none.EARLY_TIMES).toBe(2);
    expect(none.LATE_EARLY_TIMES).toBe(4);
    expect(none.LATE_EARLY_EXCESS_TIMES).toBe(0);
    expect(summarizePayrollTimesheet(days, { lateEarlyAllowedPerPeriod: null }).LATE_EARLY_EXCESS_TIMES).toBe(0);
    expect(summarizePayrollTimesheet(days, { lateEarlyAllowedPerPeriod: 3 }).LATE_EARLY_EXCESS_TIMES).toBe(1);
    expect(summarizePayrollTimesheet(days, { lateEarlyAllowedPerPeriod: 4 }).LATE_EARLY_EXCESS_TIMES).toBe(0);
    expect(summarizePayrollTimesheet(days, { lateEarlyAllowedPerPeriod: 0 }).LATE_EARLY_EXCESS_TIMES).toBe(4);
  });

  it('hồi quy: kỳ không có đơn vắng mặt giữ nguyên các biến cũ, biến vắng mặt có phép bằng 0', () => {
    const plain = [day('2026-12-01', 'LATE', { lateMinutes: 10 }), day('2026-12-02', 'PRESENT')];
    const totals = summarizePayrollTimesheet(plain);
    expect(totals).toMatchObject({
      LATE_TIMES: 1,
      EARLY_TIMES: 0,
      ACTUAL_WORK_MINUTES: 960,
      ABSENCE_PAID_MINUTES: 0,
      ABSENCE_UNPAID_MINUTES: 0,
      ABSENCE_AUTHORIZED_MINUTES: 0,
      ABSENCE_UNAUTHORIZED_MINUTES: 10,
      LATE_EARLY_TIMES: 1,
      LATE_EARLY_EXCESS_TIMES: 0,
    });
  });
  it('UNPAID_DAYS_TOTAL = nghỉ không lương + ngày vắng không phép cả ca; HALF_DAY_ABSENT_TIMES đếm nửa ca vắng', () => {
    const days = [
      day('2026-12-01', 'UNPAID_LEAVE', { paidMinutes: 0, workdayUnits: 0, leaves: [leave('UNPAID', 1)] }),
      day('2026-12-02', 'ABSENT', { workedMinutes: 0, paidMinutes: 0, workdayUnits: 0, absentMinutes: 240, absentDays: 1 }),
      day('2026-12-03', 'LATE_EARLY', { lateMinutes: 40, earlyLeaveMinutes: 35, halfDay: { late: true, early: true, extraMinutes: 100 } }),
      day('2026-12-04', 'LATE', { lateMinutes: 50, halfDay: { late: true, early: false, extraMinutes: 30 } }),
    ];
    const totals = summarizePayrollTimesheet(days);
    expect(totals.UNPAID_LEAVE_DAYS).toBe(1);
    expect(totals.ABSENT_UNAUTHORIZED_DAYS).toBe(1);
    expect(totals.UNPAID_DAYS_TOTAL).toBe(2);
    expect(totals.HALF_DAY_ABSENT_TIMES).toBe(3);
    expect(totals.ABSENCE_UNAUTHORIZED_MINUTES).toBe(240 + 40 + 35 + 100 + 50 + 30);
  });

  it('hồi quy: không có vắng nửa ca thì HALF_DAY_ABSENT_TIMES = 0', () => {
    expect(summarizePayrollTimesheet([day('2026-12-01', 'LATE', { lateMinutes: 10 })]).HALF_DAY_ABSENT_TIMES).toBe(0);
  });
});

describe('summarizePayrollTimesheet: công tác vào ngày nghỉ / lễ (trạng thái TRIP, loại ngày OFF / HOLIDAY)', () => {
  const restTrip = day('2026-10-04', 'TRIP', { kind: 'OFF', scheduledMinutes: 0, workedMinutes: 0, paidMinutes: 0, workdayUnits: 0, otMinutes: 120 });
  const holidayTrip = day('2026-09-02', 'TRIP', { kind: 'HOLIDAY', workedMinutes: 0, otMinutes: 60 });

  it('đếm vào TRIP_DAYS; tăng ca giữ hệ số ngày nghỉ / lễ; phút lễ có lương vẫn là phút lễ; không tính cơm ca', () => {
    const totals = summarizePayrollTimesheet([day('2026-10-05', 'TRIP', { kind: 'WORK' }), restTrip, holidayTrip]);
    expect(totals).toMatchObject({
      TRIP_DAYS: 3,
      OT_RESTDAY_MINUTES: 120,
      OT_HOLIDAY_MINUTES: 60,
      OT_WEEKDAY_MINUTES: 0,
      HOLIDAY_PAID_MINUTES: 480,
      MEAL_DAYS: 0,
    });
  });

  it('otDayKind: loại ngày thắng trạng thái; thiếu loại ngày thì như cũ', () => {
    expect(otDayKind('TRIP', 'OFF')).toBe('REST');
    expect(otDayKind('TRIP', 'HOLIDAY')).toBe('HOLIDAY');
    expect(otDayKind('TRIP', 'WORK')).toBe('WEEKDAY');
    expect(otDayKind('TRIP')).toBe('WEEKDAY');
    expect(otDayKind('OFF')).toBe('REST');
    expect(otDayKind('HOLIDAY')).toBe('HOLIDAY');
  });
});
