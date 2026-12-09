import type { CoreChatMessagePayload } from '@enterprise-platform/contracts-chat';
import type { RealtimeEventEnvelope } from '@enterprise-platform/contracts-realtime';
import { fcmConfigFromEnv, logFcmBootStatus } from './fcm-config.js';
import { FcmPushDispatcher, firebaseMulticastMessage, firebaseReadMulticastMessage, type FcmMulticastSender } from './fcm-dispatcher.js';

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
