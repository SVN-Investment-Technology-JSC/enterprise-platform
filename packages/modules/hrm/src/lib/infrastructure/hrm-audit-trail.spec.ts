import { auditActionLabel, auditFallback } from './hrm-audit-trail';

describe('audit trail labels', () => {
  it('uses Vietnamese labels and readable fallbacks for unknown actions', () => {
    expect(auditActionLabel('LEAVE_SUBMITTED')).toBe('Gửi đơn nghỉ');
    expect(auditActionLabel('BENEFIT_PLAN_CREATED')).toBe('Tạo benefit plan');
    expect(auditActionLabel('SOMETHING_ODD')).toBe('something odd');
  });

  it('xoá mềm: có nhãn tiếng Việt cho loại nghỉ, ca làm và loại đơn', () => {
    expect(auditActionLabel('LEAVE_TYPE_CREATED')).toBe('Tạo loại nghỉ');
    expect(auditActionLabel('LEAVE_TYPE_DEACTIVATED')).toBe('Ngừng sử dụng loại nghỉ');
    expect(auditActionLabel('LEAVE_TYPE_DELETED')).toBe('Xóa loại nghỉ');
    expect(auditActionLabel('SHIFT_DELETED')).toBe('Xóa ca làm việc');
    expect(auditActionLabel('REQUEST_TYPE_DELETED')).toBe('Xóa loại đơn');
  });

  it('describes a deleted record from its before snapshot', () => {
    expect(
      auditFallback('CALENDAR_DELETED', {
        before: { name: 'Tết Dương lịch', work_date: '2029-12-31T17:00:00.000Z' },
      }),
    ).toEqual({
      kind: 'Lịch làm việc',
      label: 'Tết Dương lịch · 01/01/2030 (đã xóa/không còn)',
    });
    expect(
      auditFallback('TIMESHEET_PERIOD_DELETED', {
        before: {
          period_code: 'KC-05',
          from_date: '2029-04-30T17:00:00.000Z',
          to_date: '2029-05-30T17:00:00.000Z',
        },
      }).label,
    ).toBe('KC-05 · 01/05/2029 - 31/05/2029 (đã xóa/không còn)');
    expect(auditFallback('LEAVE_SCHEDULE_EDIT', {}).kind).toBe('Lịch cộng phép');
    expect(auditFallback('UNKNOWN', null)).toEqual({ kind: null, label: null });
  });

  it('chính sách lương: nhãn tiếng Việt và loại đối tượng khi bản ghi không còn', () => {
    expect(auditActionLabel('PAY_POLICY_ASSIGNED')).toBe('Áp dụng chính sách lương');
    expect(auditActionLabel('PAYROLL_GROUP_MEMBER_ADDED')).toBe('Thêm thành viên nhóm nhân viên tính lương');
    expect(auditFallback('PAY_ITEM_CREATED', { after: { name: 'Phụ cấp ăn trưa' } }).kind).toBe('Khoản lương');
    expect(auditFallback('PAY_POLICY_VERSION_CREATED', {}).kind).toBe('Chính sách lương');
    expect(auditFallback('PAYROLL_GROUP_UPDATED', {}).kind).toBe('Nhóm nhân viên tính lương');
  });
});
