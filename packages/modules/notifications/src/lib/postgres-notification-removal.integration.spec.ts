import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import { notificationDeepLink } from '@enterprise-platform/contracts-realtime';
import { Pool } from 'pg';
import { DEFAULT_NOTIFICATION_POLICIES, DEFAULT_NOTIFICATION_WITHDRAWALS } from './notification-catalog.js';
import { LEGACY_CHAT_NOTIFICATION_POLICIES } from './legacy-chat-notification-policies.test-support.js';
import { NotificationPolicyRegistry, NotificationWithdrawalRegistry } from './notification-policy.js';
import { PostgresNotificationStore } from './postgres-notification-store.js';

const integration = process.env.NOTIFICATIONS_TEST_ADMIN_URL ? describe : describe.skip;

/**
 * Tin bị XOÁ/THU HỒI thì mọi thông báo đã phát vì tin đó cũng biến mất (chat lõi, trao đổi công việc/dự án của Workspace, trao đổi
 * của hồ sơ Quy trình), số chưa đọc giảm đúng, và nhắc hẹn chat tạo được thông báo mở đúng hội thoại. Đi đúng đường của
 * notification-worker: chính sách trong catalog dựng thông báo, luật rút trong catalog gỡ nó.
 */
integration('Xoá thông báo khi tin nguồn bị xoá/thu hồi (PostgreSQL)', () => {
  const databaseName = `notification_test_${randomUUID().replace(/-/g, '')}`;
  const tenantId = randomUUID();
  const users = { an: randomUUID(), binh: randomUUID(), chi: randomUUID(), dung: randomUUID(), em: randomUUID() };
  const policies = new NotificationPolicyRegistry([
    // Chính sách chat cũ (fixture) thay thế bản có điều kiện của danh mục cho các loại sự kiện trùng.
    ...DEFAULT_NOTIFICATION_POLICIES.filter((policy) => !LEGACY_CHAT_NOTIFICATION_POLICIES.some((legacy) => legacy.eventType === policy.eventType)),
    ...LEGACY_CHAT_NOTIFICATION_POLICIES,
  ]);
  const withdrawals = new NotificationWithdrawalRegistry(DEFAULT_NOTIFICATION_WITHDRAWALS);
  let admin: Pool;
  let pool: Pool;
  let store: PostgresNotificationStore;

  beforeAll(async () => {
    const adminUrl = new URL(process.env.NOTIFICATIONS_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(adminUrl.hostname)) throw new Error('Use a local disposable PostgreSQL server');
    admin = new Pool({ connectionString: adminUrl.toString(), max: 1 });
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    adminUrl.pathname = `/${databaseName}`;
    pool = new Pool({ connectionString: adminUrl.toString() });
    const root = resolve(__dirname, '../../../../..');
    for (const path of ['migrations/tenant/core/0001-core-schema.sql', 'migrations/tenant/core/0008-notifications.sql']) {
      await pool.query(await readFile(resolve(root, path), 'utf8'));
    }
    for (const [key, id] of Object.entries(users)) {
      await pool.query(
        `INSERT INTO core_schema.users (id, username, full_name, email, password_hash) VALUES ($1, $2, $2, $3, 'test')`,
        [id, key, `${key}@test.local`],
      );
    }
    store = new PostgresNotificationStore(pool);
  });

  afterAll(async () => {
    await pool?.end();
    if (!/^notification_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Unsafe test database name');
    await admin?.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.end();
  });

  const envelope = (type: string, payload: Record<string, unknown>, occurredAt = new Date()): IntegrationEventEnvelope => ({
    id: randomUUID(),
    type,
    version: 1,
    occurredAt: occurredAt.toISOString(),
    tenantId,
    source: 'test',
    correlationId: randomUUID(),
    payload,
  });

  /** Như NotificationProcessor.handle(): dựng thông báo từ chính sách thật rồi lưu cho từng người nhận. */
  async function deliver(event: IntegrationEventEnvelope): Promise<void> {
    const resolved = await policies.resolve(event, { usersWithPermission: async () => [], activeUsers: async (ids) => ids });
    if (!resolved) throw new Error(`${event.type} has no policy`);
    for (const userId of resolved.recipients) {
      await store.process(
        {
          id: event.id,
          tenantId,
          userId,
          type: event.type,
          version: event.version,
          occurredAt: event.occurredAt,
          sourceType: resolved.template.sourceType,
          sourceId: resolved.template.sourceId,
          title: resolved.template.title,
          body: resolved.template.body,
          ...(resolved.template.deepLink ? { deepLink: resolved.template.deepLink } : {}),
          data: { eventType: event.type, correlationId: event.correlationId, ...(resolved.template.data ?? {}) },
        },
        {
          module: resolved.policy.module,
          category: resolved.policy.category,
          priority: resolved.policy.priority,
          feedEnabled: true,
          toastEnabled: true,
          ...(resolved.aggregationKey ? { aggregationKey: resolved.aggregationKey } : {}),
          ...(resolved.aggregationWindowMinutes ? { aggregationWindowMinutes: resolved.aggregationWindowMinutes } : {}),
        },
      );
    }
  }

  /** Như NotificationProcessor.withdraw(): luật rút trong catalog áp vào store. */
  function removeBy(eventType: string, payload: Record<string, unknown>) {
    const rule = withdrawals.find(eventType, 1);
    if (!rule) throw new Error(`${eventType} has no withdrawal rule`);
    const messageId = rule.messageId(payload);
    if (!messageId) throw new Error('payload has no message id');
    return store.withdrawByMessage(tenantId, {
      module: rule.module,
      sourceType: rule.sourceType,
      messageId,
      title: rule.title,
      body: rule.body,
      ...(rule.remove ? { remove: true } : {}),
    });
  }

  const notificationsOf = async (userId: string) =>
    (
      await pool.query<{ id: string; title: string; body: string; data: Record<string, unknown>; read_at: Date | null; aggregate_count: number }>(
        `SELECT id, title, body, data, read_at, aggregate_count FROM notification_schema.notifications WHERE user_id = $1 ORDER BY created_at, id`,
        [userId],
      )
    ).rows;

  const eventNamesOf = async (userId: string) =>
    (await pool.query<{ event_name: string }>(`SELECT event_name FROM notification_schema.notification_events WHERE user_id = $1 ORDER BY sequence`, [userId])).rows.map(
      (row) => row.event_name,
    );

  const everyStoredText = async () =>
    JSON.stringify([
      (await pool.query(`SELECT title, body, data FROM notification_schema.notifications`)).rows,
      (await pool.query(`SELECT payload FROM notification_schema.notification_events`)).rows,
    ]);

  const chatMention = (input: { messageId: string; conversationId: string; mentioned: readonly string[]; excerpt: string; at?: Date }) =>
    envelope(
      'core.chat.mention',
      {
        mentionId: randomUUID(),
        conversationId: input.conversationId,
        messageId: input.messageId,
        mentionedUserIds: input.mentioned,
        actorUserId: users.an,
        actorName: 'Nguyễn Văn An',
        conversationTitle: 'Dự án web',
        excerpt: input.excerpt,
        deepLink: `/chat/${input.conversationId}`,
      },
      input.at,
    );

  it('chat lõi: thu hồi tin có nhắc tên thì thông báo biến khỏi danh sách, số chưa đọc giảm, không còn chữ của tin ở sự kiện nào; gọi lại không đổi gì', async () => {
    const conversationId = randomUUID();
    const message = randomUUID();
    await deliver(chatMention({ messageId: message, conversationId, mentioned: [users.binh], excerpt: '@Bình bí mật số một' }));
    await deliver(chatMention({ messageId: randomUUID(), conversationId: randomUUID(), mentioned: [users.binh], excerpt: '@Bình tin khác ở cuộc khác' }));
    expect(await notificationsOf(users.binh)).toHaveLength(2);
    expect(await store.summary(users.binh)).toMatchObject({ unreadCount: 2 });

    const outcome = await removeBy('core.chat.message.recalled', { messageId: message });
    expect(outcome).toMatchObject({ removed: 1, withdrawn: 0, users: 1 });

    const rows = await notificationsOf(users.binh);
    expect(rows.map((row) => row.body)).toEqual(['@Bình tin khác ở cuộc khác']);
    expect(await store.summary(users.binh)).toMatchObject({ unreadCount: 1 });
    expect(await everyStoredText()).not.toContain('bí mật số một');
    // Sự kiện tổng hợp cuối cùng mang số chưa đọc mới: chuông tải lại danh sách khi nhận nó.
    expect((await eventNamesOf(users.binh)).at(-1)).toBe('notification.summary-updated');
    const summary = await store.summary(users.binh);
    const last = (
      await pool.query<{ payload: { summary: { unreadCount: number; lastSequence: number } } }>(
        `SELECT payload FROM notification_schema.notification_events WHERE user_id = $1 ORDER BY sequence DESC LIMIT 1`,
        [users.binh],
      )
    ).rows[0].payload;
    expect(last.summary).toEqual({ unreadCount: 1, lastSequence: summary.lastSequence });

    // Giao lại sự kiện: không đổi gì, không phát thêm.
    await expect(removeBy('core.chat.message.recalled', { messageId: message })).resolves.toMatchObject({ removed: 0, users: 0 });
    expect(await store.summary(users.binh)).toEqual(summary);
  });

  it('thông báo đã đọc bị xoá thì số chưa đọc giữ nguyên', async () => {
    const message = randomUUID();
    await deliver(chatMention({ messageId: message, conversationId: randomUUID(), mentioned: [users.chi], excerpt: '@Chi đã đọc rồi' }));
    await deliver(chatMention({ messageId: randomUUID(), conversationId: randomUUID(), mentioned: [users.chi], excerpt: '@Chi chưa đọc' }));
    const [read] = await notificationsOf(users.chi);
    await store.setRead(tenantId, users.chi, read.id, true);
    expect(await store.summary(users.chi)).toMatchObject({ unreadCount: 1 });

    await expect(removeBy('core.chat.message.recalled', { messageId: message })).resolves.toMatchObject({ removed: 1, users: 1 });
    expect((await notificationsOf(users.chi)).map((row) => row.body)).toEqual(['@Chi chưa đọc']);
    expect(await store.summary(users.chi)).toMatchObject({ unreadCount: 1 });
  });

  it('thông báo gộp nhiều tin: xoá tin đang hiện thì còn chữ trung tính (chưa đọc giữ nguyên), xoá nốt tin còn lại thì biến mất', async () => {
    const conversationId = randomUUID();
    const older = randomUUID();
    const newer = randomUUID();
    const start = new Date();
    await deliver(chatMention({ messageId: older, conversationId, mentioned: [users.dung], excerpt: 'Chữ tin cũ', at: start }));
    await deliver(chatMention({ messageId: newer, conversationId, mentioned: [users.dung], excerpt: 'Chữ tin mới nhất', at: new Date(start.getTime() + 60_000) }));
    const [grouped] = await notificationsOf(users.dung);
    expect(grouped).toMatchObject({ aggregate_count: 2, body: 'Chữ tin mới nhất' });

    // Xoá tin cũ (không phải tin đang hiện): nội dung hiện không đổi, nhưng chữ của tin cũ không còn trong sự kiện cũ.
    await removeBy('core.chat.message.recalled', { messageId: older });
    const afterOlder = (await notificationsOf(users.dung))[0];
    expect(afterOlder).toMatchObject({ id: grouped.id, body: 'Chữ tin mới nhất', read_at: null });
    expect(afterOlder.data.messageIds).toEqual([newer]);
    expect(await everyStoredText()).not.toContain('Chữ tin cũ');
    expect(await store.summary(users.dung)).toMatchObject({ unreadCount: 1 });

    // Xoá nốt tin đang hiện: không còn tin nào, thông báo biến mất.
    await expect(removeBy('core.chat.message.recalled', { messageId: newer })).resolves.toMatchObject({ removed: 1, users: 1 });
    expect(await notificationsOf(users.dung)).toEqual([]);
    expect(await store.summary(users.dung)).toMatchObject({ unreadCount: 0 });
    expect(await everyStoredText()).not.toContain('Chữ tin mới nhất');
  });

  it('thông báo gộp: xoá tin đang hiện khi còn tin khác thì lùi về chữ trung tính, vẫn chưa đọc, đếm đúng', async () => {
    const conversationId = randomUUID();
    const first = randomUUID();
    const second = randomUUID();
    const start = new Date();
    await deliver(chatMention({ messageId: first, conversationId, mentioned: [users.em], excerpt: 'Tin đầu', at: start }));
    await deliver(chatMention({ messageId: second, conversationId, mentioned: [users.em], excerpt: 'Tin sau bị xoá', at: new Date(start.getTime() + 60_000) }));

    await expect(removeBy('core.chat.message.recalled', { messageId: second })).resolves.toMatchObject({ removed: 0, withdrawn: 1, users: 1 });
    const [row] = await notificationsOf(users.em);
    expect(row).toMatchObject({
      title: 'Bạn được nhắc đến trong chat nội bộ',
      body: 'Có tin nhắn nhắc đến bạn.',
      read_at: null,
    });
    expect(row.data).toMatchObject({ messageId: first, messageIds: [first] });
    expect(row.data).not.toHaveProperty('excerpt');
    expect(await store.summary(users.em)).toMatchObject({ unreadCount: 1 });
    expect(await everyStoredText()).not.toContain('Tin sau bị xoá');
  });

  it('xoá tin KHÔNG tạo thông báo mới: không đổi đã/chưa đọc, thời điểm tạo, không có sự kiện "created", sự kiện cập nhật tắt toast', async () => {
    // Bắt đầu từ bảng trống để mỗi người chỉ có đúng một thông báo gộp (các test trước để lại dữ liệu).
    await pool.query('DELETE FROM notification_schema.notification_events');
    await pool.query('DELETE FROM notification_schema.notifications');
    await pool.query('UPDATE notification_schema.user_state SET unread_count = 0');
    const conversationId = randomUUID();
    const first = randomUUID();
    const second = randomUUID();
    const start = new Date(Date.now() - 3_600_000);
    await deliver(chatMention({ messageId: first, conversationId, mentioned: [users.dung, users.chi], excerpt: 'Tin đầu', at: start }));
    await deliver(chatMention({ messageId: second, conversationId, mentioned: [users.dung, users.chi], excerpt: 'Tin sau', at: new Date(start.getTime() + 60_000) }));
    // `dung` đã đọc thông báo gộp; `chi` chưa đọc.
    const [dungRow] = await notificationsOf(users.dung);
    await store.setRead(tenantId, users.dung, dungRow.id, true);
    const stamp = async (userId: string) =>
      (await pool.query<{ created_at: Date; read_at: Date | null }>(
        'SELECT created_at, read_at FROM notification_schema.notifications WHERE user_id = $1', [userId],
      )).rows[0];
    const before = { dung: await stamp(users.dung), chi: await stamp(users.chi) };
    const lastEvent = async (userId: string) =>
      Number((await pool.query<{ s: string }>('SELECT max(sequence) s FROM notification_schema.notification_events WHERE user_id = $1', [userId])).rows[0].s);
    const seqBefore = { dung: await lastEvent(users.dung), chi: await lastEvent(users.chi) };

    await removeBy('core.chat.message.recalled', { messageId: second });

    const after = { dung: await stamp(users.dung), chi: await stamp(users.chi) };
    // Đã đọc vẫn đã đọc; chưa đọc vẫn chưa đọc; thời điểm tạo (thứ tự trong chuông) không đổi.
    expect(after.dung.read_at).not.toBeNull();
    expect(after.dung.read_at?.getTime()).toBe(before.dung.read_at?.getTime());
    expect(after.chi.read_at).toBeNull();
    expect(after.dung.created_at.getTime()).toBe(before.dung.created_at.getTime());
    expect(after.chi.created_at.getTime()).toBe(before.chi.created_at.getTime());
    // Các sự kiện phát ra sau khi xoá chỉ là cập nhật/tóm tắt, không có "created", và cập nhật không bật toast.
    for (const [userId, seq] of [[users.dung, seqBefore.dung], [users.chi, seqBefore.chi]] as const) {
      const events = await pool.query<{ event_name: string; payload: { toastEnabled?: boolean } }>(
        'SELECT event_name, payload FROM notification_schema.notification_events WHERE user_id = $1 AND sequence > $2 ORDER BY sequence',
        [userId, seq],
      );
      expect(events.rows.map((row) => row.event_name)).not.toContain('notification.created');
      for (const row of events.rows.filter((item) => item.event_name === 'notification.updated')) {
        expect(row.payload.toastEnabled).toBe(false);
      }
    }
    expect(await store.summary(users.dung)).toMatchObject({ unreadCount: 0 });
    expect(await store.summary(users.chi)).toMatchObject({ unreadCount: 1 });
  });

  it('Workspace: xoá tin thì thông báo "được nhắc" và "có tin mới" của tin đó biến mất, không đụng thông báo của tin khác', async () => {
    const thread = randomUUID();
    const mentioned = randomUUID();
    const plain = randomUUID();
    const unrelated = randomUUID();
    const base = { threadId: thread, actorUserId: users.an, sourceType: 'workspace_chat_message' };
    // Sự kiện nhắc tên bản cũ chỉ có mentionId (= id tin): vẫn phải gắn được với tin.
    await deliver(
      envelope('workspace.mention.created', { ...base, mentionId: mentioned, mentionedUserIds: [users.binh], excerpt: 'Chữ nhắc tên Workspace', deepLink: `/workspace/chat/${thread}?message=${mentioned}` }),
    );
    await deliver(
      envelope('workspace.chat.message.created', {
        ...base,
        messageId: plain,
        entityType: 'work_item',
        entityId: randomUUID(),
        projectId: randomUUID(),
        entityLabel: 'CV003 · Thanh toán',
        recipientUserIds: [users.chi],
        excerpt: 'Chữ tin mới Workspace',
        deepLink: `/workspace/chat/${thread}?message=${plain}`,
      }),
    );
    await deliver(
      envelope('workspace.chat.message.created', {
        ...base,
        threadId: randomUUID(),
        messageId: unrelated,
        entityType: 'work_item',
        entityId: randomUUID(),
        projectId: randomUUID(),
        recipientUserIds: [users.chi],
        excerpt: 'Tin ở luồng khác',
        deepLink: `/workspace/chat/${unrelated}`,
      }),
    );
    expect((await notificationsOf(users.binh)).find((row) => row.data.messageId === mentioned)?.data).toMatchObject({
      messageId: mentioned,
      messageIds: [mentioned],
    });
    const chiUnread = (await store.summary(users.chi)).unreadCount;
    const binhUnread = (await store.summary(users.binh)).unreadCount;

    await expect(removeBy('workspace.chat-message.deleted', { messageId: mentioned, threadId: thread })).resolves.toMatchObject({ removed: 1, users: 1 });
    await expect(removeBy('workspace.chat-message.deleted', { messageId: plain, threadId: thread })).resolves.toMatchObject({ removed: 1, users: 1 });

    expect((await notificationsOf(users.binh)).some((row) => row.data.messageId === mentioned)).toBe(false);
    expect((await notificationsOf(users.chi)).some((row) => row.body === 'Tin ở luồng khác')).toBe(true);
    expect((await notificationsOf(users.chi)).some((row) => row.data.messageId === plain)).toBe(false);
    expect((await store.summary(users.binh)).unreadCount).toBe(binhUnread - 1);
    expect((await store.summary(users.chi)).unreadCount).toBe(chiUnread - 1);
    const text = await everyStoredText();
    expect(text).not.toContain('Chữ nhắc tên Workspace');
    expect(text).not.toContain('Chữ tin mới Workspace');
  });

  it('Workspace: nhiều tin liên tiếp gộp một thông báo; xoá tin mới nhất thì còn chữ trung tính, xoá hết thì biến mất', async () => {
    const thread = randomUUID();
    const first = randomUUID();
    const second = randomUUID();
    const start = new Date();
    const notice = (messageId: string, excerpt: string, at: Date) =>
      envelope(
        'workspace.chat.message.created',
        {
          messageId,
          threadId: thread,
          entityType: 'work_item',
          entityId: randomUUID(),
          projectId: randomUUID(),
          recipientUserIds: [users.dung],
          actorUserId: users.an,
          excerpt,
          deepLink: `/workspace/chat/${thread}?message=${messageId}`,
          sourceType: 'workspace_chat_message',
        },
        at,
      );
    const before = (await notificationsOf(users.dung)).length;
    await deliver(notice(first, 'Gộp một', start));
    await deliver(notice(second, 'Gộp hai bị xoá', new Date(start.getTime() + 60_000)));
    const grouped = (await notificationsOf(users.dung)).slice(before);
    expect(grouped).toHaveLength(1);
    expect(grouped[0]).toMatchObject({ aggregate_count: 2, body: 'Gộp hai bị xoá' });

    await removeBy('workspace.chat-message.deleted', { messageId: second });
    const [kept] = (await notificationsOf(users.dung)).slice(before);
    expect(kept).toMatchObject({ id: grouped[0].id, body: 'Có tin nhắn trong một trao đổi.', read_at: null });
    expect(await everyStoredText()).not.toContain('Gộp hai bị xoá');

    await removeBy('workspace.chat-message.deleted', { messageId: first });
    expect((await notificationsOf(users.dung)).slice(before)).toEqual([]);
  });

  it('Quy trình: xoá trao đổi thì thông báo "được nhắc" của trao đổi đó biến mất', async () => {
    const comment = randomUUID();
    const instance = randomUUID();
    await deliver(
      envelope('procedure.mention.created', {
        mentionId: comment,
        threadId: instance,
        instanceId: instance,
        mentionedUserIds: [users.chi],
        actorUserId: users.an,
        excerpt: 'Chữ trao đổi quy trình bí mật',
        deepLink: `/procedures/instances/${instance}`,
        sourceType: 'procedure_comment',
      }),
    );
    const before = await notificationsOf(users.chi);
    const target = before.find((row) => row.body.includes('quy trình bí mật'));
    expect(target?.data).toMatchObject({ messageId: comment });
    const unread = (await store.summary(users.chi)).unreadCount;

    await expect(removeBy('procedure.comment.deleted', { commentId: comment, instanceId: instance })).resolves.toMatchObject({ removed: 1, users: 1 });
    expect((await notificationsOf(users.chi)).some((row) => row.id === target?.id)).toBe(false);
    expect((await store.summary(users.chi)).unreadCount).toBe(unread - 1);
    expect(await everyStoredText()).not.toContain('quy trình bí mật');
  });

  it('nhắc hẹn chat đến giờ: tạo thông báo cho đúng người nhận, mở đúng hội thoại, mỗi lần nhắc một thông báo riêng', async () => {
    const reminderId = randomUUID();
    const conversationId = randomUUID();
    const messageId = randomUUID();
    // Đúng hình dạng `CoreChatReminderDuePayload` mà `sweepChatReminders` ghi vào outbox (xem chat-reminder-sweep.ts).
    const due = (scheduledFor: string) =>
      envelope('core.chat.reminder.due', {
        reminderId,
        conversationId,
        messageId,
        title: 'Họp giao ban 9h',
        scheduledFor,
        repeat: 'DAILY',
        actorUserId: users.an,
        actorName: 'Nguyễn Văn An',
        conversationTitle: 'Nhóm điều hành',
        recipientUserIds: [users.an, users.binh],
        deepLink: `/chat/${conversationId}?message=${messageId}`,
      });
    await deliver(due('2026-12-03T02:00:00.000Z'));

    for (const userId of [users.an, users.binh]) {
      const [row] = (await notificationsOf(userId)).filter((item) => item.title.startsWith('Nhắc hẹn'));
      expect(row).toBeDefined();
      expect(row.title).toBe('Nhắc hẹn: Họp giao ban 9h');
      expect(row.body).toBe('Nguyễn Văn An đặt nhắc hẹn trong "Nhóm điều hành".');
      expect(row.data).toMatchObject({ reminderId, conversationId });
      expect(row.read_at).toBeNull();
    }
    // Người tạo cũng nhận (không đặt actorField).
    expect((await store.summary(users.an)).unreadCount).toBeGreaterThanOrEqual(1);
    const stored = (
      await pool.query<{ module: string; category: string; priority: string; deep_link: string }>(
        `SELECT module, category, priority, deep_link FROM notification_schema.notifications WHERE user_id = $1 AND source_type = 'core_chat_reminder'`,
        [users.binh],
      )
    ).rows[0];
    expect(stored).toMatchObject({ module: 'chat', category: 'chat-reminder', priority: 'actionable' });
    // Bấm vào thông báo: đường dẫn được chuông đổi thành địa chỉ mở khung chat đúng cuộc.
    expect(notificationDeepLink(stored.deep_link)).toBe(`/dashboard#chat/${conversationId}`);

    // Lần lặp kế (giờ khác) là thông báo riêng, không gộp vào lần trước.
    const next = due('2026-12-04T02:00:00.000Z');
    await deliver(next);
    expect((await notificationsOf(users.binh)).filter((item) => item.title.startsWith('Nhắc hẹn'))).toHaveLength(2);
    // Broker giao lại đúng sự kiện đó (cùng id): không thêm thông báo.
    await deliver(next);
    expect((await notificationsOf(users.binh)).filter((item) => item.title.startsWith('Nhắc hẹn'))).toHaveLength(2);
  });
});
