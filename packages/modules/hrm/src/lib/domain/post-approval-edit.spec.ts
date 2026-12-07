import {
  checkEditReason,
  decideEditAuthority,
  describeLeaveDelta,
  leaveBalanceDeltas,
  lockedMonthsMessage,
  lockedMonthsOf,
  monthsOfRange,
  notificationRecipients,
  summarizeChanges,
  type EditAuthorityFacts,
} from './post-approval-edit';

const none: EditAuthorityFacts = {
  selfBlocked: false,
  proxyCreatorBlocked: false,
  hasEditPermission: false,
  approversMayEdit: true,
  approveAll: false,
  approverByScope: false,
  approverOfRecord: false,
};
const decide = (facts: Partial<EditAuthorityFacts>) => decideEditAuthority({ ...none, ...facts });

describe('lý do chỉnh sửa', () => {
  it('bắt buộc, 5 đến 2000 ký tự, gộp khoảng trắng', () => {
    expect(checkEditReason(undefined)).toMatchObject({ ok: false });
    expect(checkEditReason('   ')).toMatchObject({ ok: false, message: 'Cần nhập lý do chỉnh sửa.' });
    expect(checkEditReason('abcd')).toMatchObject({ ok: false });
    expect(checkEditReason('x'.repeat(2001))).toMatchObject({ ok: false });
    expect(checkEditReason('  đổi   ngày   công tác ')).toEqual({ ok: true, value: 'đổi ngày công tác' });
  });
});

describe('ai được sửa đơn đã duyệt', () => {
  it('quản lý trực tiếp / người duyệt theo cấu hình (trong phạm vi) sửa được', () => {
    expect(decide({ approverByScope: true })).toEqual({ allowed: true, basis: 'MANAGER_SCOPE' });
  });
  it('mọi người trong nhóm duyệt song song sửa được, người đã duyệt cũng sửa được, không cần người kia đồng ý', () => {
    expect(decide({ approverByScope: true })).toMatchObject({ allowed: true });
    expect(decide({ approverOfRecord: true })).toEqual({ allowed: true, basis: 'APPROVER_OF_RECORD' });
    expect(decide({ approveAll: true })).toEqual({ allowed: true, basis: 'APPROVE_ALL' });
  });
  it('hành chính nhân sự / quản trị có quyền chỉnh sửa đơn đã duyệt sửa mọi đơn, kể cả khi không phải người duyệt', () => {
    expect(decide({ hasEditPermission: true })).toEqual({ allowed: true, basis: 'EDIT_PERMISSION' });
  });
  it('nhân viên chủ đơn không tự sửa; người không liên quan bị chặn', () => {
    expect(decide({ selfBlocked: true })).toMatchObject({ allowed: false, code: 'SELF_EDIT' });
    expect(decide({})).toMatchObject({ allowed: false, code: 'NOT_AUTHORIZED' });
  });
  it('không ai tự sửa đơn của chính mình, kể cả người có quyền chỉnh sửa hay người duyệt kiêm chủ đơn', () => {
    expect(decide({ selfBlocked: true, hasEditPermission: true })).toMatchObject({ allowed: false, code: 'SELF_EDIT' });
    expect(decide({ selfBlocked: true, approveAll: true, approverByScope: true })).toMatchObject({ allowed: false, code: 'SELF_EDIT' });
  });
  it('người tạo hộ không tự sửa đơn mình tạo hộ', () => {
    expect(decide({ proxyCreatorBlocked: true, hasEditPermission: true })).toMatchObject({ allowed: false, code: 'PROXY_CREATOR' });
  });
  it('công tắc loại đơn tắt: chỉ người có quyền chỉnh sửa (nhân sự, quản trị) sửa được, người duyệt thì không', () => {
    const off = { approversMayEdit: false };
    expect(decide({ ...off, approverByScope: true })).toMatchObject({ allowed: false, code: 'APPROVERS_DISABLED' });
    expect(decide({ ...off, approverOfRecord: true })).toMatchObject({ allowed: false, code: 'APPROVERS_DISABLED' });
    expect(decide({ ...off, approveAll: true })).toMatchObject({ allowed: false, code: 'APPROVERS_DISABLED' });
    expect(decide({ ...off, hasEditPermission: true })).toEqual({ allowed: true, basis: 'EDIT_PERMISSION' });
    // Người không liên quan vẫn báo "không có thẩm quyền", không lộ công tắc.
    expect(decide({ ...off })).toMatchObject({ allowed: false, code: 'NOT_AUTHORIZED' });
  });
});

describe('khóa kỳ', () => {
  it('liệt kê các tháng của khoảng ngày', () => {
    expect(monthsOfRange('2026-12-30', '2027-01-02')).toEqual(['2026-12', '2027-01']);
    expect(monthsOfRange('2027-02-03', '2027-02-03')).toEqual(['2027-02']);
    expect(monthsOfRange('2026-11-30', '2027-02-01')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
  });
  it('chỉ tính tháng nằm trong kỳ đã chốt', () => {
    const locked = [{ from: '2027-02-01', to: '2027-02-28' }];
    expect(lockedMonthsOf('2027-01-30', '2027-02-02', locked)).toEqual(['2027-02']);
    expect(lockedMonthsOf('2027-03-01', '2027-03-05', locked)).toEqual([]);
    expect(lockedMonthsOf('2027-01-01', '2027-03-31', [...locked, { from: '2027-03-01', to: '2027-03-31' }])).toEqual(['2027-02', '2027-03']);
  });
  it('thông báo đúng mẫu', () => {
    expect(lockedMonthsMessage(['2027-02'])).toBe('Kỳ công/lương tháng 02/2027 đã chốt, cần mở lại kỳ trước khi sửa.');
    expect(lockedMonthsMessage(['2027-03', '2027-02', '2027-02'])).toBe('Kỳ công/lương tháng 02/2027, 03/2027 đã chốt, cần mở lại kỳ trước khi sửa.');
  });
});

describe('chênh lệch quỹ phép', () => {
  const part = (year: number, amount: number, leaveTypeId = 'T1') => ({ year, leaveTypeId, amount });
  it('đổi số ngày: trừ thêm hoặc trả lại đúng phần chênh', () => {
    expect(leaveBalanceDeltas([part(2027, 1)], [part(2027, 3)])).toEqual([{ year: 2027, leaveTypeId: 'T1', used: 2 }]);
    expect(leaveBalanceDeltas([part(2027, 3)], [part(2027, 1.5)])).toEqual([{ year: 2027, leaveTypeId: 'T1', used: -1.5 }]);
  });
  it('cùng số ngày thì không có chênh lệch', () => {
    expect(leaveBalanceDeltas([part(2027, 2)], [part(2027, 2)])).toEqual([]);
  });
  it('đổi sang năm khác hoặc loại nghỉ khác: trả năm / loại cũ và trừ năm / loại mới', () => {
    expect(leaveBalanceDeltas([part(2026, 1)], [part(2027, 1)])).toEqual([
      { year: 2026, leaveTypeId: 'T1', used: -1 },
      { year: 2027, leaveTypeId: 'T1', used: 1 },
    ]);
    expect(leaveBalanceDeltas([part(2027, 1, 'T1')], [part(2027, 1, 'T2')])).toEqual([
      { year: 2027, leaveTypeId: 'T1', used: -1 },
      { year: 2027, leaveTypeId: 'T2', used: 1 },
    ]);
  });
  it('loại nghỉ không trừ quỹ thì không đổi quỹ', () => {
    expect(leaveBalanceDeltas([part(2027, 1)], [part(2027, 4)], { before: false, after: false })).toEqual([]);
    expect(leaveBalanceDeltas([part(2027, 1)], [part(2027, 4)], { before: false, after: true })).toEqual([{ year: 2027, leaveTypeId: 'T1', used: 4 }]);
  });
  it('mô tả bằng tiếng Việt', () => {
    expect(describeLeaveDelta({ year: 2027, used: 1 })).toBe('Năm 2027: trừ thêm 1 ngày phép');
    expect(describeLeaveDelta({ year: 2027, used: -0.5 }, 'Phép năm')).toBe('Năm 2027: trả lại 0,5 ngày phép năm');
  });
});

describe('thông báo', () => {
  it('tóm tắt thay đổi gọn, cắt giá trị dài', () => {
    expect(summarizeChanges([{ label: 'Nơi công tác', before: 'Hà Nội', after: 'Đà Nẵng' }])).toBe('Nơi công tác: Hà Nội → Đà Nẵng');
    expect(summarizeChanges([])).toBe('');
    expect(summarizeChanges([{ label: 'Mô tả', before: 'a'.repeat(100), after: 'b' }]).length).toBeLessThanOrEqual(260);
    expect(summarizeChanges(Array.from({ length: 20 }, (_, i) => ({ label: `Trường ${i}`, before: 'x'.repeat(40), after: 'y'.repeat(40) }))).length).toBeLessThanOrEqual(260);
  });
  it('người nhận bỏ trùng, bỏ người sửa, bỏ rỗng', () => {
    expect(notificationRecipients('actor', [['a', 'actor', null], ['a', 'b', undefined]])).toEqual(['a', 'b']);
  });
});
