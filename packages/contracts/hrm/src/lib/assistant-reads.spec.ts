import { assistantReadProblems } from '@enterprise-platform/contracts-assistant';
import { HRM_ASSISTANT_READS } from './assistant-reads.js';
import type { HrmBoardDay, HrmBoardDayStatus, HrmEmployeeOption, HrmMonitorRow, HrmMonitorStatus } from './contracts-hrm.js';

const { myTimesheet, employees, attendance } = HRM_ASSISTANT_READS;

describe('HRM_ASSISTANT_READS', () => {
  it('khai báo hợp lệ theo chuẩn của Trợ lý', () => {
    expect(assistantReadProblems(HRM_ASSISTANT_READS)).toEqual([]);
  });

  it('cột là trường có thật của phản hồi; cột của báo cáo làm thêm giờ kiểm ở module-hrm', () => {
    const day: readonly (keyof HrmBoardDay)[] = [
      'date', 'status', 'checkIn', 'checkOut', 'workdayUnits', 'lateMinutes', 'earlyLeaveMinutes', 'otMinutes',
    ];
    const employee: readonly (keyof HrmEmployeeOption)[] = ['employeeCode', 'fullName', 'department', 'position'];
    const monitor: readonly (keyof HrmMonitorRow)[] = [
      'employeeName', 'departmentName', 'status', 'checkIn', 'checkOut', 'lateMinutes',
    ];
    expect(Object.keys(myTimesheet.columns)).toEqual(day);
    expect(Object.keys(employees.columns)).toEqual(employee);
    expect(Object.keys(attendance.columns)).toEqual(monitor);
  });

  it('mọi tình trạng đều có chữ, và không lộ loại nghỉ', () => {
    const day: Record<HrmBoardDayStatus, string> = myTimesheet.columns.status.values;
    const monitor: Record<HrmMonitorStatus, string> = attendance.columns.status.values;
    expect([day.ANNUAL_LEAVE, day.PAID_LEAVE, day.UNPAID_LEAVE]).toEqual(Array(3).fill('Nghỉ có đơn'));
    expect(monitor.ON_LEAVE).toBe('Đang nghỉ phép');
  });
});
