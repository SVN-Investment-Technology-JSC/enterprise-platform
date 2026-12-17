import type { CallPushIncomingPayload } from '@enterprise-platform/contracts-realtime';
import { callCancelledMessage, callIncomingMessage, callRingRemainingMs, parseCallCancelledPayload, parseCallIncomingPayload } from './call-push-payload.js';
import { isCallPushEnabled } from './fcm-config.js';
import { FcmPushDispatcher, firebaseCallMulticastMessage, type FcmMulticastSender } from './fcm-dispatcher.js';

const CALLER = '22222222-2222-4222-8222-222222222222';
const BINH = '11111111-1111-4111-8111-111111111111';
const CHI = '33333333-3333-4333-8333-333333333333';
const CALL = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CONV = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NOW = Date.parse('2026-12-05T10:00:00.000Z');

const incoming = (overrides: Partial<CallPushIncomingPayload> = {}): CallPushIncomingPayload => ({
  callId: CALL,
  conversationId: CONV,
  media: 'video',
  fromUserId: CALLER,
  participantCount: 3,
  ringTimeoutMs: 45_000,
  expiresAt: new Date(NOW + 40_000).toISOString(),
  recipientUserIds: [BINH, CHI],
  ...overrides,
});

function makeDb(options: { tokens?: Array<{ id: string; user_id: string; token: string; platform: 'android' | 'ios' }>; kind?: 'group' | 'direct'; title?: string } = {}) {
  const tokens = options.tokens ?? [
    { id: 'tok-a', user_id: BINH, token: 'android_token_binh_0000001', platform: 'android' as const },
    { id: 'tok-i', user_id: BINH, token: 'ios_token_binh_000000000002', platform: 'ios' as const },
    { id: 'tok-c', user_id: CHI, token: 'android_token_chi_0000000003', platform: 'android' as const },
  ];
  const queries: Array<{ sql: string; params: unknown[] | undefined }> = [];
  const db = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      queries.push({ sql: sql.trim(), params });
      if (sql.includes('to_regclass')) return { rows: [{ relation: 'core_schema.fcm_device_tokens' }] };
      if (sql.includes('FROM core_schema.fcm_device_tokens t')) {
        const wanted = new Set((params?.[0] as string[]) ?? []);
        return { rows: tokens.filter((t) => wanted.has(t.user_id)) };
      }
      if (sql.includes('SELECT full_name FROM core_schema.users')) return { rows: [{ full_name: 'Nguyễn An' }] };
      if (sql.includes('FROM chat_schema.conversations')) return { rows: [{ kind: options.kind ?? 'direct', title: options.title ?? null }] };
      return { rows: [], rowCount: 1 };
    }),
  };
  return { db, queries };
}

const okSender = () => {
  const sender: FcmMulticastSender = {
    sendEachForMulticast: jest.fn(async (tokens) => tokens.map(() => ({ success: true }))),
    sendCallEachForMulticast: jest.fn(async (tokens) => tokens.map(() => ({ success: true }))),
  };
  return sender;
};

describe('gói FCM cuộc gọi đến (firebaseCallMulticastMessage)', () => {
  const message = callIncomingMessage(incoming(), { fromName: 'Nguyễn An', groupName: 'Ban dự án' }, 40_000);
  const built = firebaseCallMulticastMessage(['t1', 't2'], message, NOW);

  it('Android: DATA-ONLY (không khối notification), ưu tiên cao, ttl = chuông còn lại, collapseKey theo callId', () => {
    expect(built).not.toHaveProperty('notification');
    expect(built.android).toEqual({ priority: 'high', ttl: 40_000, collapseKey: `call:${CALL}` });
    expect(built.android).not.toHaveProperty('notification');
    expect(built.tokens).toEqual(['t1', 't2']);
  });

  it('hợp đồng data: toàn chuỗi, đủ trường, ringOn=all, deepLink theo bảng dịch hiện có', () => {
    expect(built.data).toEqual({
      type: 'call.incoming',
      callId: CALL,
      conversationId: CONV,
      media: 'video',
      fromUserId: CALLER,
      fromName: 'Nguyễn An',
      groupName: 'Ban dự án',
      participantCount: '3',
      ringTimeoutMs: '40000',
      expiresAt: new Date(NOW + 40_000).toISOString(),
      deepLink: `/chat/${CONV}`,
      webLink: `/dashboard#chat/${CONV}`,
      ringOn: 'all',
    });
    for (const value of Object.values(built.data)) expect(typeof value).toBe('string');
  });

  it('iOS: gói alert ưu tiên 10, time-sensitive, thread-id theo callId, hết hạn sớm, kèm cùng khối data', () => {
    expect(built.apns.headers).toEqual({
      'apns-push-type': 'alert',
      'apns-priority': '10',
      'apns-expiration': String(Math.ceil((NOW + 40_000) / 1000)),
      'apns-collapse-id': `call:${CALL}`,
    });
    expect(built.apns.payload.aps).toEqual({
      alert: { title: 'Nguyễn An đang gọi', body: 'Cuộc gọi video · Ban dự án' },
      sound: 'default',
      threadId: CALL,
      'interruption-level': 'time-sensitive',
    });
  });

  it('cuộc 1-1 thoại: groupName rỗng, nội dung "Cuộc gọi thoại"', () => {
    const solo = callIncomingMessage(incoming({ media: 'audio', participantCount: 2 }), { fromName: 'An', groupName: '' }, 30_000);
    expect(solo.data['groupName']).toBe('');
    expect(solo.data['media']).toBe('audio');
    expect(solo.body).toBe('Cuộc gọi thoại');
    expect(solo.title).toBe('An đang gọi');
  });

  it('gói huỷ chuông: data-only, Android ưu tiên cao cùng collapseKey, iOS gói nền content-available', () => {
    const cancel = firebaseCallMulticastMessage(['t1'], callCancelledMessage({ callId: CALL, reason: 'accepted', handledBy: 'self', recipientUserIds: [BINH] }), NOW);
    expect(cancel).not.toHaveProperty('notification');
    expect(cancel.data).toEqual({ type: 'call.cancelled', callId: CALL, reason: 'accepted', handledBy: 'self' });
    expect(cancel.android).toEqual({ priority: 'high', ttl: 60_000, collapseKey: `call:${CALL}` });
    expect(cancel.apns.headers).toMatchObject({ 'apns-push-type': 'background', 'apns-priority': '5', 'apns-collapse-id': `call:${CALL}` });
    expect(cancel.apns.payload.aps).toEqual({ contentAvailable: true, threadId: CALL });
  });

  it('tên quá dài bị cắt để gói nhỏ; thiếu tên thì "Đồng nghiệp"', () => {
    const long = callIncomingMessage(incoming(), { fromName: 'A'.repeat(500), groupName: 'B'.repeat(500) }, 10_000);
    expect(long.data['fromName']!.length).toBeLessThanOrEqual(120);
    expect(long.data['groupName']!.length).toBeLessThanOrEqual(120);
    expect(callIncomingMessage(incoming(), { fromName: '  ', groupName: '' }, 10_000).data['fromName']).toBe('Đồng nghiệp');
  });
});

describe('đọc và kiểm payload sự kiện cuộc gọi', () => {
  it('payload hợp lệ được chuẩn hoá, người gọi bị loại khỏi người nhận, trùng bị gộp', () => {
    const parsed = parseCallIncomingPayload({ ...incoming(), recipientUserIds: [BINH, BINH.toUpperCase(), CALLER, 'khong-phai-uuid'] });
    expect(parsed?.recipientUserIds).toEqual([BINH]);
  });

  it.each([
    ['null', null],
    ['thiếu callId', { ...incoming(), callId: undefined }],
    ['media lạ', { ...incoming(), media: 'screen' }],
    ['không có người nhận', { ...incoming(), recipientUserIds: [] }],
    ['chỉ có người gọi', { ...incoming(), recipientUserIds: [CALLER] }],
    ['hạn sai', { ...incoming(), expiresAt: 'hôm qua' }],
    ['ringTimeout âm', { ...incoming(), ringTimeoutMs: -1 }],
  ])('bỏ payload đổ chuông sai dạng: %s', (_name, raw) => {
    expect(parseCallIncomingPayload(raw)).toBeNull();
  });

  it('payload huỷ chuông: lý do lạ bị bỏ, handledBy chỉ nhận "self"', () => {
    expect(parseCallCancelledPayload({ callId: CALL, reason: 'bí ẩn', recipientUserIds: [BINH] })).toBeNull();
    expect(parseCallCancelledPayload({ callId: CALL, reason: 'timeout', handledBy: 'ai-do', recipientUserIds: [BINH] })).toEqual({
      callId: CALL,
      reason: 'timeout',
      recipientUserIds: [BINH],
    });
  });

  it('thời gian chuông còn lại không vượt ringTimeoutMs; quá hạn hoặc sắp hết thì 0', () => {
    expect(callRingRemainingMs({ ringTimeoutMs: 45_000, expiresAt: new Date(NOW + 40_000).toISOString() }, NOW)).toBe(40_000);
    expect(callRingRemainingMs({ ringTimeoutMs: 45_000, expiresAt: new Date(NOW + 600_000).toISOString() }, NOW)).toBe(45_000);
    expect(callRingRemainingMs({ ringTimeoutMs: 45_000, expiresAt: new Date(NOW + 1_000).toISOString() }, NOW)).toBe(0);
    expect(callRingRemainingMs({ ringTimeoutMs: 45_000, expiresAt: new Date(NOW - 5_000).toISOString() }, NOW)).toBe(0);
  });
});

describe('FcmPushDispatcher: cuộc gọi đến', () => {
  const dispatcher = (sender: FcmMulticastSender | null, enabled = true) => new FcmPushDispatcher(sender, { callPushEnabled: enabled, now: () => NOW });

  it('đổ chuông mọi thiết bị của người nhận (Android + iOS), không gửi cho người gọi, tên người gọi và nhóm tra từ DB công ty', async () => {
    const { db } = makeDb({ kind: 'group', title: 'Ban dự án' });
    const sender = okSender();
    const outcome = await dispatcher(sender).handleCallIncoming(db as never, { ...incoming(), recipientUserIds: [BINH, CHI, CALLER] });
    expect(outcome).toEqual({ sent: 3, removed: 0, failed: 0 });
    expect(sender.sendEachForMulticast).not.toHaveBeenCalled();
    const [tokens, message] = (sender.sendCallEachForMulticast as jest.Mock).mock.calls[0]!;
    expect(tokens).toEqual(['android_token_binh_0000001', 'ios_token_binh_000000000002', 'android_token_chi_0000000003']);
    expect(message.kind).toBe('incoming');
    expect(message.data).toMatchObject({ type: 'call.incoming', fromName: 'Nguyễn An', groupName: 'Ban dự án', ringTimeoutMs: '40000' });
    // Tra token chỉ với người nhận: người gọi không bao giờ có trong truy vấn.
    const tokenQuery = db.query.mock.calls.find(([sql]) => String(sql).includes('FROM core_schema.fcm_device_tokens t'))!;
    expect(tokenQuery[1]).toEqual([[BINH, CHI]]);
  });

  it('cuộc gọi THỬ (test: true): không tra tên người gọi/nhóm, hiện "Cuộc gọi thử", vẫn data-only ưu tiên cao', async () => {
    const { db } = makeDb({ kind: 'group', title: 'Không được dùng' });
    const sender = okSender();
    const outcome = await dispatcher(sender).handleCallIncoming(db as never, incoming({ test: true, recipientUserIds: [BINH] }));
    expect(outcome.sent).toBe(2);
    const [, message] = (sender.sendCallEachForMulticast as jest.Mock).mock.calls[0]!;
    expect(message.data).toMatchObject({ type: 'call.incoming', fromName: 'Cuộc gọi thử', groupName: '' });
    expect(db.query.mock.calls.some(([sql]) => String(sql).includes('SELECT full_name FROM core_schema.users'))).toBe(false);
    const built = firebaseCallMulticastMessage(['t'], message, NOW);
    expect(built.android.priority).toBe('high');
    expect('notification' in built).toBe(false);
  });

  it('cuộc KHÁCH gọi (SVN Connect): tên khách có sẵn trong gói (không tra danh bạ), mở hộp thư khách, kind=connect', async () => {
    const { db } = makeDb({ kind: 'group', title: 'Không được dùng' });
    const sender = okSender();
    const outcome = await dispatcher(sender).handleCallIncoming(db as never, incoming({ connect: { customerName: 'Chị Mai' }, recipientUserIds: [BINH] }));
    expect(outcome.sent).toBe(2);
    const [, message] = (sender.sendCallEachForMulticast as jest.Mock).mock.calls[0]!;
    expect(message.data).toMatchObject({ kind: 'connect', type: 'call.incoming', fromName: 'Chị Mai', groupName: 'Khách hàng', deepLink: `/connect/${CONV}`, webLink: `/customers?conversation=${CONV}` });
    expect(message.title).toBe('Chị Mai đang gọi');
    expect(db.query.mock.calls.some(([sql]) => String(sql).includes('SELECT full_name FROM core_schema.users') || String(sql).includes('FROM chat_schema.conversations'))).toBe(false);
    // Cuộc nội bộ không có kind.
    expect(parseCallIncomingPayload(incoming())).not.toHaveProperty('connect');
    expect(callIncomingMessage(incoming(), { fromName: 'A', groupName: '' }, 1000).data).not.toHaveProperty('kind');
  });

  it('payload không có test thì parse không thêm trường test (tương thích ngược)', () => {
    expect(parseCallIncomingPayload(incoming())).not.toHaveProperty('test');
    expect(parseCallIncomingPayload(incoming({ test: true }))).toHaveProperty('test', true);
    expect(parseCallIncomingPayload({ ...incoming(), test: 'true' })).not.toHaveProperty('test');
  });

  it('cuộc 1-1: groupName rỗng', async () => {
    const { db } = makeDb({ kind: 'direct', title: 'Tiêu đề không được dùng' });
    const sender = okSender();
    await dispatcher(sender).handleCallIncoming(db as never, incoming());
    expect((sender.sendCallEachForMulticast as jest.Mock).mock.calls[0]![1].data.groupName).toBe('');
  });

  it('quá hạn chuông thì không gửi và không chạm DB', async () => {
    const { db } = makeDb();
    const sender = okSender();
    const outcome = await dispatcher(sender).handleCallIncoming(db as never, incoming({ expiresAt: new Date(NOW - 1000).toISOString() }));
    expect(outcome).toEqual({ sent: 0, removed: 0, failed: 0 });
    expect(sender.sendCallEachForMulticast).not.toHaveBeenCalled();
    expect(db.query).not.toHaveBeenCalled();
  });

  it('cờ tắt, chưa cấu hình FCM, bộ gửi không hỗ trợ cuộc gọi: không gửi, không chạm DB', async () => {
    const { db } = makeDb();
    const sender = okSender();
    await dispatcher(sender, false).handleCallIncoming(db as never, incoming());
    await dispatcher(sender, false).handleCallCancelled(db as never, { callId: CALL, reason: 'timeout', recipientUserIds: [BINH] });
    await dispatcher(null).handleCallIncoming(db as never, incoming());
    await dispatcher({ sendEachForMulticast: jest.fn() }).handleCallIncoming(db as never, incoming());
    expect(sender.sendCallEachForMulticast).not.toHaveBeenCalled();
    expect(db.query).not.toHaveBeenCalled();
  });

  it('cờ lấy từ biến môi trường: mặc định bật, CALL_PUSH_ENABLED=false tắt', () => {
    expect(isCallPushEnabled({})).toBe(true);
    expect(isCallPushEnabled({ CALL_PUSH_ENABLED: 'false' })).toBe(false);
  });

  it('người nhận chưa đăng ký thiết bị thì không làm gì thêm', async () => {
    const { db } = makeDb({ tokens: [] });
    const sender = okSender();
    expect(await dispatcher(sender).handleCallIncoming(db as never, incoming())).toEqual({ sent: 0, removed: 0, failed: 0 });
    expect(sender.sendCallEachForMulticast).not.toHaveBeenCalled();
  });

  it('FCM lỗi (ném lỗi hoặc từ chối) không ném ra ngoài; token chết bị xoá, lỗi tạm tính lần thất bại', async () => {
    const { db, queries } = makeDb();
    const throwing: FcmMulticastSender = {
      sendEachForMulticast: jest.fn(),
      sendCallEachForMulticast: jest.fn(async () => {
        throw new Error('FCM down');
      }),
    };
    await expect(dispatcher(throwing).handleCallIncoming(db as never, incoming())).resolves.toEqual({ sent: 0, removed: 0, failed: 3 });

    const mixed: FcmMulticastSender = {
      sendEachForMulticast: jest.fn(),
      sendCallEachForMulticast: jest.fn(async () => [
        { success: true },
        { success: false, errorCode: 'messaging/registration-token-not-registered' },
        { success: false, errorCode: 'messaging/internal-error' },
      ]),
    };
    await expect(dispatcher(mixed).handleCallIncoming(db as never, incoming())).resolves.toEqual({ sent: 1, removed: 1, failed: 1 });
    expect(queries).toContainEqual({ sql: 'DELETE FROM core_schema.fcm_device_tokens WHERE id = ANY($1::uuid[])', params: [['tok-i']] });
  });

  it('DB lỗi (tra token/tên) cũng không ném ra ngoài', async () => {
    const db = { query: jest.fn(async () => { throw new Error('db down'); }) };
    await expect(dispatcher(okSender()).handleCallIncoming(db as never, incoming())).resolves.toMatchObject({ sent: 0 });
    await expect(dispatcher(okSender()).handleCallCancelled(db as never, { callId: CALL, reason: 'timeout', recipientUserIds: [BINH] })).resolves.toMatchObject({ sent: 0 });
  });

  it('huỷ chuông: gửi gói data-only huỷ cho mọi thiết bị của người còn được mời, kèm handledBy=self khi họ tự xử lý', async () => {
    const { db } = makeDb();
    const sender = okSender();
    const outcome = await dispatcher(sender).handleCallCancelled(db as never, { callId: CALL, reason: 'accepted', handledBy: 'self', recipientUserIds: [BINH] });
    expect(outcome).toEqual({ sent: 2, removed: 0, failed: 0 });
    const [tokens, message] = (sender.sendCallEachForMulticast as jest.Mock).mock.calls[0]!;
    expect(tokens).toEqual(['android_token_binh_0000001', 'ios_token_binh_000000000002']);
    expect(message.data).toEqual({ type: 'call.cancelled', callId: CALL, reason: 'accepted', handledBy: 'self' });
  });

  it('payload sai dạng bị bỏ qua êm', async () => {
    const { db } = makeDb();
    const sender = okSender();
    await dispatcher(sender).handleCallIncoming(db as never, { nonsense: true });
    await dispatcher(sender).handleCallCancelled(db as never, 'x');
    expect(sender.sendCallEachForMulticast).not.toHaveBeenCalled();
  });
});
