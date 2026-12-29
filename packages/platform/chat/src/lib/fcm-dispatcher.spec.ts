import type { CoreChatMessagePayload } from '@enterprise-platform/contracts-chat';
import type { RealtimeEventEnvelope } from '@enterprise-platform/contracts-realtime';
import { fcmConfigFromEnv, logFcmBootStatus } from './fcm-config.js';
import { FcmPushDispatcher, firebaseBadgeMulticastMessage, firebaseMulticastMessage, firebaseReadMulticastMessage, type FcmMulticastSender } from './fcm-dispatcher.js';

const RECIPIENT_1 = '11111111-1111-4111-8111-111111111111';
const RECIPIENT_2 = '33333333-3333-4333-8333-333333333333';
const ACTOR = '22222222-2222-4222-8222-222222222222';

describe('cấu hình Firebase Service Account', () => {
  it('bỏ trống biến môi trường thì trả null; có chuỗi JSON hợp lệ thì chuẩn hoá khoá bí mật', () => {
    expect(fcmConfigFromEnv({})).toBeNull();
    const raw = JSON.stringify({
      project_id: 'svn-erp',
      client_email: 'firebase-adminsdk@svn-erp.iam.gserviceaccount.com',
      private_key: '-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----\\n',
    });
    expect(fcmConfigFromEnv({ FIREBASE_SERVICE_ACCOUNT: raw })).toEqual({
      projectId: 'svn-erp',
      clientEmail: 'firebase-adminsdk@svn-erp.iam.gserviceaccount.com',
      privateKey: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n',
    });
  });

  it('báo lỗi rõ ràng khi JSON sai hoặc thiếu trường bắt buộc', () => {
    expect(() => fcmConfigFromEnv({ FIREBASE_SERVICE_ACCOUNT: '{bad' })).toThrow('JSON');
    expect(() => fcmConfigFromEnv({ FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ project_id: 'svn-erp' }) })).toThrow(
      'client_email',
    );
  });

  it('in log xác nhận khi khởi động với cấu hình hợp lệ và không làm sập tiến trình khi cấu hình lỗi', () => {
    const info = jest.fn();
    const warn = jest.fn();
    expect(logFcmBootStatus({ FIREBASE_SERVICE_ACCOUNT: '{bad' }, { info, warn })).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);

    const valid = JSON.stringify({
      project_id: 'svn-erp',
      client_email: 'firebase-adminsdk@svn-erp.iam.gserviceaccount.com',
      private_key: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----',
    });
    expect(logFcmBootStatus({ FIREBASE_SERVICE_ACCOUNT: valid }, { info, warn })).toMatchObject({ projectId: 'svn-erp' });
    expect(info).toHaveBeenCalledWith('[push] FCM push bật ✓');
  });
});

describe('FcmPushDispatcher', () => {
  const notificationEnvelope = (
    overrides: Partial<{ module: string; toastEnabled: boolean; event: 'notification.created' | 'notification.read' }> = {},
  ): RealtimeEventEnvelope => ({
    id: '10000000-0000-4000-8000-000000000001',
    event: overrides.event ?? 'notification.created',
    version: 1,
    tenantId: '10000000-0000-4000-8000-000000000002',
    userId: RECIPIENT_1,
    sequence: 5,
    occurredAt: '2026-11-12T09:00:00.000Z',
    data: {
      toastEnabled: overrides.toastEnabled ?? true,
      notification: {
        id: '10000000-0000-4000-8000-000000000099',
        module: (overrides.module ?? 'hrm') as 'hrm',
        category: 'approval',
        priority: 'actionable',
        title: 'Đơn nghỉ phép đã được duyệt',
        body: 'Đơn nghỉ phép ngày 15/11 đã được quản lý phê duyệt.',
        deepLink: '/modules/hrm#requests/req-123',
        sourceType: 'hrm_request',
        sourceId: 'req-123',
        aggregateCount: 1,
        createdAt: '2026-11-12T09:00:00.000Z',
        updatedAt: '2026-11-12T09:00:00.000Z',
        sequence: 5,
      },
    },
  });

  it('gửi multicast thông báo nghiệp vụ và tự xoá token hết hiệu lực (registration-token-not-registered)', async () => {
    const queries: Array<{ sql: string; params: unknown[] | undefined }> = [];
    const db = {
      query: jest.fn(async (sql: string, params?: unknown[]) => {
        queries.push({ sql: sql.trim(), params });
        if (sql.includes('to_regclass')) return { rows: [{ relation: 'core_schema.fcm_device_tokens' }] };
        if (sql.includes('FROM core_schema.fcm_device_tokens t')) {
          return {
            rows: [
              { id: 'tok-ok', user_id: RECIPIENT_1, token: 'valid_token_android_001', platform: 'android' },
              { id: 'tok-dead', user_id: RECIPIENT_1, token: 'dead_token_ios_000002', platform: 'ios' },
              { id: 'tok-err', user_id: RECIPIENT_1, token: 'temp_err_token_000003', platform: 'android' },
            ],
          };
        }
        return { rows: [], rowCount: 1 };
      }),
    };
    const sender: FcmMulticastSender = {
      sendEachForMulticast: jest.fn(async () => [
        { success: true },
        { success: false, errorCode: 'messaging/registration-token-not-registered' },
        { success: false, errorCode: 'messaging/internal-error' },
      ]),
    };

    const outcome = await new FcmPushDispatcher(sender).handleNotificationDelivery(db as never, notificationEnvelope());
    expect(outcome).toEqual({ sent: 1, removed: 1, failed: 1 });
    expect(sender.sendEachForMulticast).toHaveBeenCalledWith(
      ['valid_token_android_001', 'dead_token_ios_000002', 'temp_err_token_000003'],
      {
        notification: {
          title: 'Đơn nghỉ phép đã được duyệt',
          body: 'Đơn nghỉ phép ngày 15/11 đã được quản lý phê duyệt.',
        },
        data: {
          type: 'notification.created',
          notificationId: '10000000-0000-4000-8000-000000000099',
          module: 'hrm',
          category: 'approval',
          sourceType: 'hrm_request',
          targetId: 'req-123',
          deepLink: '/modules/hrm#requests/req-123',
          webLink: '/modules/hrm#requests/req-123',
        },
      },
    );
    expect(queries).toContainEqual({
      sql: 'DELETE FROM core_schema.fcm_device_tokens WHERE id = ANY($1::uuid[])',
      params: [['tok-dead']],
    });
  });

  it('mời họp trực tuyến (module chat, category meeting) VẪN đẩy FCM: bấm mở /meet/<mã>', async () => {
    const db = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('to_regclass')) return { rows: [{ relation: 'core_schema.fcm_device_tokens' }] };
        if (sql.includes('FROM core_schema.fcm_device_tokens t')) return { rows: [{ id: 'tok-ok', user_id: RECIPIENT_1, token: 'valid_token_android_001', platform: 'android' }] };
        return { rows: [], rowCount: 1 };
      }),
    };
    const sender: FcmMulticastSender = { sendEachForMulticast: jest.fn(async () => [{ success: true }]) };
    const base = notificationEnvelope({ module: 'chat' });
    const data = base.data as { toastEnabled: boolean; notification: Record<string, unknown> };
    const meeting: RealtimeEventEnvelope = {
      ...base,
      data: {
        ...data,
        notification: { ...data.notification, category: 'meeting', title: 'An mời bạn họp trực tuyến', body: 'Họp kế hoạch · 20/12/2026 09:00', deepLink: '/meet/k3m9x2tq7d4h', sourceType: 'core_chat_meeting', sourceId: 'm1:invited:1' },
      },
    };
    await expect(new FcmPushDispatcher(sender).handleNotificationDelivery(db as never, meeting)).resolves.toEqual({ sent: 1, removed: 0, failed: 0 });
    expect(sender.sendEachForMulticast).toHaveBeenCalledWith(
      ['valid_token_android_001'],
      expect.objectContaining({
        notification: { title: 'An mời bạn họp trực tuyến', body: 'Họp kế hoạch · 20/12/2026 09:00' },
        data: expect.objectContaining({ module: 'chat', category: 'meeting', deepLink: '/meet/k3m9x2tq7d4h' }),
      }),
    );
  });

  it('chuông kênh khách (module chat, category customer-chat: khách mới vào, phân công) VẪN đẩy FCM; bấm mở đúng hội thoại khách', async () => {
    const db = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('to_regclass')) return { rows: [{ relation: 'core_schema.fcm_device_tokens' }] };
        if (sql.includes('FROM core_schema.fcm_device_tokens t')) return { rows: [{ id: 'tok-ok', user_id: RECIPIENT_1, token: 'valid_token_android_001', platform: 'android' }] };
        return { rows: [], rowCount: 1 };
      }),
    };
    const sender: FcmMulticastSender = { sendEachForMulticast: jest.fn(async () => [{ success: true }]) };
    const base = notificationEnvelope({ module: 'chat' });
    const data = base.data as { toastEnabled: boolean; notification: Record<string, unknown> };
    const joined: RealtimeEventEnvelope = {
      ...base,
      data: { ...data, notification: { ...data.notification, category: 'customer-chat', title: 'Khách mới vào kênh chat', body: 'Chị Lan vừa vào kênh chat với công ty.', deepLink: '/connect/conv-9', sourceType: 'connect_customer', sourceId: 'conv-9' } },
    };
    await expect(new FcmPushDispatcher(sender).handleNotificationDelivery(db as never, joined)).resolves.toEqual({ sent: 1, removed: 0, failed: 0 });
    expect(sender.sendEachForMulticast).toHaveBeenCalledWith(
      ['valid_token_android_001'],
      expect.objectContaining({ data: expect.objectContaining({ module: 'chat', category: 'customer-chat', deepLink: '/connect/conv-9', webLink: '/customers?conversation=conv-9' }) }),
    );
  });

  it('sendToUsers: một gói dựng sẵn tới mọi điện thoại của các người nhận (tiêu đề/nội dung bị cắt gọn, giữ thẻ), dọn token hỏng; không có ai thì không gọi DB', async () => {
    const queries: string[] = [];
    const db = {
      query: jest.fn(async (sql: string) => {
        queries.push(sql.trim());
        if (sql.includes('to_regclass')) return { rows: [{ relation: 'core_schema.fcm_device_tokens' }] };
        if (sql.includes('FROM core_schema.fcm_device_tokens t')) return { rows: [{ id: 'tok-ok', user_id: RECIPIENT_1, token: 'valid_token_android_001', platform: 'android' }, { id: 'tok-dead', user_id: RECIPIENT_1, token: 'dead_token_ios_000002', platform: 'ios' }] };
        return { rows: [], rowCount: 1 };
      }),
    };
    const sender: FcmMulticastSender = { sendEachForMulticast: jest.fn(async () => [{ success: true }, { success: false, errorCode: 'messaging/registration-token-not-registered' }]) };
    const dispatcher = new FcmPushDispatcher(sender);
    const outcome = await dispatcher.sendToUsers(db as never, [RECIPIENT_1], { notification: { title: 'x'.repeat(300), body: 'Báo giá' }, data: { type: 'connect.inbox.message', conversationId: 'c1' }, tag: 'ep-chat-x:connect:c1' });
    expect(outcome).toEqual({ sent: 1, removed: 1, failed: 0 });
    const message = (sender.sendEachForMulticast as jest.Mock).mock.calls[0][1];
    expect(message.notification.title.length).toBeLessThanOrEqual(160);
    expect(message).toMatchObject({ data: { type: 'connect.inbox.message', conversationId: 'c1' }, tag: 'ep-chat-x:connect:c1' });
    expect(queries).toContain('DELETE FROM core_schema.fcm_device_tokens WHERE id = ANY($1::uuid[])');
    const idle = { query: jest.fn() };
    await expect(dispatcher.sendToUsers(idle as never, [], { notification: { title: 't', body: 'b' }, data: {} })).resolves.toEqual({ sent: 0, removed: 0, failed: 0 });
    expect(idle.query).not.toHaveBeenCalled();
  });

  it('bỏ qua khi người dùng tắt thông báo nổi (toastEnabled=false) hoặc thông báo module chat (đã gửi qua core.chat.message)', async () => {
    const db = { query: jest.fn() };
    const sender: FcmMulticastSender = { sendEachForMulticast: jest.fn() };
    const dispatcher = new FcmPushDispatcher(sender);

    await expect(dispatcher.handleNotificationDelivery(db as never, notificationEnvelope({ toastEnabled: false }))).resolves.toEqual({
      sent: 0,
      removed: 0,
      failed: 0,
    });
    await expect(dispatcher.handleNotificationDelivery(db as never, notificationEnvelope({ module: 'chat' }))).resolves.toEqual({
      sent: 0,
      removed: 0,
      failed: 0,
    });
    expect(sender.sendEachForMulticast).not.toHaveBeenCalled();
    expect(db.query).not.toHaveBeenCalled();
  });

  it('gom tin chat theo nội dung để người được nhắc tên nhận tiêu đề riêng, không gửi cho chính người gửi', async () => {
    const db = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('to_regclass')) return { rows: [{ relation: 'core_schema.fcm_device_tokens' }] };
        if (sql.includes('FROM core_schema.fcm_device_tokens t')) {
          return {
            rows: [
              { id: 'd1', user_id: RECIPIENT_1, token: 'token_recipient_1_aaaa', platform: 'android' },
              { id: 'd2', user_id: RECIPIENT_2, token: 'token_recipient_2_bbbb', platform: 'ios' },
            ],
          };
        }
        return { rows: [], rowCount: 1 };
      }),
    };
    const sender: FcmMulticastSender = {
      sendEachForMulticast: jest.fn(async (tokens) => tokens.map(() => ({ success: true }))),
    };
    const chatPayload: CoreChatMessagePayload = {
      conversationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      conversationKind: 'group',
      conversationTitle: 'Ban dự án',
      messageId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      actorUserId: ACTOR,
      actorName: 'Trần Bình',
      excerpt: 'Xem giúp mình tiến độ nhé',
      attachmentCount: 0,
      hasImage: false,
      mentionedUserIds: [RECIPIENT_2],
      recipientUserIds: [ACTOR, RECIPIENT_1, RECIPIENT_2],
    };

    const outcome = await new FcmPushDispatcher(sender).handleChatMessage(db as never, chatPayload);
    expect(outcome).toEqual({ sent: 2, removed: 0, failed: 0 });
    expect(sender.sendEachForMulticast).toHaveBeenCalledTimes(2);
    expect(sender.sendEachForMulticast).toHaveBeenCalledWith(
      ['token_recipient_2_bbbb'],
      expect.objectContaining({
        notification: { title: 'Trần Bình · Ban dự án nhắc đến bạn', body: 'Xem giúp mình tiến độ nhé' },
        tag: 'ep-chat-c:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        data: expect.objectContaining({
          tag: 'ep-chat-c:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          module: 'chat',
          targetId: chatPayload.conversationId,
          webLink: `/dashboard#chat/${chatPayload.conversationId}`,
        }),
      }),
    );
  });

  it('xoá đúng token của phiên khi logout và xoá toàn bộ token của người dùng khi khoá tài khoản', async () => {
    const session1 = '44444444-4444-4444-8444-444444444444';
    const session2 = '55555555-5555-4555-8555-555555555555';
    const calls: Array<{ sql: string; params: unknown[] | undefined }> = [];
    const db = {
      query: jest.fn(async (sql: string, params?: unknown[]) => {
        calls.push({ sql: sql.trim(), params });
        if (sql.includes('to_regclass')) return { rows: [{ relation: 'core_schema.fcm_device_tokens' }] };
        return { rows: [], rowCount: 1 };
      }),
    };
    const dispatcher = new FcmPushDispatcher(null);

    await dispatcher.handleSessionRevoked(db as never, {
      userId: RECIPIENT_1,
      sessionId: session1,
      reason: 'logout',
    });
    expect(calls.at(-1)).toEqual({
      sql: 'DELETE FROM core_schema.fcm_device_tokens WHERE user_id = $1 AND session_id = $2',
      params: [RECIPIENT_1, session1],
    });

    await dispatcher.handleSessionRevoked(db as never, {
      userId: RECIPIENT_1,
      sessionId: session2,
      reason: 'user-disabled',
    });
    expect(calls.at(-1)).toEqual({
      sql: 'DELETE FROM core_schema.fcm_device_tokens WHERE user_id = $1',
      params: [RECIPIENT_1],
    });
    // Lần gọi thứ hai trên cùng pool không hỏi lại `to_regclass` nhờ bộ nhớ đệm WeakSet.
    expect(calls.filter((call) => call.sql.includes('to_regclass'))).toHaveLength(1);
  });

  it('cắt gọn nội dung quá dài để gói tin APNs/FCM luôn dưới ngưỡng 4 KB và bỏ qua userId không phải UUID', async () => {
    const db = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('to_regclass')) return { rows: [{ relation: 'core_schema.fcm_device_tokens' }] };
        if (sql.includes('FROM core_schema.fcm_device_tokens t')) {
          return {
            rows: [{ id: 'd1', user_id: RECIPIENT_1, token: 'token_recipient_1_aaaa', platform: 'ios' }],
          };
        }
        return { rows: [], rowCount: 1 };
      }),
    };
    const sender: FcmMulticastSender = {
      sendEachForMulticast: jest.fn(async () => [{ success: true }]),
    };
    const dispatcher = new FcmPushDispatcher(sender);

    const longEnvelope = notificationEnvelope();
    const record = (longEnvelope.data as { notification: Record<string, unknown> }).notification;
    record.title = 'T'.repeat(300);
    record.body = 'B'.repeat(1200);
    record.deepLink = `/${'x'.repeat(2000)}`;

    await dispatcher.handleNotificationDelivery(db as never, longEnvelope);
    const sentMessage = (sender.sendEachForMulticast as jest.Mock).mock.calls[0][1];
    expect(sentMessage.notification.title).toHaveLength(160);
    expect(sentMessage.notification.body).toHaveLength(500);
    expect(sentMessage.data.deepLink).toHaveLength(1024);

    // Sự kiện mang userId không phải UUID không được ép kiểu `::uuid[]` làm hỏng truy vấn PostgreSQL.
    const invalidUserEnvelope = { ...notificationEnvelope(), userId: 'system-bot' };
    await expect(dispatcher.handleNotificationDelivery(db as never, invalidUserEnvelope)).resolves.toEqual({
      sent: 0,
      removed: 0,
      failed: 0,
    });
  });
});

describe('thu hồi tin: FCM thay thế cùng thẻ', () => {
  const MESSAGE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const CONVERSATION = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  it('gói gửi Firebase có android tag và apns-collapse-id khi có thẻ (thẻ quá 64 byte thì bỏ)', () => {
    const withTag = firebaseMulticastMessage(['t1'], {
      notification: { title: 'A', body: 'B' },
      data: { type: 'chat.message' },
      tag: `ep-chat:${MESSAGE}`,
    });
    expect(withTag.android.notification).toMatchObject({ tag: `ep-chat:${MESSAGE}`, channelId: 'svn_erp_high_importance_channel' });
    expect(withTag.apns.headers).toEqual({
      'apns-priority': '10',
      'apns-push-type': 'alert',
      'apns-collapse-id': `ep-chat:${MESSAGE}`,
    });
    const plain = firebaseMulticastMessage(['t1'], { notification: { title: 'A', body: 'B' }, data: {} });
    expect(plain.android.notification).not.toHaveProperty('tag');
    expect(plain.apns.headers).not.toHaveProperty('apns-collapse-id');
    const tooLong = firebaseMulticastMessage(['t1'], { notification: { title: 'A', body: 'B' }, data: {}, tag: 'x'.repeat(65) });
    expect(tooLong.apns.headers).not.toHaveProperty('apns-collapse-id');
  });

  it('chỉ gửi bản "đã thu hồi" cho người đã được chọn nhận đẩy tin gốc, cùng thẻ, không mang nội dung', async () => {
    const db = {
      query: jest.fn(async (sql: string, params?: unknown[]) => {
        if (sql.includes('to_regclass')) return { rows: [{ relation: 'core_schema.fcm_device_tokens' }] };
        if (sql.includes('FROM core_schema.fcm_device_tokens t')) {
          const wanted = (params?.[0] as string[]) ?? [];
          return {
            rows: [
              { id: 'd1', user_id: RECIPIENT_1, token: 'token_recipient_1_aaaa', platform: 'android' },
              { id: 'd2', user_id: RECIPIENT_2, token: 'token_recipient_2_bbbb', platform: 'ios' },
            ].filter((row) => wanted.includes(row.user_id)),
          };
        }
        return { rows: [], rowCount: 1 };
      }),
    };
    const sender: FcmMulticastSender = {
      sendEachForMulticast: jest.fn(async (tokens) => tokens.map(() => ({ success: true }))),
    };
    const outcome = await new FcmPushDispatcher(sender).handleChatRecall(db as never, {
      conversationId: CONVERSATION,
      messageId: MESSAGE,
      actorUserId: ACTOR,
      recipientUserIds: [RECIPIENT_1, ACTOR],
    });
    expect(outcome).toEqual({ sent: 1, removed: 0, failed: 0 });
    expect(sender.sendEachForMulticast).toHaveBeenCalledTimes(1);
    expect(sender.sendEachForMulticast).toHaveBeenCalledWith(['token_recipient_1_aaaa'], {
      notification: { title: 'Tin nhắn đã được thu hồi', body: '' },
      data: expect.objectContaining({ type: 'chat.recalled', messageId: MESSAGE, conversationId: CONVERSATION, tag: `ep-chat-c:${CONVERSATION}` }),
      tag: `ep-chat-c:${CONVERSATION}`,
    });
  });

  it('không có người nhận gốc hoặc payload hỏng thì không gửi', async () => {
    const db = { query: jest.fn() };
    const sender: FcmMulticastSender = { sendEachForMulticast: jest.fn() };
    const dispatcher = new FcmPushDispatcher(sender);
    await expect(
      dispatcher.handleChatRecall(db as never, { conversationId: CONVERSATION, messageId: MESSAGE, actorUserId: ACTOR, recipientUserIds: [] }),
    ).resolves.toEqual({ sent: 0, removed: 0, failed: 0 });
    await expect(dispatcher.handleChatRecall(db as never, { messageId: MESSAGE })).resolves.toEqual({ sent: 0, removed: 0, failed: 0 });
    expect(db.query).not.toHaveBeenCalled();
    expect(sender.sendEachForMulticast).not.toHaveBeenCalled();
  });
});

describe('FCM chat: thẻ theo cuộc, thu hồi và đồng bộ đã đọc', () => {
  const MESSAGE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const CONVERSATION = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const deviceRows = [{ id: 'd1', user_id: RECIPIENT_1, token: 'token_recipient_1_aaaa', platform: 'android' }];
  const dbOf = (newer: boolean) => ({
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes('to_regclass')) return { rows: [{ relation: 'core_schema.fcm_device_tokens' }] };
      if (sql.includes('FROM core_schema.fcm_device_tokens t')) {
        const wanted = (params?.[0] as string[]) ?? [];
        return { rows: deviceRows.filter((row) => wanted.includes(row.user_id)) };
      }
      if (sql.includes('SELECT EXISTS') && sql.includes('chat_schema.messages')) return { rows: [{ newer }] };
      return { rows: [], rowCount: 1 };
    }),
  });
  const senderOf = () =>
    ({
      sendEachForMulticast: jest.fn(async (tokens: readonly string[]) => tokens.map(() => ({ success: true }))),
      sendReadEachForMulticast: jest.fn(async (tokens: readonly string[]) => tokens.map(() => ({ success: true }))),
    }) as unknown as FcmMulticastSender & { sendEachForMulticast: jest.Mock; sendReadEachForMulticast: jest.Mock };

  it('thu hồi tin mà đã có tin mới hơn trong cuộc: KHÔNG gửi gì (không đè thông báo của tin mới)', async () => {
    const sender = senderOf();
    const outcome = await new FcmPushDispatcher(sender).handleChatRecall(dbOf(true) as never, {
      conversationId: CONVERSATION,
      messageId: MESSAGE,
      actorUserId: ACTOR,
      recipientUserIds: [RECIPIENT_1],
    });
    expect(outcome).toEqual({ sent: 0, removed: 0, failed: 0 });
    expect(sender.sendEachForMulticast).not.toHaveBeenCalled();
  });

  it('đọc cuộc ở thiết bị khác: gửi gói im lặng chat.read (cancel theo thẻ cuộc) tới thiết bị của CHÍNH người đọc', async () => {
    const sender = senderOf();
    const outcome = await new FcmPushDispatcher(sender).handleChatRead(dbOf(false) as never, { userId: RECIPIENT_1, conversationIds: [CONVERSATION] });
    expect(outcome).toEqual({ sent: 1, removed: 0, failed: 0 });
    expect(sender.sendReadEachForMulticast).toHaveBeenCalledWith(['token_recipient_1_aaaa'], {
      read: true,
      conversationId: CONVERSATION,
      tag: `ep-chat-c:${CONVERSATION}`,
    });
    expect(sender.sendEachForMulticast).not.toHaveBeenCalled();
  });

  it('chống bão: cùng (người, cuộc) đọc lại trong 10 giây chỉ gửi một gói; payload hỏng hay bộ gửi không có hàm đọc thì bỏ qua', async () => {
    const sender = senderOf();
    const dispatcher = new FcmPushDispatcher(sender);
    const db = dbOf(false) as never;
    const payload = { userId: RECIPIENT_1, conversationIds: [CONVERSATION] };
    await dispatcher.handleChatRead(db, payload, 1_000);
    expect(await dispatcher.handleChatRead(db, payload, 5_000)).toEqual({ sent: 0, removed: 0, failed: 0 });
    expect(sender.sendReadEachForMulticast).toHaveBeenCalledTimes(1);
    await dispatcher.handleChatRead(db, payload, 20_000);
    expect(sender.sendReadEachForMulticast).toHaveBeenCalledTimes(2);
    expect(await dispatcher.handleChatRead(db, { userId: '', conversationIds: [] })).toEqual({ sent: 0, removed: 0, failed: 0 });
    const noRead = { sendEachForMulticast: jest.fn() } as unknown as FcmMulticastSender;
    expect(await new FcmPushDispatcher(noRead).handleChatRead(db, payload)).toEqual({ sent: 0, removed: 0, failed: 0 });
  });

  it('đã đọc hội thoại NGOÀI chat nội bộ (khách ERP Connect): gói chat.read với thẻ của nguồn tới máy của chính người đọc; chống bão như chat nội bộ', async () => {
    const sender = senderOf();
    const dispatcher = new FcmPushDispatcher(sender);
    const db = dbOf(false) as never;
    const tag = `ep-chat-x:connect:${CONVERSATION}`;
    expect(await dispatcher.sendReadToUser(db, RECIPIENT_1, CONVERSATION, tag, 1_000)).toEqual({ sent: 1, removed: 0, failed: 0 });
    expect(sender.sendReadEachForMulticast).toHaveBeenCalledWith(['token_recipient_1_aaaa'], { read: true, conversationId: CONVERSATION, tag });
    expect(await dispatcher.sendReadToUser(db, RECIPIENT_1, CONVERSATION, tag, 3_000)).toEqual({ sent: 0, removed: 0, failed: 0 });
    expect(sender.sendReadEachForMulticast).toHaveBeenCalledTimes(1);
    expect(await dispatcher.sendReadToUser(db, '', CONVERSATION, tag)).toEqual({ sent: 0, removed: 0, failed: 0 });
  });

  it('gói chat.read: data-only (không khối notification), Android ưu tiên cao, iOS gói nền content-available, collapse theo cuộc', () => {
    const message = firebaseReadMulticastMessage(['t1'], { read: true, conversationId: CONVERSATION, tag: `ep-chat-c:${CONVERSATION}` });
    expect(message).not.toHaveProperty('notification');
    expect(message.data).toEqual({
      type: 'chat.read',
      action: 'cancel',
      module: 'chat',
      conversationId: CONVERSATION,
      targetId: CONVERSATION,
      tag: `ep-chat-c:${CONVERSATION}`,
    });
    expect(message.android).toMatchObject({ priority: 'high', collapseKey: `chat-read:${CONVERSATION}` });
    expect(message.apns.headers).toMatchObject({ 'apns-push-type': 'background', 'apns-priority': '5' });
    expect(message.apns.payload.aps).toMatchObject({ contentAvailable: true, threadId: `ep-chat-c:${CONVERSATION}` });
  });
});

describe('FCM chat công việc và trao đổi chung dự án (workspace.chat.message.created / mention.created)', () => {
  const WORK = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const THREAD = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const MESSAGE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const base = {
    messageId: MESSAGE,
    threadId: THREAD,
    entityId: WORK,
    entityType: 'work_item',
    entityLabel: 'CV003 · Thanh toán đợt 1',
    actorUserId: ACTOR,
    excerpt: 'Đã gửi số liệu',
  };

  function fixtures(deviceRows = [
    { id: 'd1', user_id: RECIPIENT_1, token: 'token_recipient_1_aaaa', platform: 'android' },
    { id: 'd2', user_id: RECIPIENT_2, token: 'token_recipient_2_bbbb', platform: 'ios' },
  ]) {
    const db = {
      query: jest.fn(async (sql: string, params?: unknown[]) => {
        if (sql.includes('to_regclass')) return { rows: [{ relation: 'core_schema.fcm_device_tokens' }] };
        if (sql.includes('FROM core_schema.fcm_device_tokens t')) {
          const wanted = (params?.[0] as string[]) ?? [];
          return { rows: deviceRows.filter((row) => wanted.includes(row.user_id)) };
        }
        if (sql.includes('full_name')) return { rows: [{ full_name: 'Trần Bình' }] };
        return { rows: [], rowCount: 1 };
      }),
    };
    const sender: FcmMulticastSender = { sendEachForMulticast: jest.fn(async (tokens) => tokens.map(() => ({ success: true }))) };
    return { db, sender, dispatcher: new FcmPushDispatcher(sender) };
  }

  it('tin mới: gửi tới mọi người nhận Workspace đã chọn (trừ người gửi), thẻ theo tin, mở thẳng #chat/work/<id> (app đọc ra workChat)', async () => {
    const { db, sender, dispatcher } = fixtures();
    const outcome = await dispatcher.handleWorkspaceChat(db as never, 'workspace.chat.message.created', {
      ...base,
      recipientUserIds: [RECIPIENT_1, RECIPIENT_2, ACTOR],
    });
    expect(outcome).toEqual({ sent: 2, removed: 0, failed: 0 });
    expect(sender.sendEachForMulticast).toHaveBeenCalledTimes(1);
    expect(sender.sendEachForMulticast).toHaveBeenCalledWith(['token_recipient_1_aaaa', 'token_recipient_2_bbbb'], {
      notification: { title: 'Trần Bình · CV003 · Thanh toán đợt 1', body: 'Đã gửi số liệu' },
      data: {
        type: 'chat.message',
        module: 'workspace',
        targetId: WORK,
        workId: WORK,
        conversationId: THREAD,
        messageId: MESSAGE,
        deepLink: `/dashboard#chat/work/${WORK}`,
        webLink: expect.stringContaining(`#chat/work/${WORK}`),
        tag: `ep-chat-w:${THREAD}`,
      },
      tag: `ep-chat-w:${THREAD}`,
    });
    // Người gửi không bao giờ được tra token.
    const lookups = db.query.mock.calls.filter(([sql]) => String(sql).includes('FROM core_schema.fcm_device_tokens t'));
    expect(lookups[0]?.[1]).toEqual([[RECIPIENT_1, RECIPIENT_2]]);
  });

  it('nhắc tên: chỉ người được nhắc nhận, tiêu đề "nhắc đến bạn"; trao đổi chung dự án ghi rõ nơi gửi', async () => {
    const { db, sender, dispatcher } = fixtures();
    const outcome = await dispatcher.handleWorkspaceChat(db as never, 'workspace.mention.created', {
      ...base,
      entityType: 'project',
      entityLabel: 'PPA',
      mentionedUserIds: [RECIPIENT_2],
    });
    expect(outcome).toEqual({ sent: 1, removed: 0, failed: 0 });
    expect(sender.sendEachForMulticast).toHaveBeenCalledWith(
      ['token_recipient_2_bbbb'],
      expect.objectContaining({ notification: { title: 'Trần Bình · Trao đổi chung · PPA nhắc đến bạn', body: 'Đã gửi số liệu' } }),
    );
  });

  it('không có người nhận (hoặc chỉ có người gửi), payload hỏng, loại sự kiện lạ, không có thiết bị: không gửi gì', async () => {
    const { db, sender, dispatcher } = fixtures([]);
    const none = { sent: 0, removed: 0, failed: 0 };
    await expect(dispatcher.handleWorkspaceChat(db as never, 'workspace.chat.message.created', { ...base, recipientUserIds: [ACTOR] })).resolves.toEqual(none);
    await expect(dispatcher.handleWorkspaceChat(db as never, 'workspace.chat.message.created', { ...base, recipientUserIds: [RECIPIENT_1] })).resolves.toEqual(none);
    await expect(dispatcher.handleWorkspaceChat(db as never, 'workspace.chat.message.created', { messageId: MESSAGE })).resolves.toEqual(none);
    await expect(dispatcher.handleWorkspaceChat(db as never, 'workspace.other', { ...base, recipientUserIds: [RECIPIENT_1] })).resolves.toEqual(none);
    expect(sender.sendEachForMulticast).not.toHaveBeenCalled();
  });

  it('tin bị xoá: gửi bản thay thế cùng thẻ của tin cho người đã có thể nhận, không mang nội dung hay tên người gửi', async () => {
    const { db, sender, dispatcher } = fixtures();
    const outcome = await dispatcher.handleWorkspaceDeleted(db as never, {
      messageId: MESSAGE,
      threadId: THREAD,
      entityId: WORK,
      actorUserId: ACTOR,
      recipientUserIds: [RECIPIENT_1, ACTOR],
    });
    expect(outcome).toEqual({ sent: 1, removed: 0, failed: 0 });
    expect(sender.sendEachForMulticast).toHaveBeenCalledWith(['token_recipient_1_aaaa'], {
      notification: { title: 'Tin nhắn đã được xoá', body: '' },
      data: expect.objectContaining({ type: 'chat.recalled', messageId: MESSAGE, workId: WORK, tag: `ep-chat-w:${THREAD}`, deepLink: `/dashboard#chat/work/${WORK}` }),
      tag: `ep-chat-w:${THREAD}`,
    });
    const none = { sent: 0, removed: 0, failed: 0 };
    await expect(dispatcher.handleWorkspaceDeleted(db as never, { messageId: MESSAGE, threadId: THREAD, actorUserId: ACTOR })).resolves.toEqual(none);
    // Thẻ theo luồng: xoá một tin cũ hơn tin mới nhất thì không thay thông báo (đang là của tin mới hơn).
    (sender.sendEachForMulticast as jest.Mock).mockClear();
    await expect(dispatcher.handleWorkspaceDeleted(db as never, { messageId: MESSAGE, threadId: THREAD, entityId: WORK, actorUserId: ACTOR, recipientUserIds: [RECIPIENT_1], latest: false })).resolves.toEqual(none);
    expect(sender.sendEachForMulticast).not.toHaveBeenCalled();
  });

  it('thông báo chuông sinh từ tin chat Workspace (trao đổi chung dự án) KHÔNG đẩy FCM lần hai; thông báo chuông khác của Workspace vẫn đẩy', async () => {
    const envelope = (sourceType: string): RealtimeEventEnvelope => ({
      id: '10000000-0000-4000-8000-000000000001',
      event: 'notification.created',
      version: 1,
      tenantId: '10000000-0000-4000-8000-000000000002',
      userId: RECIPIENT_1,
      sequence: 5,
      occurredAt: '2026-11-12T09:00:00.000Z',
      data: {
        toastEnabled: true,
        notification: {
          id: '10000000-0000-4000-8000-000000000099',
          module: 'workspace' as 'hrm',
          category: 'comment',
          priority: 'informational',
          title: 'Trao đổi chung của dự án PPA',
          body: 'Đã gửi số liệu',
          deepLink: `/dashboard#chat/work/${WORK}`,
          sourceType,
          sourceId: MESSAGE,
          aggregateCount: 1,
          createdAt: '2026-11-12T09:00:00.000Z',
          updatedAt: '2026-11-12T09:00:00.000Z',
          sequence: 5,
        },
      },
    });
    const { db, sender, dispatcher } = fixtures();
    await expect(dispatcher.handleNotificationDelivery(db as never, envelope('workspace_chat_message'))).resolves.toEqual({ sent: 0, removed: 0, failed: 0 });
    expect(sender.sendEachForMulticast).not.toHaveBeenCalled();
    await expect(dispatcher.handleNotificationDelivery(db as never, envelope('workspace_work_item'))).resolves.toEqual({ sent: 1, removed: 0, failed: 0 });
  });
});

describe('FCM chat công việc: người thấy mọi dự án (quản trị) cũng nhận', () => {
  const ADMIN = '44444444-4444-4444-8444-444444444444';
  const WORK = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const THREAD = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const MESSAGE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const created = (over: Record<string, unknown> = {}) => ({
    messageId: MESSAGE, threadId: THREAD, entityType: 'project', entityId: WORK, entityLabel: 'PPA', actorUserId: ACTOR, excerpt: 'Số liệu mới', recipientUserIds: [RECIPIENT_1], ...over,
  });
  function fixtures(admins: string[]) {
    const devices = [RECIPIENT_1, RECIPIENT_2, ADMIN, ACTOR].map((id) => ({ id: `d-${id.slice(0, 2)}`, user_id: id, token: `token_${id.slice(0, 2)}_xxxxxxxx`, platform: 'android' }));
    const db = {
      query: jest.fn(async (sql: string, params?: unknown[]) => {
        if (sql.includes('to_regclass')) return { rows: [{ relation: 'core_schema.fcm_device_tokens' }] };
        if (sql.includes('FROM core_schema.fcm_device_tokens t')) return { rows: devices.filter((row) => ((params?.[0] as string[]) ?? []).includes(row.user_id)) };
        if (sql.includes('user_permission_grants')) return { rows: admins.map((id) => ({ id })) };
        if (sql.includes('full_name')) return { rows: [{ full_name: 'Trần Bình' }] };
        return { rows: [], rowCount: 1 };
      }),
    };
    const sender: FcmMulticastSender = { sendEachForMulticast: jest.fn(async (tokens) => tokens.map(() => ({ success: true }))) };
    const tokensSent = () => (sender.sendEachForMulticast as jest.Mock).mock.calls.flatMap(([tokens]) => tokens as string[]).sort();
    return { db, sender, dispatcher: new FcmPushDispatcher(sender), tokensSent };
  }
  const tokenOf = (id: string) => `token_${id.slice(0, 2)}_xxxxxxxx`;

  it('admin không là thành viên nhận cùng thành viên; admin là thành viên không nhận đôi; người thường ngoài dự án không nhận', async () => {
    const f = fixtures([ADMIN, RECIPIENT_1]);
    const outcome = await f.dispatcher.handleWorkspaceChat(f.db as never, 'workspace.chat.message.created', created());
    expect(outcome.sent).toBe(2);
    expect(f.tokensSent()).toEqual([tokenOf(RECIPIENT_1), tokenOf(ADMIN)].sort());
    expect(f.tokensSent()).not.toContain(tokenOf(RECIPIENT_2));
  });

  it('admin đã tắt kênh không nhận; admin là người gửi không tự nhận; kênh chỉ có admin (không còn thành viên nào) vẫn gửi cho admin', async () => {
    const muted = fixtures([ADMIN]);
    await muted.dispatcher.handleWorkspaceChat(muted.db as never, 'workspace.chat.message.created', created({ mutedUserIds: [ADMIN] }));
    expect(muted.tokensSent()).toEqual([tokenOf(RECIPIENT_1)]);
    const self = fixtures([ACTOR]);
    await self.dispatcher.handleWorkspaceChat(self.db as never, 'workspace.chat.message.created', created());
    expect(self.tokensSent()).toEqual([tokenOf(RECIPIENT_1)]);
    const only = fixtures([ADMIN]);
    await only.dispatcher.handleWorkspaceChat(only.db as never, 'workspace.chat.message.created', created({ recipientUserIds: [] }));
    expect(only.tokensSent()).toEqual([tokenOf(ADMIN)]);
  });

  it('nhắc tên giữ nguyên chỉ người được nhắc (không cộng admin, không tra quản trị); tin xoá thay thông báo cả của admin', async () => {
    const f = fixtures([ADMIN]);
    await f.dispatcher.handleWorkspaceChat(f.db as never, 'workspace.mention.created', created({ mentionedUserIds: [RECIPIENT_2], recipientUserIds: undefined }));
    expect(f.tokensSent()).toEqual([tokenOf(RECIPIENT_2)]);
    expect(f.db.query.mock.calls.some(([sql]) => String(sql).includes('user_permission_grants'))).toBe(false);
    (f.sender.sendEachForMulticast as jest.Mock).mockClear();
    await f.dispatcher.handleWorkspaceDeleted(f.db as never, { messageId: MESSAGE, threadId: THREAD, entityId: WORK, actorUserId: ACTOR, recipientUserIds: [RECIPIENT_1] });
    expect(f.tokensSent()).toEqual([tokenOf(RECIPIENT_1), tokenOf(ADMIN)].sort());
  });
});



describe('số trên biểu tượng app (badge) và gói im lặng chỉ đổi số', () => {
  const A = '11111111-1111-4111-8111-111111111111';
  const B = '22222222-2222-4222-8222-222222222222';
  const C = '33333333-3333-4333-8333-333333333333';
  const CONV = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const MSG = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const devices = [
    { id: 'd1', user_id: A, token: 'token_a_aaaaaaaaaaaa', platform: 'ios' },
    { id: 'd2', user_id: B, token: 'token_b_bbbbbbbbbbbb', platform: 'ios' },
    { id: 'd3', user_id: C, token: 'token_c_cccccccccccc', platform: 'android' },
  ];
  const db = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes('to_regclass')) return { rows: [{ relation: 'core_schema.fcm_device_tokens' }] };
      if (sql.includes('FROM core_schema.fcm_device_tokens t')) {
        const wanted = (params?.[0] as string[]) ?? [];
        return { rows: devices.filter((row) => wanted.includes(row.user_id)) };
      }
      if (sql.includes('chat_schema.messages')) return { rows: [] };
      return { rows: [], rowCount: 1 };
    }),
  };
  const senderOf = () =>
    ({
      sendEachForMulticast: jest.fn(async (tokens: readonly string[]) => tokens.map(() => ({ success: true }))),
      sendBadgeEachForMulticast: jest.fn(async (tokens: readonly string[]) => tokens.map(() => ({ success: true }))),
    }) as unknown as FcmMulticastSender & { sendEachForMulticast: jest.Mock; sendBadgeEachForMulticast: jest.Mock };
  const payload = (over: Partial<CoreChatMessagePayload> = {}): CoreChatMessagePayload => ({
    conversationId: CONV, conversationKind: 'group', conversationTitle: 'Nhóm', messageId: MSG, actorUserId: '99999999-9999-4999-8999-999999999999', actorName: 'An',
    excerpt: 'Chào', attachmentCount: 0, hasImage: false, mentionedUserIds: [], recipientUserIds: [A, B], ...over,
  });

  it('gói hiển thị mang tổng chưa đọc thật của TỪNG người (iOS aps.badge, Android data.badge); chưa tính được thì như cũ (1)', async () => {
    const sender = senderOf();
    const badgeOf = jest.fn(async () => new Map([[A, 3], [B, 7]]));
    await new FcmPushDispatcher(sender, { badgeOf }).handleChatMessage(db as never, payload());
    expect(badgeOf).toHaveBeenCalledWith(db, [A, B]);
    const calls = sender.sendEachForMulticast.mock.calls.map(([tokens, message]) => [tokens, (message as { badge?: number }).badge]);
    expect(calls).toEqual([[['token_a_aaaaaaaaaaaa'], 3], [['token_b_bbbbbbbbbbbb'], 7]]);
    const built = firebaseMulticastMessage(['t'], { notification: { title: 'x', body: 'y' }, data: { type: 'chat.message' }, badge: 5 });
    expect(built.apns.payload.aps.badge).toBe(5);
    expect(built.data.badge).toBe('5');
    expect(firebaseMulticastMessage(['t'], { notification: { title: 'x', body: 'y' }, data: {} }).apns.payload.aps.badge).toBe(1);
    // badgeOf lỗi: vẫn gửi (một lượt), không số.
    const failing = senderOf();
    await new FcmPushDispatcher(failing, { badgeOf: async () => { throw new Error('db'); } }).handleChatMessage(db as never, payload());
    expect(failing.sendEachForMulticast).toHaveBeenCalledTimes(1);
    expect((failing.sendEachForMulticast.mock.calls[0][1] as { badge?: number }).badge).toBeUndefined();
  });

  it('người tắt thông báo cuộc (silentUserIds): gói im lặng CHỈ đổi số (không banner, không âm), kể cả khi không ai khác được báo', async () => {
    const sender = senderOf();
    const dispatcher = new FcmPushDispatcher(sender, { badgeOf: async () => new Map([[A, 2], [C, 4]]) });
    await dispatcher.handleChatMessage(db as never, payload({ recipientUserIds: [], silentUserIds: [C] }));
    expect(sender.sendEachForMulticast).not.toHaveBeenCalled();
    expect(sender.sendBadgeEachForMulticast).toHaveBeenCalledWith(['token_c_cccccccccccc'], { badgeOnly: true, badge: 4, conversationId: CONV, tag: `ep-chat-c:${CONV}` });
    const message = firebaseBadgeMulticastMessage(['t'], { badgeOnly: true, badge: 4, conversationId: CONV, tag: `ep-chat-c:${CONV}` });
    expect(message.apns.payload.aps).toEqual({ badge: 4 });
    expect(message.apns.headers).toMatchObject({ 'apns-push-type': 'alert', 'apns-priority': '5' });
    expect(message).not.toHaveProperty('notification');
    expect(message.data).toMatchObject({ type: 'chat.badge', badge: '4', conversationId: CONV });
    // Không nối được bộ đếm: không gửi gói chỉ đổi số.
    const plain = senderOf();
    await new FcmPushDispatcher(plain).handleChatMessage(db as never, payload({ recipientUserIds: [], silentUserIds: [C] }));
    expect(plain.sendBadgeEachForMulticast).not.toHaveBeenCalled();
  });
});
