import { meetingShareMessage, sentConversationCount, shareToTargets, type ShareResult } from './meeting-share-model';

const meeting = { title: 'Giao ban', url: 'https://erp.svndts.com/meet/abc123', guestUrl: 'https://erp.svndts.com/meet/abc123?org=t1' };

describe('meetingShareMessage', () => {
  it('ghi chú (gọn khoảng trắng) lên đầu, rồi lời mời + link; không có ghi chú thì chỉ lời mời', () => {
    expect(meetingShareMessage(meeting, { own: true })).toBe('Mời bạn tham gia cuộc họp "Giao ban":\nhttps://erp.svndts.com/meet/abc123');
    expect(meetingShareMessage(meeting, { own: true, note: '  Nhớ   đến sớm ' })).toBe('Nhớ đến sớm\n\nMời bạn tham gia cuộc họp "Giao ban":\nhttps://erp.svndts.com/meet/abc123');
  });

  it('link khách chỉ khi chủ phòng tích "Kèm link cho khách" và phòng có link khách', () => {
    expect(meetingShareMessage(meeting, { own: true, includeGuest: true })).toContain('Link cho khách');
    expect(meetingShareMessage(meeting, { own: true, includeGuest: true })).toContain(meeting.guestUrl);
    expect(meetingShareMessage(meeting, { own: true, includeGuest: false })).not.toContain('?org=');
    // Người được mời: không bao giờ gửi link khách, kể cả khi lỡ có dữ liệu.
    expect(meetingShareMessage(meeting, { own: false, includeGuest: true })).not.toContain('?org=');
    expect(meetingShareMessage({ ...meeting, guestUrl: undefined }, { own: true, includeGuest: true })).not.toContain('Link cho khách');
  });
});

describe('shareToTargets', () => {
  const deps = () => ({
    direct: jest.fn(async (userId: string) => ({ id: `d-${userId}` })),
    send: jest.fn(async (_id: string, _body: string): Promise<unknown> => ({})),
  });

  it('gửi lần lượt; người chưa có hội thoại thì mở 1-1; một hội thoại chỉ nhận một tin', async () => {
    const api = deps();
    api.direct.mockResolvedValueOnce({ id: 'g1' });
    const results = await shareToTargets(
      [
        { key: 'c:g1', label: 'Nhóm 1', conversationId: 'g1' },
        { key: 'u:x', label: 'X', userId: 'x' },
      ],
      'tin',
      api,
    );
    expect(api.send).toHaveBeenCalledTimes(1);
    expect(results.get('u:x')).toEqual({ status: 'sent', conversationId: 'g1' });
    expect(sentConversationCount(results)).toBe(1);
  });

  it('lỗi một nơi không chặn nơi khác; lần sau chỉ gửi nơi lỗi', async () => {
    const api = deps();
    api.send.mockImplementation(async (id: string) => {
      if (id === 'g2') throw new Error('Hết quyền.');
      return {};
    });
    const targets = [
      { key: 'c:g1', label: 'Nhóm 1', conversationId: 'g1' },
      { key: 'c:g2', label: 'Nhóm 2', conversationId: 'g2' },
    ];
    const first = await shareToTargets(targets, 'tin', api);
    expect(first.get('c:g2')).toEqual<ShareResult>({ status: 'failed', error: 'Hết quyền.' });
    api.send.mockReset().mockResolvedValue({});
    const second = await shareToTargets(targets, 'tin', api, first);
    expect(api.send.mock.calls.map((call) => call[0])).toEqual(['g2']);
    expect(sentConversationCount(second)).toBe(2);
  });

  it('mở hội thoại 1-1 lỗi thì nơi đó lỗi, có lý do', async () => {
    const api = deps();
    api.direct.mockRejectedValueOnce(new Error('Người này đã nghỉ.'));
    const results = await shareToTargets([{ key: 'u:y', label: 'Y', userId: 'y' }], 'tin', api);
    expect(results.get('u:y')).toEqual({ status: 'failed', error: 'Người này đã nghỉ.' });
    expect(api.send).not.toHaveBeenCalled();
  });
});
