import { randomUUID } from 'node:crypto';
import { fillTimePair, mapEditRecord, parseEditPayload, POST_APPROVAL_EDITABLE_FIELDS } from './hrm-post-approval-edit';

jest.mock('./hrm-context.service.js', () => ({ HrmContextService: class {} }));

const base = { reason: 'Nhân viên đổi lịch công tác', expectedUpdatedAt: '2027-01-01T00:00:00.000Z' };

describe('nội dung sửa đơn sau duyệt', () => {
  it('chấp nhận trường hợp lệ theo loại đơn và bỏ trường rỗng', () => {
    const parsed = parseEditPayload('business_trip', { ...base, changes: { destination: 'Đà Nẵng', fromAt: '2027-01-19T08:00', toAt: '2027-01-20T17:00' } });
    expect(parsed.changes).toEqual({ fromAt: '2027-01-19T08:00', toAt: '2027-01-20T17:00', destination: 'Đà Nẵng' });
    expect(parsed.members).toEqual([]);
    expect(parsed.idempotencyKey).toBeNull();
  });
  it('bắt buộc lý do, phiên bản và nội dung', () => {
    expect(() => parseEditPayload('ot', { ...base, reason: '' , changes: { toAt: 'x' } })).toThrow('Cần nhập lý do chỉnh sửa.');
    expect(() => parseEditPayload('ot', { reason: base.reason, changes: { toAt: 'x' } })).toThrow('expectedUpdatedAt');
    expect(() => parseEditPayload('ot', { ...base, changes: {} })).toThrow('Chưa có nội dung nào được sửa.');
    expect(() => parseEditPayload('ot', { ...base })).toThrow();
  });
  it('từ chối trường không thuộc loại đơn', () => {
    expect(() => parseEditPayload('ot', { ...base, changes: { destination: 'Hà Nội' } })).toThrow(/Trường không sửa được/);
    expect(() => parseEditPayload('leave', { ...base, changes: { approvedAmount: 1 } })).toThrow(/Trường không sửa được/);
    expect(POST_APPROVAL_EDITABLE_FIELDS['advance']).toEqual(['approvedAmount', 'description']);
  });
  it('khoản cùng nhóm cần mã hợp lệ, phiên bản, không trùng', () => {
    const id = randomUUID();
    const ok = parseEditPayload('leave', {
      ...base,
      changes: { fromAt: 'a', toAt: 'b' },
      idempotencyKey: ' key-1 ',
      members: [{ id, expectedUpdatedAt: '2027-01-01T00:00:00.000Z', changes: { description: 'm' } }],
    });
    expect(ok.members).toHaveLength(1);
    expect(ok.idempotencyKey).toBe('key-1');
    expect(() => parseEditPayload('leave', { ...base, changes: { description: 'a' }, members: [{ id: 'khong-phai-uuid', expectedUpdatedAt: 'x', changes: { description: 'a' } }] })).toThrow();
    expect(() =>
      parseEditPayload('leave', {
        ...base,
        changes: { description: 'a' },
        members: [
          { id, expectedUpdatedAt: 'x', changes: { description: 'a' } },
          { id, expectedUpdatedAt: 'x', changes: { description: 'a' } },
        ],
      }),
    ).toThrow('một lần');
    expect(() => parseEditPayload('leave', { ...base, changes: { description: 'a' }, members: [{ id, changes: { description: 'a' } }] })).toThrow('expectedUpdatedAt');
  });
});

describe('chỉ gửi một mốc thời gian', () => {
  const row = { from_at: new Date('2027-01-05T11:00:00.000Z'), to_at: new Date('2027-01-05T12:00:00.000Z') };
  it('lấy mốc còn lại từ đơn hiện có', () => {
    expect(fillTimePair('ot', row, { toAt: '2027-01-05T19:30' })).toEqual({ toAt: '2027-01-05T19:30', fromAt: '2027-01-05T11:00:00.000Z' });
    expect(fillTimePair('leave', row, { fromAt: '2027-01-04T08:00' })).toEqual({ fromAt: '2027-01-04T08:00', toAt: '2027-01-05T12:00:00.000Z' });
  });
  it('gửi đủ cặp hoặc loại đơn khác thì giữ nguyên', () => {
    const both = { fromAt: 'a', toAt: 'b' };
    expect(fillTimePair('ot', row, both)).toBe(both);
    const other = { toAt: 'b' };
    expect(fillTimePair('correction', row, other)).toBe(other);
  });
  it('đơn OT cũ không có mốc tuyệt đối: dựng từ ngày và giờ ghi trên đơn', () => {
    const legacy = { work_date: '2027-01-05', start_time: '22:00:00', end_time: '02:00:00' };
    expect(fillTimePair('ot', legacy, { fromAt: '2027-01-05T21:00' })).toEqual({ fromAt: '2027-01-05T21:00', toAt: '2027-01-06T02:00' });
  });
});

describe('bản ghi lịch sử', () => {
  it('ánh xạ đủ trường, kèm nhãn căn cứ thẩm quyền', () => {
    const mapped = mapEditRecord({
      id: 'e1',
      request_kind: 'leave',
      request_id: 'r1',
      group_id: null,
      batch_id: 'b1',
      edit_no: 2,
      employee_id: 'emp',
      actor_id: 'u1',
      actor_name: 'Quản lý',
      actor_basis: 'EDIT_PERMISSION',
      reason: 'Đổi ngày',
      changes: [{ field: 'period', label: 'Thời gian', before: 'a', after: 'b' }],
      consequences: [{ code: 'LEAVE_BALANCE', label: 'Quỹ phép', detail: 'x' }],
      before_snapshot: { 'Thời gian': 'a' },
      after_snapshot: { 'Thời gian': 'b' },
      created_at: new Date('2027-01-01T00:00:00Z'),
    });
    expect(mapped).toMatchObject({ editNo: 2, actorBasis: 'EDIT_PERMISSION', actorBasisLabel: 'Nhân sự / quản trị có quyền chỉnh sửa đơn đã duyệt', createdAt: '2027-01-01T00:00:00.000Z' });
    expect(mapped.changes[0].after).toBe('b');
  });
});
