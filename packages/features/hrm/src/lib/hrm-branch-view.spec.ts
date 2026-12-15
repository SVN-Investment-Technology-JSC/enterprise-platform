import { viewActionsOf } from './hrm-permissions';

describe('phạm vi xem theo nhánh mở màn hình HRM', () => {
  it('đơn từ mở màn Đơn từ; chấm công mở Bảng công (không mở Dữ liệu chấm công); hồ sơ mở Nhân viên', () => {
    expect(viewActionsOf(['hrm.self.read'], ['hrm.request', 'hrm.attendance', 'hrm.employee']).sort()).toEqual(
      ['hrm.employee.read', 'hrm.request.read', 'hrm.self.read', 'hrm.timesheet.read'].sort(),
    );
    expect(viewActionsOf(['hrm.self.read'], ['hrm.attendance'])).not.toContain('hrm.attendance.read');
  });

  it('quyết định nhân sự mở tab Quyết định (xem theo đơn vị); hợp đồng không mở thêm màn nào', () => {
    expect(viewActionsOf([], ['hrm.decision'])).toEqual(['hrm.appointment.read.unit']);
    expect(viewActionsOf([], ['hrm.contract'])).toEqual([]);
  });

  it('không có phạm vi thì giữ nguyên quyền thật; loại dữ liệu lạ bị bỏ qua', () => {
    expect(viewActionsOf(['hrm.self.read'], [])).toEqual(['hrm.self.read']);
    expect(viewActionsOf(['hrm.self.read'], ['workspace.project'])).toEqual(['hrm.self.read']);
  });
});
