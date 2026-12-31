import type { HrmBoardDay, HrmBoardEmployee } from '@enterprise-platform/contracts-hrm';
import {
  anomalyLabel,
  BOARD_LEGEND_ORDER,
  BOARD_STATUS_META,
  boardCellMarkers,
  boardCellText,
  boardDayTooltip,
  boardStatusLabel,
  buildBoardCsv,
  buildBoardRows,
  absenceDayLabel,
  buildBoardSheet,
  formatDateTimeVn,
  formatUnits,
  isRemoteOnDay,
  isRestDayTrip,
  remoteOnSymbol,
  restDayTripNote,
  leaveDescription,
  monthStateLabel,
  monthStateTimestamp,
} from './timesheet-board-format';

const day = (over: Partial<HrmBoardDay> = {}): HrmBoardDay => ({
  date: '2026-09-02',
  kind: 'WORK',
  status: 'PRESENT',
  shiftCode: 'HC',
  shiftName: 'Hành chính',
  shiftStart: '08:00',
  shiftEnd: '17:00',
  checkIn: '08:00',
  checkOut: '17:05',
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

describe('timesheet-board-format', () => {
  it('có chú thích đủ mọi trạng thái', () => {
    expect(BOARD_LEGEND_ORDER).toHaveLength(14);
    expect(new Set(BOARD_LEGEND_ORDER).size).toBe(14);
    expect(Object.keys(BOARD_STATUS_META).sort()).toEqual([...BOARD_LEGEND_ORDER].sort());
  });

  it('ký hiệu và nhãn từng trạng thái', () => {
    const cases: [HrmBoardDay['status'], string, string][] = [
      ['PRESENT', '1', 'Đi làm'],
      ['LATE', '1', 'Đi trễ'],
      ['EARLY_LEAVE', '1', 'Về sớm'],
      ['LATE_EARLY', '1', 'Trễ và sớm'],
      ['ABNORMAL', '!', 'Bất thường (quên chấm công)'],
      ['ABSENT', 'KP', 'Nghỉ không phép'],
      ['ANNUAL_LEAVE', 'PN', 'Phép năm'],
      ['PAID_LEAVE', 'CP', 'Nghỉ có phép'],
      ['UNPAID_LEAVE', 'KL', 'Nghỉ không lương'],
      ['TRIP', 'CT', 'Công tác'],
      ['OFF', 'OFF', 'Ngày nghỉ'],
      ['HOLIDAY', 'L', 'Lễ'],
      ['NO_SCHEDULE', '-', 'Chưa có lịch'],
      ['FUTURE', '', 'Chưa tới ngày'],
    ];
    for (const [status, text, label] of cases) {
      expect(boardCellText(day({ status }))).toBe(text);
      expect(boardStatusLabel(status)).toBe(label);
    }
    expect(boardStatusLabel('LA')).toBe('Chưa xác định');
  });

  it('số công và dấu nhỏ', () => {
    expect(boardCellText(day({ workdayUnits: 0.5 }))).toBe('0.5');
    expect(formatUnits(0.3333)).toBe('0.33');
    expect(boardCellMarkers(day())).toBe('');
    expect(boardCellMarkers(day({ lateMinutes: 5, earlyLeaveMinutes: 3 }))).toBe('TS');
    expect(boardCellMarkers(day({ anomalies: ['MISSING_CHECK_OUT'] }))).toBe('!');
  });

  it('dịch mã bất thường và trạng thái tháng', () => {
    expect(anomalyLabel('MISSING_CHECK_IN')).toBe('Thiếu chấm vào');
    expect(anomalyLabel('MISSING_CHECK_OUT')).toBe('Thiếu chấm ra');
    expect(anomalyLabel('NO_SHIFT')).toBe('Chưa có ca');
    expect(anomalyLabel('LEAVE_TRIP_OVERLAP')).toBe('Nghỉ phép trùng công tác');
    expect(anomalyLabel('LEGACY_LEAVE_REQUIRES_REVIEW')).toBe('Đơn nghỉ cũ cần rà soát');
    expect(anomalyLabel('LA_LA')).toContain('LA_LA');
    expect(monthStateLabel('OPEN')).toBe('Đang mở');
    expect(monthStateLabel('REQUESTS_CLOSED')).toBe('Đã chốt đơn từ');
    expect(monthStateLabel('LOCKED')).toBe('Đã chốt công');
  });

  it('thời điểm và tooltip', () => {
    expect(formatDateTimeVn('2026-10-01T03:30:00Z')).toBe('01/10/2026 10:30');
    expect(formatDateTimeVn(null)).toBe('');
    expect(
      monthStateTimestamp({ state: 'LOCKED', requestsClosedAt: null, lockedAt: '2026-10-01T03:30:00Z' }),
    ).toBe('01/10/2026 10:30');
    expect(monthStateTimestamp({ state: 'OPEN', requestsClosedAt: null, lockedAt: null })).toBe('');
    const tip = boardDayTooltip(day({ status: 'LATE', lateMinutes: 12, checkIn: '08:12' }));
    expect(tip).toContain('Ca: HC Hành chính (08:00-17:00)');
    expect(tip).toContain('Chấm: 08:12 - 17:05');
    expect(tip).toContain('Đi trễ: 12 phút');
    expect(leaveDescription(day({ leave: { requestId: 'r', reasonName: 'Phép năm', paid: true, annual: true, days: 1 } }))).toBe(
      'Phép năm (Có lương, trừ phép năm)',
    );
  });

  it('dựng CSV theo nhân viên và ngày', () => {
    const emp: HrmBoardEmployee = {
      employeeId: 'e1',
      employeeCode: 'NV001',
      employeeName: 'An',
      departmentName: 'Sản xuất',
      positionName: null,
      days: { '2026-09-01': day({ date: '2026-09-01', status: 'OFF' }), '2026-09-02': day() },
      totals: {
        workdayUnits: 1, workedMinutes: 480, paidMinutes: 480, lateMinutes: 0, earlyLeaveMinutes: 0, otMinutes: 90,
        lateDays: 0, earlyLeaveDays: 0, abnormalDays: 0, absentDays: 0, annualLeaveDays: 0, paidLeaveDays: 0,
        unpaidLeaveDays: 0, tripDays: 0, offDays: 1, holidayDays: 0,
      },
    };
    const csv = buildBoardCsv(
      {
        calendar: [
          { date: '2026-09-01', weekday: 2, kind: 'OFF', holidayName: null },
          { date: '2026-09-02', weekday: 3, kind: 'WORK', holidayName: null },
        ],
      },
      [emp],
    );
    const lines = csv.replace('﻿', '').split('\r\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('"01/09/2026","02/09/2026"');
    expect(lines[1].startsWith('"NV001","An","Sản xuất","OFF","1",')).toBe(true);
    // OT 90 phút hiện 1.5 giờ thập phân thay vì giờ:phút.
    expect(lines[1]).toContain('"1.5"');
  });

  it('buildBoardSheet: tiêu đề tháng, tiêu đề hai tầng (thứ trên, ngày dưới), nhóm cột tổng gộp ô, giá trị số để dạng số', () => {
    const day = (date: string, status: HrmBoardDay['status'], units: number, lateMinutes = 0) =>
      ({ date, status, workdayUnits: units, lateMinutes, earlyLeaveMinutes: 0, otMinutes: 0, anomalies: [] }) as unknown as HrmBoardDay;
    const emp = {
      employeeId: 'e1', employeeCode: 'NV001', employeeName: 'An', departmentName: 'Sản xuất', positionName: 'Kỹ sư',
      days: { '2026-09-02': day('2026-09-02', 'LATE', 0.9, 12) },
      totals: {
        workdayUnits: 1, workedMinutes: 480, paidMinutes: 480, lateMinutes: 12, earlyLeaveMinutes: 0, otMinutes: 90,
        lateDays: 1, earlyLeaveDays: 0, abnormalDays: 0, absentDays: 0, annualLeaveDays: 0, paidLeaveDays: 0,
        unpaidLeaveDays: 0, tripDays: 0, offDays: 1, holidayDays: 0,
      },
    } as unknown as HrmBoardEmployee;
    const sheet = buildBoardSheet(
      {
        calendar: [
          { date: '2026-09-01', weekday: 1, kind: 'OFF', holidayName: null },
          { date: '2026-09-02', weekday: 2, kind: 'WORK', holidayName: null },
        ],
      },
      [emp],
      '2026-09',
    );
    expect(sheet.rows[0][0]).toBe('BẢNG CHẤM CÔNG THÁNG 09-2026');
    expect(sheet.rows[1].slice(0, 6)).toEqual(['Mã NV', 'Họ và tên', 'Phòng ban', 'Chức danh', 'T2', 'T3']);
    expect(sheet.rows[2].slice(4, 6)).toEqual(['01/09', '02/09']);
    expect(sheet.rows[3].slice(0, 5)).toEqual(['NV001', 'An', 'Sản xuất', 'Kỹ sư', expect.anything()]);
    expect(sheet.rows[3][5]).toBe(0.9);
    expect(sheet.offColumns).toEqual([4]);
    // Đi trễ, về sớm gom thành một cột "Công thiếu": ngày trễ 0.9 công trên ca 1 công thiếu 0.1.
    const shortCol = sheet.rows[1].indexOf('Công thiếu (đi trễ, về sớm)');
    expect(sheet.merges).toContainEqual({ s: { r: 1, c: shortCol }, e: { r: 2, c: shortCol } });
    expect(sheet.rows[3][shortCol]).toBe(0.1);
    // Tăng ca là giờ thập phân: 90 phút = 1.5.
    const otCol = sheet.rows[1].indexOf('Tăng ca');
    expect(sheet.rows[2][otCol]).toBe('');
    expect(sheet.rows[3][otCol]).toBe(1.5);
    expect(sheet.rows.every((row) => row.length === sheet.rows[0].length)).toBe(true);
  });
});

describe('làm việc từ xa (ON) ở bảng công', () => {
  const remoteDay = (over: Partial<HrmBoardDay> = {}) =>
    day({ status: 'ABSENT', checkIn: null, checkOut: null, workedMinutes: 0, paidMinutes: 0, workdayUnits: 0, remote: true, ...over });

  it('ngày làm việc có đơn từ xa đã duyệt ghi ON, cùng quy tắc với báo cáo bảng chấm công', () => {
    expect(isRemoteOnDay(remoteDay())).toBe(true);
    expect(boardCellText(remoteDay())).toBe('ON');
    expect(boardCellText(remoteDay({ status: 'ABNORMAL', checkIn: '08:05', anomalies: ['MISSING_CHECK_OUT'] }))).toBe('ON');
    expect(boardCellText(remoteDay({ status: 'FUTURE' }))).toBe('ON');
    // Không có cờ thì giữ ký hiệu cũ.
    expect(boardCellText(remoteDay({ remote: undefined }))).toBe('KP');
  });

  it('nghỉ phép, công tác, ngày nghỉ thì không ghi ON; ngày đã có công mà có đơn từ xa vẫn ON', () => {
    expect(isRemoteOnDay(day({ remote: true }))).toBe(true);
    expect(boardCellText(day({ remote: true }))).toBe('ON');
    expect(isRemoteOnDay(day({ remote: undefined }))).toBe(false);
    expect(isRemoteOnDay(remoteDay({ status: 'ANNUAL_LEAVE', leave: { requestId: 'l1', reasonName: null, paid: true, annual: true, days: 1 } }))).toBe(false);
    expect(isRemoteOnDay(remoteDay({ status: 'TRIP', tripId: 't1', sources: [{ kind: 'TRIP', id: 't1', minutes: 480, label: null }] }))).toBe(false);
    expect(isRemoteOnDay(remoteDay({ kind: 'OFF', status: 'OFF' }))).toBe(false);
    expect(isRemoteOnDay(undefined)).toBe(false);
  });

  it('nửa ngày làm việc từ xa (remoteShare 0.5) ghi ON/2; thiếu remoteShare là ON; nghỉ phép nửa ngày cùng ngày giữ ký hiệu nghỉ', () => {
    expect(remoteOnSymbol(remoteDay({ remoteShare: 0.5 }))).toBe('ON/2');
    expect(boardCellText(remoteDay({ remoteShare: 0.5 }))).toBe('ON/2');
    expect(boardCellText(remoteDay({ remoteShare: 1 }))).toBe('ON');
    expect(remoteOnSymbol(remoteDay())).toBe('ON');
    expect(remoteOnSymbol(day({ remoteShare: 0.5 }))).toBeNull();
    expect(isRemoteOnDay(remoteDay({ remoteShare: 0.5 }))).toBe(true);
    const halfLeave = { requestId: 'l1', reasonName: null, paid: true, annual: true, days: 0.5 };
    expect(remoteOnSymbol(remoteDay({ remoteShare: 0.5, status: 'ANNUAL_LEAVE', leave: halfLeave }))).toBeNull();
    expect(boardCellText(remoteDay({ remoteShare: 0.5, status: 'ANNUAL_LEAVE', leave: halfLeave }))).not.toBe('ON/2');
  });

  it('tooltip và CSV của ngày nửa ngày làm việc từ xa ghi ON/2', () => {
    expect(boardDayTooltip(remoteDay({ remoteShare: 0.5 }))).toContain('ON/2: nửa ngày làm việc từ xa');
    const board = { calendar: [{ date: '2026-09-02', weekday: 3, kind: 'WORK' as const, holidayName: null }] };
    const emp = { employeeId: 'e1', employeeCode: 'NV1', employeeName: 'An', departmentName: null, positionName: null, days: { '2026-09-02': remoteDay({ remoteShare: 0.5 }) }, totals: {} as never };
    expect(buildBoardCsv(board, [emp])).toContain('ON/2');
  });

  it('tooltip ghi rõ ON hoặc ghi chú có đơn từ xa; xuất CSV bảng công ghi ON', () => {
    expect(boardDayTooltip(remoteDay())).toContain('ON: Làm việc từ xa');
    expect(boardDayTooltip(day({ remote: true }))).toContain('ON: Làm việc từ xa');
    expect(boardDayTooltip(day({ remote: true, status: 'ANNUAL_LEAVE', leave: { requestId: 'l1', reasonName: null, paid: true, annual: true, days: 1 } }))).toContain('Có đơn làm việc từ xa đã duyệt');
    expect(boardDayTooltip(day())).not.toContain('từ xa');
    const board = { calendar: [{ date: '2026-09-02', weekday: 3, kind: 'WORK' as const, holidayName: null }] };
    const emp = { employeeId: 'e1', employeeCode: 'NV1', employeeName: 'An', departmentName: null, positionName: null, days: { '2026-09-02': remoteDay() }, totals: {} as never };
    expect(buildBoardCsv(board, [emp])).toContain('ON');
  });
});

describe('xuất bảng công: cột vắng mặt, đi trễ, về sớm', () => {
  it('có cột vắng có lương / không lương, vắng không phép, trễ, sớm, số lần', () => {
    const totals = {
      workdayUnits: 1, workedMinutes: 480, paidMinutes: 480, lateMinutes: 15, earlyLeaveMinutes: 5, otMinutes: 0,
      lateDays: 2, earlyLeaveDays: 1, abnormalDays: 0, absentDays: 0, annualLeaveDays: 0, paidLeaveDays: 0,
      unpaidLeaveDays: 0, tripDays: 0, offDays: 0, holidayDays: 0,
      absencePaidMinutes: 30, absenceUnpaidMinutes: 90, absenceAuthorizedMinutes: 180, absenceUnauthorizedMinutes: 140,
    };
    const emp = { employeeId: 'e', employeeCode: 'NV1', employeeName: 'An', departmentName: null, positionName: null, days: {}, totals } as never;
    const rows = buildBoardRows({ calendar: [] }, [emp]);
    const header = rows[0] as string[];
    const body = rows[1] as string[];
    const at = (label: string) => body[header.indexOf(label)];
    expect(at('Vắng có phép - có lương (giờ)')).toBe('0.5');
    expect(at('Vắng có phép - không lương (giờ)')).toBe('1.5');
    expect(at('Vắng không phép (giờ)')).toBe('2.33');
    expect(at('Đi trễ (phút)')).toBe('15');
    expect(at('Về sớm (phút)')).toBe('5');
    expect(at('Số lần đi trễ + về sớm')).toBe('3');
    const sheet = buildBoardSheet({ calendar: [] }, [emp], '2026-11');
    expect(sheet.rows[1].join('|')).toContain('Vắng có phép (giờ)');
    expect(sheet.rows[3]).toContain(2.33);
  });
});

describe('nhãn ngày vắng cả ca và vắng nửa ca', () => {
  it('tooltip ghi Nghỉ không lương · không phép cho ngày vắng cả ca và nửa ca khi trễ/sớm quá ngưỡng', () => {
    const base = { date: '2026-11-17', status: 'ABSENT', workdayUnits: 0, lateMinutes: 0, earlyLeaveMinutes: 0, otMinutes: 0, anomalies: [] } as never;
    expect(boardDayTooltip({ ...(base as object), absentMinutes: 240, absentDays: 1 } as never)).toContain('Nghỉ không lương · không phép');
    const half = boardDayTooltip({ ...(base as object), status: 'LATE', lateMinutes: 50, halfDayAbsent: { late: true, early: false, extraMinutes: 90 } } as never);
    expect(half).toContain('Vắng nửa ca không phép: trễ quá ngưỡng');
    expect(half).toContain('Vắng không phép: 140 phút');
  });
});

describe('nhãn ngắn của đơn vắng mặt ở ngày công', () => {
  it('ghi giờ, lý do và cách tính', () => {
    const base = { fromAt: '2026-11-03T00:30:00.000Z', toAt: '2026-11-03T01:30:00.000Z', reasonName: 'Bận việc gia đình', label: null };
    expect(absenceDayLabel({ ...base, absenceTreatment: 'UNPAID' })).toBe('Vắng 07:30–08:30 · Bận việc gia đình · có phép, không lương');
    expect(absenceDayLabel({ ...base, absenceTreatment: 'PAID' })).toBe('Vắng 07:30–08:30 · Bận việc gia đình · có phép, có lương');
  });
});

describe('công tác vào ngày nghỉ / lễ', () => {
  const offTrip = day({ date: '2026-10-04', kind: 'OFF', status: 'TRIP', tripId: 't', scheduledMinutes: 0, paidMinutes: 0, workdayUnits: 0 });
  const holidayTrip = day({ kind: 'HOLIDAY', status: 'TRIP', tripId: 't', holidayName: 'Quốc khánh', workdayUnits: 1 });

  it('ô bảng công ghi CT, tooltip giữ thông tin lễ và ghi chú không tính công', () => {
    expect(boardCellText(offTrip)).toBe('CT');
    expect(boardCellText(holidayTrip)).toBe('CT');
    expect(isRestDayTrip(offTrip)).toBe(true);
    expect(isRestDayTrip(day({ status: 'TRIP', tripId: 't' }))).toBe(false);
    expect(restDayTripNote(day({ status: 'TRIP', tripId: 't' }))).toBeNull();
    expect(restDayTripNote(offTrip)).toContain('Công tác vào ngày nghỉ: không tính công');
    const tip = boardDayTooltip(holidayTrip);
    expect(tip).toContain('Công tác');
    expect(tip).toContain('Lễ: Quốc khánh');
    expect(tip).toContain('Công tác vào ngày lễ (Quốc khánh): giữ công lễ');
  });
});
