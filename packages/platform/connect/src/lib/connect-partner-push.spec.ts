import { partnerNoticeEventId, partnerNoticeEvents, partnerPushRecipients, sendPartnerWebPush } from './connect-partner-push.js';

const A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const ACC1 = 'cccccccc-0000-4000-8000-000000000001';
const ACC2 = 'cccccccc-0000-4000-8000-000000000002';
const USER1 = '11111111-0000-4000-8000-000000000001';
const CONV = 'dddddddd-0000-4000-8000-00000000000d';
const SRC = 'eeeeeeee-0000-4000-8000-00000000000e';

describe('Cầu nối tài khoản ERP: báo người dùng ERP đứng sau tài khoản khách', () => {
  it('mã sự kiện ổn định theo (sự kiện gốc, người nhận), dạng UUID: B thử lại thì A khử trùng được', () => {
    const id = partnerNoticeEventId(SRC, A, USER1);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(partnerNoticeEventId(SRC.toUpperCase(), A, USER1)).toBe(id);
    expect(partnerNoticeEventId(SRC, A, '11111111-0000-4000-8000-000000000002')).not.toBe(id);
  });

  it('chỉ khách ĐƯỢC BÁO có người dùng ERP đứng sau; mỗi người một sự kiện ở tenant của công ty họ; không bao giờ về chính doanh nghiệp B', () => {
    const events = partnerNoticeEvents({
      source: { id: SRC, type: 'connect.message.sent', tenantId: B },
      tenant: { code: 'cty-b', name: 'Công ty B' },
      conversationId: CONV,
      notified: [{ accountId: ACC1, title: 'Công ty B', body: 'Lan: Báo giá đây' }],
      recipients: [
        { accountId: ACC1, tenantId: A, userId: USER1 },
        // Trùng người (hai tài khoản khách cùng một người dùng ERP): một sự kiện.
        { accountId: ACC1, tenantId: A, userId: USER1 },
        // Khách không được báo (đang xem / tắt tiếng): bỏ.
        { accountId: ACC2, tenantId: A, userId: '11111111-0000-4000-8000-000000000002' },
        // Liên kết trỏ về chính B (dữ liệu lệch): bỏ.
        { accountId: ACC1, tenantId: B, userId: USER1 },
      ],
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      id: partnerNoticeEventId(SRC, A, USER1),
      type: 'connect.partner.notice',
      tenantId: A,
      correlationId: SRC,
      payload: { userId: USER1, tenantCode: 'cty-b', tenantName: 'Công ty B', conversationId: CONV, sourceEventId: SRC, kind: 'message', title: 'Công ty B', body: 'Lan: Báo giá đây' },
    });
    expect(partnerNoticeEvents({ source: { id: SRC, type: 'connect.notice', tenantId: B }, tenant: { code: 'cty-b', name: 'B' }, conversationId: CONV, notified: [{ accountId: ACC1, title: 't', body: 'b' }], recipients: [{ accountId: ACC1, tenantId: A, userId: USER1 }] })[0].payload.kind).toBe('notice');
  });

  it('tra người dùng ERP ở DB nền tảng: liên kết chưa thu hồi, loại B; chưa chạy platform 0043 thì rỗng; không có khách thì không hỏi', async () => {
    const query = jest.fn(async () => ({ rows: [{ account_id: ACC1.toUpperCase(), tenant_id: A, user_id: USER1 }] }));
    expect(await partnerPushRecipients({ query } as never, B, [ACC1, ACC1])).toEqual([{ accountId: ACC1, tenantId: A, userId: USER1 }]);
    const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain('l.revoked_at IS NULL');
    expect(sql).toContain('l.tenant_id <> $1::uuid');
    expect(params).toEqual([B, [ACC1]]);
    const missing = jest.fn(async () => Promise.reject(Object.assign(new Error('relation'), { code: '42P01' })));
    expect(await partnerPushRecipients({ query: missing } as never, B, [ACC1])).toEqual([]);
    const none = jest.fn();
    expect(await partnerPushRecipients({ query: none } as never, B, [])).toEqual([]);
    expect(none).not.toHaveBeenCalled();
    await expect(partnerPushRecipients({ query: jest.fn(async () => Promise.reject(new Error('down'))) } as never, B, [ACC1])).rejects.toThrow('down');
  });

  it('Web Push ở công ty A: gói như tin khách của chat nội bộ, thẻ và đường mở theo mục p~<mã>~<id>; thân sai dạng thì không gửi', async () => {
    const sendToUsers = jest.fn(async () => ({ sent: 2, removed: 0, failed: 0 }));
    const payload = { userId: USER1, tenantCode: 'cty-b', tenantName: 'Công ty B', conversationId: CONV, sourceEventId: SRC, kind: 'message', title: 'Công ty B', body: 'Lan: Chào' };
    expect(await sendPartnerWebPush({ sendToUsers }, 'db', payload)).toBe(2);
    const itemId = `p~cty-b~${CONV}`;
    expect(sendToUsers).toHaveBeenCalledWith('db', [USER1], itemId, {
      type: 'chat.message',
      tag: `ep-chat-x:connect:${itemId}`,
      title: 'Công ty B',
      body: 'Lan: Chào',
      conversationId: itemId,
      external: true,
      url: `/dashboard#chat/khach/${itemId}`,
      icon: '/brand-icon-192.png',
    });
    expect(await sendPartnerWebPush({ sendToUsers }, 'db', { ...payload, userId: 'x' })).toBe(0);
    expect(await sendPartnerWebPush(null, 'db', payload)).toBe(0);
    expect(sendToUsers).toHaveBeenCalledTimes(1);
  });
});
