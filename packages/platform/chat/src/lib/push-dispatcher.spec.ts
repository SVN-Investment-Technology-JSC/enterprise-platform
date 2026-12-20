import type { CoreChatMessagePayload } from '@enterprise-platform/contracts-chat';
import * as webPush from 'web-push';
import { generateVapidKeys, resolveVapid, vapidFromEnv } from './push-config.js';
import { ChatPushDispatcher, parseMessagePayload, parseRecalledPayload, pushMessageFor, recalledPushMessageFor } from './push-dispatcher.js';

const RECIPIENT = '11111111-1111-4111-8111-111111111111';

const payload = (overrides: Partial<CoreChatMessagePayload> = {}): CoreChatMessagePayload => ({
  conversationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  conversationKind: 'group',
  conversationTitle: 'Kế toán',
  messageId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  actorUserId: '22222222-2222-4222-8222-222222222222',
  actorName: 'Nguyễn Văn An',
  excerpt: 'Chào cả nhà',
  attachmentCount: 0,
  hasImage: false,
  mentionedUserIds: [],
  recipientUserIds: [RECIPIENT],
  ...overrides,
});

describe('khoá VAPID', () => {
  it('biến môi trường chỉ dùng khi đủ cặp khoá', () => {
    expect(vapidFromEnv({})).toBeNull();
    expect(vapidFromEnv({ WEB_PUSH_VAPID_PRIVATE_KEY: 'priv' })).toBeNull();
    expect(vapidFromEnv({ WEB_PUSH_VAPID_PUBLIC_KEY: ' pub ', WEB_PUSH_VAPID_PRIVATE_KEY: 'priv' })).toEqual({
      publicKey: 'pub',
      privateKey: 'priv',
      subject: 'mailto:admin@localhost',
    });
    expect(vapidFromEnv({ WEB_PUSH_VAPID_PUBLIC_KEY: 'pub', WEB_PUSH_VAPID_PRIVATE_KEY: 'priv', WEB_PUSH_SUBJECT: 'https://erp.example.com' })?.subject).toBe(
      'https://erp.example.com',
    );
  });

  it('khoá tự sinh đúng định dạng thư viện web-push chấp nhận và mỗi lần một khác', () => {
    const keys = generateVapidKeys();
    expect(Buffer.from(keys.publicKey, 'base64url')).toHaveLength(65);
    expect(Buffer.from(keys.privateKey, 'base64url')).toHaveLength(32);
    const headers = webPush.getVapidHeaders('https://fcm.googleapis.com', 'mailto:admin@example.com', keys.publicKey, keys.privateKey, 'aes128gcm');
    expect(headers.Authorization).toMatch(/^vapid t=.+, k=/);
    expect(generateVapidKeys().publicKey).not.toBe(keys.publicKey);
  });

  it('có biến môi trường thì không đọc DB; không có thì lấy khoá của công ty, chưa có thì sinh và lưu', async () => {
    const untouched = { query: jest.fn() };
    const env = { WEB_PUSH_VAPID_PUBLIC_KEY: 'pub', WEB_PUSH_VAPID_PRIVATE_KEY: 'priv' };
    await expect(resolveVapid(untouched as never, env)).resolves.toEqual(expect.objectContaining({ publicKey: 'pub' }));
    expect(untouched.query).not.toHaveBeenCalled();

    let stored: { public_key: string; private_key: string } | undefined;
    const db = {
      query: jest.fn(async (sql: string, params?: string[]) => {
        if (sql.startsWith('INSERT') && params && !stored) stored = { public_key: params[0], private_key: params[1] };
        return { rows: sql.startsWith('SELECT') && stored ? [stored] : [] };
      }),
    };
    const first = await resolveVapid(db as never, {});
    const second = await resolveVapid(db as never, {});
    expect(second).toEqual(first);
    expect(db.query.mock.calls.filter(([sql]) => sql.startsWith('INSERT'))).toHaveLength(1);
  });
});

describe('nội dung thông báo đẩy', () => {
  it('bỏ qua sự kiện thiếu trường bắt buộc hoặc sai loại cuộc trò chuyện', () => {
    expect(parseMessagePayload(null)).toBeNull();
    expect(parseMessagePayload({ ...payload(), messageId: '' })).toBeNull();
    expect(parseMessagePayload({ ...payload(), conversationKind: 'channel' })).toBeNull();
  });

  it('chuẩn hoá danh sách id: bỏ trùng, bỏ giá trị lạ, đưa về chữ thường', () => {
    const parsed = parseMessagePayload({ ...payload(), recipientUserIds: [RECIPIENT.toUpperCase(), RECIPIENT, 5, ''], actorName: '' });
    expect(parsed?.recipientUserIds).toEqual([RECIPIENT]);
    expect(parsed?.actorName).toBe('Đồng nghiệp');
  });

  it('tiêu đề ghi tên người gửi, tên nhóm hoặc kênh chung, và "nhắc đến bạn" cho người được nhắc', () => {
    expect(pushMessageFor(payload({ conversationKind: 'direct', conversationTitle: null }), RECIPIENT).title).toBe('Nguyễn Văn An');
    expect(pushMessageFor(payload(), RECIPIENT).title).toBe('Nguyễn Văn An · Kế toán');
    expect(pushMessageFor(payload({ excerpt: '[Nhãn dán]' }), RECIPIENT).body).toBe('Đã gửi một nhãn dán');
    expect(pushMessageFor(payload({ conversationKind: 'company', conversationTitle: 'Tất cả nội bộ', mentionedUserIds: [RECIPIENT] }), RECIPIENT.toUpperCase()).title).toBe(
      'Nguyễn Văn An · Tất cả nội bộ nhắc đến bạn',
    );
    // Cuộc chung chưa có tên nào lưu (null) thì dùng tên mặc định; quản trị đã đổi tên thì thông báo dùng tên đó.
    expect(pushMessageFor(payload({ conversationKind: 'company', conversationTitle: null }), RECIPIENT).title).toBe('Nguyễn Văn An · Tất cả nội bộ');
    expect(pushMessageFor(payload({ conversationKind: 'company', conversationTitle: 'Công ty SVN' }), RECIPIENT).title).toBe('Nguyễn Văn An · Công ty SVN');
  });

  it('tin không có chữ thì mô tả ảnh hoặc tệp đính kèm', () => {
    expect(pushMessageFor(payload({ excerpt: '', hasImage: true, attachmentCount: 1 }), RECIPIENT).body).toBe('Đã gửi một ảnh');
    expect(pushMessageFor(payload({ excerpt: '', hasImage: true, attachmentCount: 3 }), RECIPIENT).body).toBe('Đã gửi 3 ảnh');
    expect(pushMessageFor(payload({ excerpt: '', attachmentCount: 2 }), RECIPIENT).body).toBe('Đã gửi 2 tệp đính kèm');
  });

  it('mở đúng cuộc trò chuyện và dùng chung thẻ với thông báo trong trang để không hiện trùng', () => {
    const message = pushMessageFor(payload(), RECIPIENT);
    expect(message.url).toBe('/dashboard#chat/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    // Thẻ theo CUỘC: nhiều tin cùng cuộc chỉ để lại một thông báo (tin mới nhất).
    expect(message.tag).toBe('ep-chat-c:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  });

  it('chưa cấu hình VAPID hoặc không có người nhận thì không đụng tới DB', async () => {
    const db = { query: jest.fn() };
    await expect(new ChatPushDispatcher(null).handle(db as never, payload())).resolves.toEqual({ sent: 0, removed: 0, failed: 0 });
    await expect(
      new ChatPushDispatcher({ send: jest.fn() }).handle(db as never, payload({ recipientUserIds: [] })),
    ).resolves.toEqual({ sent: 0, removed: 0, failed: 0 });
    expect(db.query).not.toHaveBeenCalled();
  });
});

describe('thu hồi tin: thông báo đẩy thay thế', () => {
  const OTHER = '33333333-3333-4333-8333-333333333333';
  const ACTOR = '22222222-2222-4222-8222-222222222222';
  const recalled = {
    conversationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    messageId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    actorUserId: ACTOR,
    recipientUserIds: [RECIPIENT, ACTOR],
  };
  const vapid = { publicKey: 'pub', privateKey: 'priv', subject: 'mailto:a@b.c' };
  const fakeDb = (subscriptions: Array<{ id: string; user_id: string }>, isDeleted = false) => ({
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes('FROM core_schema.web_push_subscriptions')) {
        const wanted = (params?.[0] as string[]) ?? [];
        return {
          rows: subscriptions
            .filter((row) => wanted.includes(row.user_id))
            .map((row) => ({ ...row, endpoint: `https://fcm.googleapis.com/fcm/send/${row.id}`, p256dh: 'p', auth: 'a' })),
        };
      }
      if (sql.includes('FROM chat_schema.messages')) return { rows: [{ is_deleted: isDeleted }] };
      return { rows: [], rowCount: 0 };
    }),
  });

  it('cùng thẻ với thông báo của tin gốc, không mang tên người gửi hay nội dung', () => {
    const original = pushMessageFor(payload(), RECIPIENT);
    const replacement = recalledPushMessageFor(recalled);
    expect(replacement).toEqual({
      type: 'chat.recalled',
      tag: original.tag,
      title: 'Tin nhắn đã được thu hồi',
      body: '',
      conversationId: recalled.conversationId,
      url: original.url,
      icon: '/brand-icon-192.png',
    });
    expect(JSON.stringify(replacement)).not.toMatch(/Nguyễn Văn An|Chào cả nhà/);
    expect(parseRecalledPayload({ ...recalled, messageId: '' })).toBeNull();
    expect(parseRecalledPayload({ ...recalled, recipientUserIds: [RECIPIENT.toUpperCase(), 5] })?.recipientUserIds).toEqual([RECIPIENT]);
  });

  it('chỉ gửi cho người lúc gửi đã được chọn nhận đẩy tin gốc (không gửi người gửi, người ngoài), cùng topic với tin gốc', async () => {
    const send = jest.fn(async () => undefined);
    const db = fakeDb([
      { id: 's1', user_id: RECIPIENT },
      { id: 's2', user_id: OTHER },
      { id: 's3', user_id: ACTOR },
    ]);
    const outcome = await new ChatPushDispatcher({ send }, async () => vapid).handleRecall(db as never, recalled);
    expect(outcome).toEqual({ sent: 1, removed: 0, failed: 0 });
    expect(send).toHaveBeenCalledTimes(1);
    const [subscription, body, options] = send.mock.calls[0] as unknown as [{ endpoint: string }, string, { topic: string }];
    expect(subscription.endpoint).toContain('/s1');
    expect(JSON.parse(body)).toMatchObject({ type: 'chat.recalled', tag: 'ep-chat-c:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' });
    expect(options.topic).toBe('aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa');
  });

  it('thu hồi tin mà đã có tin mới hơn trong cuộc: không gửi gì (thẻ theo cuộc, không đè thông báo của tin mới)', async () => {
    const send = jest.fn(async () => undefined);
    const db = fakeDb([{ id: 's1', user_id: RECIPIENT }]);
    const query = db.query;
    db.query = jest.fn(async (sql: string, params?: unknown[]) =>
      sql.includes('SELECT EXISTS') ? { rows: [{ newer: true }] } : query(sql, params),
    ) as never;
    const outcome = await new ChatPushDispatcher({ send }, async () => vapid).handleRecall(db as never, recalled);
    expect(outcome).toEqual({ sent: 0, removed: 0, failed: 0 });
    expect(send).not.toHaveBeenCalled();
  });

  it('không có người nhận đẩy gốc thì không gửi gì, không đụng DB', async () => {
    const send = jest.fn();
    const db = { query: jest.fn() };
    await expect(
      new ChatPushDispatcher({ send }, async () => vapid).handleRecall(db as never, { ...recalled, recipientUserIds: [] }),
    ).resolves.toEqual({ sent: 0, removed: 0, failed: 0 });
    expect(db.query).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('tin đã thu hồi khi hàng đợi còn tồn thì không đẩy nội dung tin gốc nữa', async () => {
    const send = jest.fn(async () => undefined);
    const db = fakeDb([{ id: 's1', user_id: RECIPIENT }], true);
    await expect(new ChatPushDispatcher({ send }, async () => vapid).handle(db as never, payload())).resolves.toEqual({
      sent: 0,
      removed: 0,
      failed: 0,
    });
    expect(send).not.toHaveBeenCalled();
  });
});

describe('Web Push: sendToUsers (tin khách nhắn ở SVN Connect đi nhờ đường gửi của chat nội bộ)', () => {
  it('gửi đúng gói dựng sẵn tới mọi trình duyệt của người nhận, topic theo hội thoại; không người nhận thì không gọi DB', async () => {
    const sent: Array<{ endpoint: string; payload: Record<string, unknown>; topic: string }> = [];
    const db = {
      query: jest.fn(async (sql: string) =>
        sql.includes('FROM core_schema.web_push_subscriptions s')
          ? { rows: [{ id: 's1', user_id: RECIPIENT, endpoint: 'https://fcm.googleapis.com/fcm/send/abc', p256dh: 'k', auth: 'a' }] }
          : { rows: [], rowCount: 1 },
      ),
    };
    const dispatcher = new ChatPushDispatcher(
      { send: async (subscription, body, options) => void sent.push({ endpoint: subscription.endpoint, payload: JSON.parse(body), topic: options.topic }) },
      async () => ({ publicKey: 'pub', privateKey: 'priv', subject: 'mailto:a@b.c' }),
    );
    const conversationId = '3f2a9c1e-0000-4000-8000-000000000001';
    const message = { type: 'chat.message' as const, tag: `ep-chat-x:connect:${conversationId}`, title: 'Anh Nam · Khách hàng', body: 'Báo giá', conversationId, external: true, url: `/customers?conversation=${conversationId}`, icon: '/brand-icon-192.png' };
    await expect(dispatcher.sendToUsers(db as never, [RECIPIENT], conversationId, message)).resolves.toEqual({ sent: 1, removed: 0, failed: 0 });
    expect(sent).toEqual([{ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', payload: message, topic: conversationId.replace(/-/g, '') }]);
    const idle = { query: jest.fn() };
    await expect(dispatcher.sendToUsers(idle as never, [], conversationId, message)).resolves.toEqual({ sent: 0, removed: 0, failed: 0 });
    expect(idle.query).not.toHaveBeenCalled();
  });
});
