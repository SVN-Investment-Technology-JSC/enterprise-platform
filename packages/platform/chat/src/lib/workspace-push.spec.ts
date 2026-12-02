import {
  parseWorkspaceDeletedPayload,
  parseWorkspacePushPayload,
  workspaceDeletedPushMessageFor,
  workspacePushMessageFor,
  WORKSPACE_CHAT_MESSAGE_CREATED,
  WORKSPACE_MENTION_CREATED,
} from './workspace-push-payload.js';
import { ChatPushDispatcher } from './push-dispatcher.js';

const ME = '11111111-1111-4111-8111-111111111111';
const ACTOR = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';
const WORK_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CHANNEL = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MESSAGE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const vapid = { publicKey: 'pub', privateKey: 'priv', subject: 'mailto:a@b.c' };

const created = (over: Record<string, unknown> = {}) => ({
  messageId: MESSAGE,
  threadId: CHANNEL,
  entityType: 'work_item',
  entityId: WORK_ID,
  projectId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  entityLabel: 'CV005 · Báo giá',
  recipientUserIds: [ME, ACTOR],
  actorUserId: ACTOR,
  excerpt: 'Anh xem giúp phần báo giá nhé',
  ...over,
});

describe('thông báo đẩy của chat công việc / trao đổi dự án', () => {
  it('tin mới ở chat công việc: "Người gửi · CVxxx · tên", đoạn trích, mở đúng luồng, thẻ theo tin', () => {
    const payload = parseWorkspacePushPayload(WORKSPACE_CHAT_MESSAGE_CREATED, created());
    expect(payload).not.toBeNull();
    const message = workspacePushMessageFor(payload!, 'Nguyễn Văn An');
    expect(message).toEqual({
      type: 'chat.message',
      tag: `ep-chat:${MESSAGE}`,
      title: 'Nguyễn Văn An · CV005 · Báo giá',
      body: 'Anh xem giúp phần báo giá nhé',
      conversationId: CHANNEL,
      workId: WORK_ID,
      url: `/dashboard#chat/work/${WORK_ID}`,
      icon: '/brand-icon-192.png',
    });
  });

  it('trao đổi chung của dự án có nhãn "Trao đổi chung"; nhắc tên thêm "nhắc đến bạn"; trích tối đa 100 ký tự', () => {
    const long = 'x'.repeat(250);
    const payload = parseWorkspacePushPayload(
      WORKSPACE_MENTION_CREATED,
      created({ entityType: 'project', entityLabel: 'DA-IMP-224', mentionedUserIds: [ME], recipientUserIds: undefined, excerpt: long }),
    );
    expect(payload?.mention).toBe(true);
    expect(payload?.recipientUserIds).toEqual([ME]);
    const message = workspacePushMessageFor(payload!, 'An');
    expect(message.title).toBe('An · Trao đổi chung · DA-IMP-224 nhắc đến bạn');
    expect(message.body.length).toBeLessThanOrEqual(100);
    expect(message.body.endsWith('…')).toBe(true);
  });

  it('tin chỉ có tệp: "Đã gửi tệp đính kèm"; thiếu id công việc/kênh/người gửi thì bỏ qua', () => {
    const payload = parseWorkspacePushPayload(WORKSPACE_CHAT_MESSAGE_CREATED, created({ excerpt: '' }));
    expect(workspacePushMessageFor(payload!, 'An').body).toBe('Đã gửi tệp đính kèm');
    expect(parseWorkspacePushPayload(WORKSPACE_CHAT_MESSAGE_CREATED, created({ entityId: '' }))).toBeNull();
    expect(parseWorkspacePushPayload(WORKSPACE_CHAT_MESSAGE_CREATED, created({ threadId: '' }))).toBeNull();
    expect(parseWorkspacePushPayload('core.chat.message', created())).toBeNull();
  });

  it('tin bị xoá: thông báo thay thế cùng thẻ, không mang tên người gửi hay nội dung', () => {
    const deleted = parseWorkspaceDeletedPayload({ messageId: MESSAGE, threadId: CHANNEL, entityId: WORK_ID, actorUserId: ACTOR, recipientUserIds: [ME, ACTOR] });
    const replacement = workspaceDeletedPushMessageFor(deleted!);
    expect(replacement).toMatchObject({ type: 'chat.recalled', tag: `ep-chat:${MESSAGE}`, body: '' });
    expect(JSON.stringify(replacement)).not.toMatch(/báo giá|Nguyễn/i);
  });

  const fakeDb = (subscribers: string[], fullName: string | null = 'Nguyễn Văn An') => ({
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes('FROM core_schema.web_push_subscriptions')) {
        const wanted = (params?.[0] as string[]) ?? [];
        return {
          rows: subscribers
            .filter((id) => wanted.includes(id))
            .map((id) => ({ id: `s-${id.slice(0, 2)}`, user_id: id, endpoint: `https://fcm.googleapis.com/fcm/send/${id}`, p256dh: 'p', auth: 'a' })),
        };
      }
      if (sql.includes('FROM core_schema.users')) return { rows: [{ full_name: fullName }] };
      return { rows: [], rowCount: 0 };
    }),
  });

  it('gửi cho người nhận (không gửi người gửi, người không đăng ký), topic theo kênh, tên người gửi tra từ DB', async () => {
    const send = jest.fn(async () => undefined);
    const db = fakeDb([ME, OTHER, ACTOR]);
    const outcome = await new ChatPushDispatcher({ send }, async () => vapid).handleWorkspace(db as never, WORKSPACE_CHAT_MESSAGE_CREATED, created());
    expect(outcome).toEqual({ sent: 1, removed: 0, failed: 0 });
    const [subscription, body, options] = send.mock.calls[0] as unknown as [{ endpoint: string }, string, { topic: string }];
    expect(subscription.endpoint).toContain(ME);
    expect(JSON.parse(body)).toMatchObject({ title: 'Nguyễn Văn An · CV005 · Báo giá', workId: WORK_ID });
    expect(options.topic).toBe('aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa');
  });

  it('chưa cấu hình VAPID hoặc payload thiếu thì không đụng DB; tin xoá không có người nhận thì thôi', async () => {
    const db = { query: jest.fn() };
    await expect(new ChatPushDispatcher(null).handleWorkspace(db as never, WORKSPACE_CHAT_MESSAGE_CREATED, created())).resolves.toEqual({ sent: 0, removed: 0, failed: 0 });
    await expect(
      new ChatPushDispatcher({ send: jest.fn() }).handleWorkspace(db as never, WORKSPACE_CHAT_MESSAGE_CREATED, created({ recipientUserIds: [ACTOR] })),
    ).resolves.toEqual({ sent: 0, removed: 0, failed: 0 });
    await expect(
      new ChatPushDispatcher({ send: jest.fn() }).handleWorkspaceDeleted(db as never, { messageId: MESSAGE, threadId: CHANNEL, actorUserId: ACTOR }),
    ).resolves.toEqual({ sent: 0, removed: 0, failed: 0 });
    expect(db.query).not.toHaveBeenCalled();
  });

  it('tin xoá: gửi thông báo thay thế cho người nhận đã có trong danh sách', async () => {
    const send = jest.fn(async () => undefined);
    const db = fakeDb([ME]);
    const outcome = await new ChatPushDispatcher({ send }, async () => vapid).handleWorkspaceDeleted(db as never, {
      messageId: MESSAGE,
      threadId: CHANNEL,
      entityId: WORK_ID,
      actorUserId: ACTOR,
      recipientUserIds: [ME, ACTOR],
    });
    expect(outcome.sent).toBe(1);
    const [, body] = send.mock.calls[0] as unknown as [unknown, string];
    expect(JSON.parse(body)).toMatchObject({ type: 'chat.recalled', tag: `ep-chat:${MESSAGE}` });
  });
});
