import {
  HRM_PERMISSION_ACTIONS,
  HRM_ROLE_TEMPLATES,
  TENANT_PERMISSION_ACTIONS,
  expandTenantActions,
} from '@enterprise-platform/contracts-identity';

/**
 * Đơn vắng mặt và các thao tác đi kèm (xác nhận ngày vắng cả ca, hạn mức trễ/sớm, lý do vắng mặt) KHÔNG có khoá quyền riêng:
 * dùng chung các khoá của mọi loại đơn và của bảng công (khoá `hrm.*` theo loại đơn chưa từng có cho nghỉ, tăng ca, công tác,
 * giải trình công). Test này giữ cho việc dùng chung đó đúng và ai được cấp mặc định không bị lệch.
 */
const granted = (key: string) => new Set(expandTenantActions([...HRM_ROLE_TEMPLATES.find((t) => t.key === key)!.actions]));
const label = (key: string) => TENANT_PERMISSION_ACTIONS.find((a) => a.key === key)?.label ?? '';

describe('quyền của đơn vắng mặt dùng chung khoá của các loại đơn khác', () => {
  it('không có khoá quyền riêng theo từng loại đơn', () => {
    const keys = HRM_PERMISSION_ACTIONS.map((a) => a.key as string);
    expect(keys.filter((k) => /absen|vang|\.(leave|ot|overtime|trip|correction)\.(request|approve)/.test(k))).toEqual([]);
  });

  it('nhãn các khoá đang dùng nêu rõ phạm vi vắng mặt', () => {
    expect(label('hrm.request.create.behalf')).toContain('vắng mặt');
    expect(label('hrm.request.create.behalf.all')).toContain('vắng mặt');
    expect(label('hrm.time.configure')).toMatch(/đi trễ.*về sớm.*vắng nửa ca/);
    expect(label('hrm.timesheet.calculate')).toContain('xác nhận ngày vắng cả ca');
    expect(label('hrm.leave.manage')).toContain('vắng mặt');
    expect(label('hrm.timesheet.lock')).toContain('chốt');
  });

  it('nhân viên gửi được đơn của mình (gồm vắng mặt) nhưng không duyệt, không tạo hộ, không cấu hình', () => {
    const employee = granted('employee');
    expect(employee.has('hrm.self.request')).toBe(true);
    for (const key of [
      'hrm.request.approve',
      'hrm.request.approve.all',
      'hrm.request.read',
      'hrm.request.create.behalf',
      'hrm.request.create.behalf.all',
      'hrm.timesheet.calculate',
      'hrm.time.configure',
      'hrm.leave.manage',
    ])
      expect(employee.has(key)).toBe(false);
  });

  it('trưởng bộ phận chỉ duyệt trong phạm vi: không xác nhận ngày vắng, không cấu hình hạn mức, không cấu hình lý do', () => {
    const head = granted('department-head');
    expect(head.has('hrm.request.approve')).toBe(true);
    expect(head.has('hrm.request.approve.all')).toBe(false);
    for (const key of ['hrm.timesheet.calculate', 'hrm.time.configure', 'hrm.leave.manage', 'hrm.request.create.behalf.all'])
      expect(head.has(key)).toBe(false);
  });

  it('chấm công viên làm trọn việc chấm công: duyệt, xác nhận ngày vắng và chốt công, cấu hình hạn mức trễ / sớm, cấu hình lý do', () => {
    const keeper = granted('timekeeper');
    for (const key of ['hrm.request.approve', 'hrm.timesheet.calculate', 'hrm.time.configure', 'hrm.leave.manage', 'hrm.report.view'])
      expect(keeper.has(key)).toBe(true);
    // Tạo hộ phải cấp đích danh và có cấu hình phạm vi: không mặc định cho vai trò nào.
    for (const role of HRM_ROLE_TEMPLATES.filter((t) => t.key !== 'hrm-admin')) {
      expect(granted(role.key).has('hrm.request.create.behalf')).toBe(false);
      expect(granted(role.key).has('hrm.request.create.behalf.all')).toBe(false);
    }
  });

  it('chỉ chấm công viên và quản trị HRM xác nhận được ngày vắng cả ca / cấu hình hạn mức trễ sớm', () => {
    for (const key of ['hrm.timesheet.calculate', 'hrm.time.configure']) {
      const holders = HRM_ROLE_TEMPLATES.filter((t) => granted(t.key).has(key)).map((t) => t.key);
      expect(holders.sort()).toEqual(['hrm-admin', 'timekeeper']);
    }
  });

  it('quản trị HRM có đủ mọi khoá này', () => {
    const admin = granted('hrm-admin');
    for (const key of ['hrm.self.request', 'hrm.request.approve.all', 'hrm.timesheet.calculate', 'hrm.time.configure', 'hrm.leave.manage'])
      expect(admin.has(key)).toBe(true);
  });
});
