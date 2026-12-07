import { dateTimeVn, formatMoneyInput, parseMoneyInput, postApprovalKindOf, showEditApproved, versionOfRow } from './post-approval-edit-model';

describe('loại đơn sửa được sau duyệt', () => {
  it('nhận khoá màn duyệt và khoá API, ATTENDANCE là giải trình công', () => {
    expect(postApprovalKindOf('OT')).toBe('ot');
    expect(postApprovalKindOf('ATTENDANCE')).toBe('correction');
    expect(postApprovalKindOf('BUSINESS_TRIP')).toBe('business_trip');
    expect(postApprovalKindOf('ADVANCE')).toBe('advance');
    expect(postApprovalKindOf('PROFILE')).toBeNull();
    expect(postApprovalKindOf('CUSTOM')).toBeNull();
    expect(postApprovalKindOf(undefined)).toBeNull();
  });
});

describe('hiện nút chỉnh sửa đơn đã duyệt', () => {
  const grant = (...actions: string[]) => (action: string) => actions.includes(action);
  const base = { status: 'APPROVED', kind: 'OT', approvePermission: 'hrm.request.approve' };
  it('chỉ với đơn đã duyệt của loại hỗ trợ', () => {
    expect(showEditApproved({ ...base, can: grant('hrm.request.approve') })).toBe(true);
    expect(showEditApproved({ ...base, status: 'PENDING', can: grant('hrm.request.approve') })).toBe(false);
    expect(showEditApproved({ ...base, kind: 'PROFILE', can: grant('hrm.request.approve') })).toBe(false);
  });
  it('người duyệt hoặc người có quyền chỉnh sửa đơn đã duyệt thấy nút; nhân viên thường không', () => {
    expect(showEditApproved({ ...base, can: grant('hrm.request.edit_approved') })).toBe(true);
    expect(showEditApproved({ ...base, can: grant('hrm.request.approve.all') })).toBe(true);
    expect(showEditApproved({ ...base, can: grant('hrm.self.read') })).toBe(false);
  });
});

describe('định dạng', () => {
  it('phiên bản đơn từ dữ liệu danh sách', () => {
    expect(versionOfRow({ updatedAt: '2027-01-01T00:00:00.000Z' })).toBe('2027-01-01T00:00:00.000Z');
    expect(versionOfRow({ updated_at: new Date('2027-01-01T00:00:00Z') })).toBe('2027-01-01T00:00:00.000Z');
    expect(versionOfRow({})).toBe('');
  });
  it('tiền khi gõ có dấu chấm nghìn', () => {
    expect(formatMoneyInput('10000')).toBe((10000).toLocaleString('vi-VN'));
    expect(formatMoneyInput('abc')).toBe('');
    expect(formatMoneyInput('0012')).toBe('12');
    expect(parseMoneyInput((3500000).toLocaleString('vi-VN'))).toBe(3500000);
  });
  it('thời gian theo giờ Việt Nam', () => {
    expect(dateTimeVn('2027-01-05T11:30:00.000Z')).toContain('18:30');
    expect(dateTimeVn('khong-phai-ngay')).toBe('');
  });
});
