import {
  parseWorkspaceDeletedPayload,
  parseWorkspacePushPayload,
  withProjectAdmins,
  workspaceDeletedPushMessageFor,
  workspacePushMessageFor,
  WORKSPACE_CHAT_MESSAGE_CREATED,
  WORKSPACE_MENTION_CREATED,
} from './workspace-push-payload.js';
import { ChatPushDispatcher } from './push-dispatcher.js';
import { PROJECT_ADMINS_SQL, projectAdminUserIds } from './workspace-admins.js';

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
      tag: `ep-chat-w:${CHANNEL}`,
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
    expect(replacement).toMatchObject({ type: 'chat.recalled', tag: `ep-chat-w:${CHANNEL}`, body: '' });
    expect(JSON.stringify(replacement)).not.toMatch(/báo giá|Nguyễn/i);
    // Thẻ theo luồng: tin thường và tin bị xoá cùng thẻ của luồng; cờ "tin mới nhất" đọc được (sự kiện cũ không có).
    expect(workspacePushMessageFor(parseWorkspacePushPayload(WORKSPACE_CHAT_MESSAGE_CREATED, created())!, 'An').tag).toBe(`ep-chat-w:${CHANNEL}`);
    expect(parseWorkspaceDeletedPayload({ messageId: MESSAGE, threadId: CHANNEL, actorUserId: ACTOR, latest: false })?.latest).toBe(false);
    expect(deleted).not.toHaveProperty('latest');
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

  it('chưa cấu hình VAPID thì không đụng DB; chỉ có người gửi (không có quản trị) hoặc tin xoá không có người nhận thì không tra đăng ký', async () => {
    const none = { sent: 0, removed: 0, failed: 0 };
    const idle = { query: jest.fn() };
    await expect(new ChatPushDispatcher(null).handleWorkspace(idle as never, WORKSPACE_CHAT_MESSAGE_CREATED, created())).resolves.toEqual(none);
    expect(idle.query).not.toHaveBeenCalled();
    const db = fakeDb([ME]);
    await expect(
      new ChatPushDispatcher({ send: jest.fn() }).handleWorkspace(db as never, WORKSPACE_CHAT_MESSAGE_CREATED, created({ recipientUserIds: [ACTOR] })),
    ).resolves.toEqual(none);
    await expect(
      new ChatPushDispatcher({ send: jest.fn() }).handleWorkspaceDeleted(db as never, { messageId: MESSAGE, threadId: CHANNEL, actorUserId: ACTOR }),
    ).resolves.toEqual(none);
    expect(db.query.mock.calls.some(([sql]) => String(sql).includes('web_push_subscriptions'))).toBe(false);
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
    expect(JSON.parse(body)).toMatchObject({ type: 'chat.recalled', tag: `ep-chat-w:${CHANNEL}` });
  });
});

describe('người thấy mọi dự án (quản trị) nhận thông báo chat công việc và trao đổi dự án', () => {
  const ADMIN = '44444444-4444-4444-8444-444444444444';
  const parse = (over: Record<string, unknown> = {}) => parseWorkspacePushPayload(WORKSPACE_CHAT_MESSAGE_CREATED, created(over))!;

  it('withProjectAdmins: cộng quản trị không phải thành viên; không trùng thành viên; bỏ người gửi và người đã tắt kênh; nhắc tên giữ nguyên', () => {
    const payload = parse({ recipientUserIds: [ME], mutedUserIds: [OTHER] });
    expect(withProjectAdmins(payload, [ADMIN, ME, ACTOR, OTHER]).recipientUserIds).toEqual([ME, ADMIN]);
    expect(withProjectAdmins(payload, []).recipientUserIds).toEqual([ME]);
    expect(withProjectAdmins(payload, [ME]).recipientUserIds).toEqual([ME]);
    const mention = parseWorkspacePushPayload(WORKSPACE_MENTION_CREATED, created({ mentionedUserIds: [OTHER] }))!;
    expect(withProjectAdmins(mention, [ADMIN]).recipientUserIds).toEqual([OTHER]);
    // Sự kiện cũ không có `mutedUserIds`: coi như không ai tắt.
    expect(parse().mutedUserIds).toEqual([]);
    expect(withProjectAdmins(parse({ recipientUserIds: [] }), [ADMIN.toUpperCase()]).recipientUserIds).toEqual([ADMIN]);
  });

  it('truy vấn quản trị: tenant-admin hoặc quyền workspace.project.admin, chỉ người đang hoạt động; đệm 60 giây theo công ty; lỗi thì rỗng và không đệm', async () => {
    const query = jest.fn(async () => ({ rows: [{ id: ADMIN.toUpperCase() }] }));
    const db = { query };
    expect(await projectAdminUserIds(db as never, 1_000)).toEqual([ADMIN]);
    expect(await projectAdminUserIds(db as never, 30_000)).toEqual([ADMIN]);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(PROJECT_ADMINS_SQL, ['workspace.project.admin']);
    expect(PROJECT_ADMINS_SQL).toMatch(/tenant-admin/);
    expect(PROJECT_ADMINS_SQL).toMatch(/is_active = true/);
    await projectAdminUserIds(db as never, 62_000);
    expect(query).toHaveBeenCalledTimes(2);
    const broken = { query: jest.fn().mockRejectedValueOnce(new Error('thiếu bảng')).mockResolvedValue({ rows: [{ id: ADMIN }] }) };
    expect(await projectAdminUserIds(broken as never, 1_000)).toEqual([]);
    expect(await projectAdminUserIds(broken as never, 1_001)).toEqual([ADMIN]);
  });

  function db(subscribers: string[], admins: string[]) {
    return {
      query: jest.fn(async (sql: string, params?: unknown[]) => {
        if (sql.includes('FROM core_schema.web_push_subscriptions')) {
          const wanted = (params?.[0] as string[]) ?? [];
          return { rows: subscribers.filter((id) => wanted.includes(id)).map((id) => ({ id: `s-${id}`, user_id: id, endpoint: `https://fcm.googleapis.com/fcm/send/${id}`, p256dh: 'p', auth: 'a' })) };
        }
        if (sql.includes('user_permission_grants')) return { rows: admins.map((id) => ({ id })) };
        if (sql.includes('full_name')) return { rows: [{ full_name: 'Nguyễn Văn An' }] };
        return { rows: [], rowCount: 0 };
      }),
    };
  }
  const endpointsOf = (send: jest.Mock) => (send.mock.calls as unknown as [{ endpoint: string }][]).map(([subscription]) => subscription.endpoint.split('/').pop()).sort();

  it('Web Push: admin không là thành viên nhận; admin là thành viên không nhận đôi; admin đã tắt kênh không nhận; người thường ngoài dự án không nhận', async () => {
    const send = jest.fn(async () => undefined);
    const all = [ME, ADMIN, OTHER, ACTOR];
    const dispatcher = new ChatPushDispatcher({ send }, async () => vapid);
    // ME = thành viên và cũng là admin; ADMIN = admin ngoài dự án; OTHER = người thường ngoài dự án.
    await dispatcher.handleWorkspace(db(all, [ADMIN, ME]) as never, WORKSPACE_CHAT_MESSAGE_CREATED, created({ recipientUserIds: [ME] }));
    expect(endpointsOf(send)).toEqual([ME, ADMIN].sort());
    send.mockClear();
    // Admin đã tắt kênh: không nhận.
    await dispatcher.handleWorkspace(db(all, [ADMIN]) as never, WORKSPACE_CHAT_MESSAGE_CREATED, created({ recipientUserIds: [ME], mutedUserIds: [ADMIN] }));
    expect(endpointsOf(send)).toEqual([ME]);
    send.mockClear();
    // Tin của chính admin: không tự báo mình.
    await dispatcher.handleWorkspace(db(all, [ACTOR]) as never, WORKSPACE_CHAT_MESSAGE_CREATED, created({ recipientUserIds: [ME] }));
    expect(endpointsOf(send)).toEqual([ME]);
    send.mockClear();
    // Nhắc tên: chỉ người được nhắc, admin không được cộng.
    await dispatcher.handleWorkspace(db(all, [ADMIN]) as never, WORKSPACE_MENTION_CREATED, created({ mentionedUserIds: [OTHER] }));
    expect(endpointsOf(send)).toEqual([OTHER]);
    send.mockClear();
    // Không có thành viên nào nhận (ví dụ @all: thành viên đã có thông báo nhắc tên) mà vẫn có admin: admin vẫn được báo.
    await dispatcher.handleWorkspace(db(all, [ADMIN]) as never, WORKSPACE_CHAT_MESSAGE_CREATED, created({ recipientUserIds: [] }));
    expect(endpointsOf(send)).toEqual([ADMIN]);
  });

  it('Web Push: tin bị xoá cũng thay thông báo cho admin đã được báo tin gốc', async () => {
    const send = jest.fn(async () => undefined);
    await new ChatPushDispatcher({ send }, async () => vapid).handleWorkspaceDeleted(db([ME, ADMIN], [ADMIN]) as never, {
      messageId: MESSAGE,
      threadId: CHANNEL,
      entityId: WORK_ID,
      actorUserId: ACTOR,
      recipientUserIds: [ME],
    });
    expect(endpointsOf(send)).toEqual([ME, ADMIN].sort());
  });
});
