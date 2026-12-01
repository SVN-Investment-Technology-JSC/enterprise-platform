import { requesterEvent, revisionCommentBody } from './hrm-request-revise.service.js';

describe('sửa đơn đang chờ duyệt: hàm thuần', () => {
  it('thông báo người nộp: không gửi cho chính người thao tác, mở đúng đơn và đúng dòng trao đổi ở Đơn của tôi', () => {
    const event = requesterEvent({
      type: 'hrm.request.revised',
      tenantId: 't1',
      kind: 'ot',
      requestId: 'r1',
      actorUserId: 'manager',
      recipientUserIds: ['owner', 'owner', 'manager'],
      summary: 'Trưởng phòng đã chỉnh sửa đơn làm thêm giờ của bạn.',
      commentId: 'c1',
    });
    expect(event).toMatchObject({ type: 'hrm.request.revised', tenantId: 't1', source: 'hrm', correlationId: 'r1' });
    expect(event.payload).toEqual({
      requestId: 'r1',
      requestKind: 'ot',
      actorUserId: 'manager',
      recipientUserIds: ['owner'],
      summary: 'Trưởng phòng đã chỉnh sửa đơn làm thêm giờ của bạn.',
      deepLink: '/modules/hrm/requests?request=r1&comment=c1',
    });
  });

  it('dòng nhật ký chỉnh sửa liệt kê cũ → mới', () => {
    expect(revisionCommentBody([{ field: 'f', label: 'Số phút', before: '60', after: '90' }])).toBe(
      'Đã chỉnh sửa đơn:\n- Số phút: 60 → 90',
    );
    expect(revisionCommentBody([{ field: 'f', label: 'Mô tả', before: 'a', after: 'b' }], 'Đã cập nhật đơn:')).toBe(
      'Đã cập nhật đơn:\n- Mô tả: a → b',
    );
  });
});
