import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import { Pool } from 'pg';
import { DEFAULT_NOTIFICATION_POLICIES, DEFAULT_NOTIFICATION_WITHDRAWALS } from './notification-catalog.js';
import { LEGACY_CHAT_NOTIFICATION_POLICIES } from './legacy-chat-notification-policies.test-support.js';
import { NotificationPolicyRegistry, NotificationWithdrawalRegistry } from './notification-policy.js';
import { PostgresNotificationStore } from './postgres-notification-store.js';

const integration = process.env.NOTIFICATIONS_TEST_ADMIN_URL ? describe : describe.skip;
// Chữ trung tính của luật thu hồi tin chat lõi (cờ `remove` được kiểm ở postgres-notification-removal.integration.spec.ts).
const NEUTRAL_TITLE = 'Bạn được nhắc đến trong chat nội bộ';
const NEUTRAL_BODY = 'Có tin nhắn nhắc đến bạn.';

/**
 * Thu hồi tin chat có nhắc tên: thông báo "A nhắc đến bạn" không được còn đoạn trích của tin đã thu hồi. Đi đúng đường
 * của notification-worker: chính sách `core.chat.mention` dựng thông báo, luật gỡ `core.chat.message.recalled` gỡ nó.
 */
integration('Gỡ thông báo nhắc tên khi tin chat bị thu hồi (PostgreSQL)', () => {
  const databaseName = `notification_test_${randomUUID().replace(/-/g, '')}`;
  const tenantId = randomUUID();
  const users = { an: randomUUID(), binh: randomUUID(), chi: randomUUID(), dung: randomUUID(), em: randomUUID(), giang: randomUUID() };
  const policies = new NotificationPolicyRegistry([
    // Chính sách chat cũ (fixture) thay thế bản có điều kiện của danh mục cho các loại sự kiện trùng.
    ...DEFAULT_NOTIFICATION_POLICIES.filter((policy) => !LEGACY_CHAT_NOTIFICATION_POLICIES.some((legacy) => legacy.eventType === policy.eventType)),
    ...LEGACY_CHAT_NOTIFICATION_POLICIES,
  ]);
  const withdrawals = new NotificationWithdrawalRegistry(DEFAULT_NOTIFICATION_WITHDRAWALS);
  const rule = withdrawals.find('core.chat.message.recalled', 1);
  let admin: Pool;
  let pool: Pool;
  let store: PostgresNotificationStore;

  beforeAll(async () => {
    const adminUrl = new URL(process.env.NOTIFICATIONS_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(adminUrl.hostname)) throw new Error('Use a local disposable PostgreSQL server');
    admin = new Pool({ connectionString: adminUrl.toString(), max: 1 });
    // Máy chủ ngắt kết nối rảnh (57P01) khi DB tạm bị xoá phải không làm sập tiến trình kiểm thử bằng sự kiện 'error' không ai nghe.
    admin.on('error', () => undefined);
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    adminUrl.pathname = `/${databaseName}`;
    pool = new Pool({ connectionString: adminUrl.toString() });
    pool.on('error', () => undefined);
    const root = resolve(__dirname, '../../../../..');
    for (const path of ['migrations/tenant/core/0001-core-schema.sql', 'migrations/tenant/core/0008-notifications.sql', 'migrations/tenant/core/0050-notification-pending-resolutions.sql']) {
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
    // Đóng pool của DB tạm trước rồi mới xoá DB; admin luôn được đóng dù xoá lỗi.
    await pool?.end().catch(() => undefined);
    if (!/^notification_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Unsafe test database name');
    try {
      await admin?.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    } finally {
      await admin?.end().catch(() => undefined);
    }
  });

  /** Như NotificationProcessor.handle(): dựng thông báo từ chính sách thật rồi lưu cho từng người được nhắc. */
  async function mention(input: {
    readonly messageId: string;
    readonly conversationId: string;
    readonly mentioned: readonly string[];
    readonly excerpt: string;
    readonly occurredAt?: Date;
  }): Promise<void> {
    const event: IntegrationEventEnvelope = {
      id: randomUUID(),
      type: 'core.chat.mention',
      version: 1,
      occurredAt: (input.occurredAt ?? new Date()).toISOString(),
      tenantId,
      source: 'platform-chat',
      correlationId: randomUUID(),
      payload: {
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
    };
    const resolved = await policies.resolve(event, {
      usersWithPermission: async () => [],
      activeUsers: async (ids) => ids,
    });
    if (!resolved) throw new Error('core.chat.mention has no policy');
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

  const recall = (messageId: string) => {
    if (!rule) throw new Error('core.chat.message.recalled has no withdrawal rule');
    return store.withdrawByMessage(tenantId, {
      module: rule.module,
      sourceType: rule.sourceType,
      messageId,
      title: rule.title,
      body: rule.body,
    });
  };

  const notificationsOf = async (userId: string) =>
    (
      await pool.query<{ id: string; title: string; body: string; data: Record<string, unknown>; read_at: Date | null; sequence: string; aggregate_count: number }>(
        `SELECT id, title, body, data, read_at, sequence, aggregate_count FROM notification_schema.notifications
          WHERE user_id = $1 ORDER BY created_at, id`,
        [userId],
      )
    ).rows;

  const eventsOf = async (userId: string) =>
    (
      await pool.query<{ sequence: string; event_name: string; payload: Record<string, unknown> }>(
        `SELECT sequence, event_name, payload FROM notification_schema.notification_events WHERE user_id = $1 ORDER BY sequence`,
        [userId],
      )
    ).rows.map((row) => ({ ...row, sequence: Number(row.sequence) }));

  const allEventPayloads = async () =>
    JSON.stringify((await pool.query(`SELECT payload FROM notification_schema.notification_events`)).rows);

  it('A nhắc B rồi thu hồi: thông báo đổi chữ trung tính, đã đọc, số chưa đọc giảm, phát updated + summary; gọi lại không đổi gì', async () => {
    const conversationId = randomUUID();
    const message = randomUUID();
    const unrelated = randomUUID();
    await mention({ messageId: message, conversationId, mentioned: [users.binh], excerpt: '@Ngô Tấn Trình check tag tên web' });
    // Người thứ ba được nhắc ở tin khác: không được bị ảnh hưởng.
    await mention({ messageId: unrelated, conversationId, mentioned: [users.chi], excerpt: '@Chi xem lịch họp' });

    const [before] = await notificationsOf(users.binh);
    expect(before).toMatchObject({ title: 'Nguyễn Văn An nhắc đến bạn trong "Dự án web"', body: '@Ngô Tấn Trình check tag tên web', read_at: null });
    expect(before.data).toMatchObject({ messageId: message, messageIds: [message], conversationId });
    expect(await store.summary(users.binh)).toMatchObject({ unreadCount: 1 });
    const chiBefore = await notificationsOf(users.chi);
    const eventsBefore = await eventsOf(users.binh);
    const lastBefore = eventsBefore.at(-1)?.sequence ?? 0;

    await expect(recall(message)).resolves.toEqual({ withdrawn: 1, redacted: 1, users: 1 });

    const [after] = await notificationsOf(users.binh);
    expect(after).toMatchObject({
      id: before.id,
      title: NEUTRAL_TITLE,
      body: NEUTRAL_BODY,
    });
    expect(after.read_at).not.toBeNull();
    expect(after.data).not.toHaveProperty('excerpt');
    expect(after.data).toMatchObject({ messageId: message, withdrawnMessageId: message });
    expect(await store.summary(users.binh)).toEqual({ unreadCount: 0, lastSequence: lastBefore + 2 });

    const events = (await eventsOf(users.binh)).filter((event) => event.sequence > lastBefore);
    expect(events.map((event) => [event.sequence, event.event_name])).toEqual([
      [lastBefore + 1, 'notification.updated'],
      [lastBefore + 2, 'notification.summary-updated'],
    ]);
    expect(events[0].payload).toMatchObject({
      toastEnabled: false,
      notification: { id: before.id, title: NEUTRAL_TITLE, body: NEUTRAL_BODY, readAt: expect.any(String) },
    });
    expect(events[1].payload).toEqual({ summary: { unreadCount: 0, lastSequence: lastBefore + 2 } });
    // Sự kiện cũ (đồng bộ lại sau khi mất kết nối) cũng không còn đoạn trích.
    const created = (await eventsOf(users.binh)).find((event) => event.event_name === 'notification.created');
    expect(created?.payload.notification).toMatchObject({ body: NEUTRAL_BODY });
    expect(await allEventPayloads()).not.toContain('check tag tên web');

    // Gọi lại (giao lại sự kiện): không đổi gì, không phát thêm sự kiện.
    await expect(recall(message)).resolves.toEqual({ withdrawn: 0, redacted: 0, users: 0 });
    expect((await eventsOf(users.binh)).at(-1)?.sequence).toBe(lastBefore + 2);
    expect(await store.summary(users.binh)).toEqual({ unreadCount: 0, lastSequence: lastBefore + 2 });

    expect(await notificationsOf(users.chi)).toEqual(chiBefore);
    expect(await store.summary(users.chi)).toMatchObject({ unreadCount: 1 });

    // Tin nhắc mới trong cùng cửa sổ gộp: hiện nội dung tin mới, chưa đọc lại; giao lại sự kiện thu hồi cũ không xoá nó.
    const fresh = randomUUID();
    await mention({ messageId: fresh, conversationId, mentioned: [users.binh], excerpt: '@Bình tin mới còn hiệu lực' });
    const [regrouped] = await notificationsOf(users.binh);
    expect(regrouped).toMatchObject({ id: before.id, body: '@Bình tin mới còn hiệu lực', read_at: null, aggregate_count: 2 });
    expect(regrouped.data.messageIds).toEqual([message, fresh]);
    expect(await store.summary(users.binh)).toMatchObject({ unreadCount: 1 });
    await expect(recall(message)).resolves.toMatchObject({ withdrawn: 0, users: 0 });
    expect((await notificationsOf(users.binh))[0]).toMatchObject({ body: '@Bình tin mới còn hiệu lực', read_at: null });
  });

  it('thông báo gộp: thu hồi tin cũ thì nội dung tin mới giữ nguyên (chỉ xoá sự kiện cũ); thu hồi tin đang hiện thì đổi chữ trung tính', async () => {
    const conversationId = randomUUID();
    const older = randomUUID();
    const newer = randomUUID();
    const start = new Date();
    await mention({ messageId: older, conversationId, mentioned: [users.dung], excerpt: 'Nội dung tin cũ bí mật', occurredAt: start });
    await mention({ messageId: newer, conversationId, mentioned: [users.dung], excerpt: 'Nội dung tin mới', occurredAt: new Date(start.getTime() + 60_000) });
    const [grouped] = await notificationsOf(users.dung);
    expect(grouped).toMatchObject({ aggregate_count: 2, body: 'Nội dung tin mới' });
    expect(grouped.data).toMatchObject({ messageId: newer, messageIds: [older, newer] });
    expect(await allEventPayloads()).toContain('Nội dung tin cũ bí mật');
    const sequence = (await store.summary(users.dung)).lastSequence;

    const first = await recall(older);
    expect(first).toMatchObject({ withdrawn: 0, users: 0 });
    expect(first.redacted).toBeGreaterThanOrEqual(1);
    expect((await notificationsOf(users.dung))[0]).toMatchObject({ body: 'Nội dung tin mới', read_at: null });
    expect(await store.summary(users.dung)).toEqual({ unreadCount: 1, lastSequence: sequence });
    expect(await allEventPayloads()).not.toContain('Nội dung tin cũ bí mật');
    // Sự kiện nội dung mới nhất (đang hiện, còn hiệu lực) không bị đụng tới.
    expect((await eventsOf(users.dung)).at(-1)?.payload.notification).toMatchObject({ body: 'Nội dung tin mới' });

    await expect(recall(newer)).resolves.toMatchObject({ withdrawn: 1, users: 1 });
    const [withdrawn] = await notificationsOf(users.dung);
    expect(withdrawn).toMatchObject({ body: NEUTRAL_BODY, aggregate_count: 2 });
    expect(withdrawn.read_at).not.toBeNull();
    expect(await store.summary(users.dung)).toEqual({ unreadCount: 0, lastSequence: sequence + 2 });
    expect(await allEventPayloads()).not.toContain('Nội dung tin mới');
  });

  it('thông báo gộp: thu hồi tin mới nhất trước thì hiện chữ trung tính (không dựng lại tin cũ), thu hồi tin cũ sau không đổi gì', async () => {
    const conversationId = randomUUID();
    const older = randomUUID();
    const newer = randomUUID();
    const start = new Date();
    await mention({ messageId: older, conversationId, mentioned: [users.em], excerpt: 'Tin cũ', occurredAt: start });
    await mention({ messageId: newer, conversationId, mentioned: [users.em], excerpt: 'Tin mới bị thu hồi', occurredAt: new Date(start.getTime() + 60_000) });
    await expect(recall(newer)).resolves.toMatchObject({ withdrawn: 1, users: 1 });
    expect((await notificationsOf(users.em))[0]).toMatchObject({ body: NEUTRAL_BODY });
    const sequence = (await store.summary(users.em)).lastSequence;
    await expect(recall(older)).resolves.toMatchObject({ withdrawn: 0, users: 0 });
    expect(await store.summary(users.em)).toEqual({ unreadCount: 0, lastSequence: sequence });
  });

  it('thông báo đã đọc vẫn bị gỡ nội dung nhưng không giảm số chưa đọc lần nữa', async () => {
    const message = randomUUID();
    await mention({ messageId: message, conversationId: randomUUID(), mentioned: [users.giang], excerpt: 'Đã đọc rồi' });
    await mention({ messageId: randomUUID(), conversationId: randomUUID(), mentioned: [users.giang], excerpt: 'Tin khác chưa đọc' });
    const [read] = await notificationsOf(users.giang);
    await store.setRead(tenantId, users.giang, read.id, true);
    const readAt = (await notificationsOf(users.giang))[0].read_at;
    expect(readAt).not.toBeNull();
    expect(await store.summary(users.giang)).toMatchObject({ unreadCount: 1 });
    const sequence = (await store.summary(users.giang)).lastSequence;

    await expect(recall(message)).resolves.toMatchObject({ withdrawn: 1, users: 1 });
    const rows = await notificationsOf(users.giang);
    expect(rows.map((row) => row.body)).toEqual([NEUTRAL_BODY, 'Tin khác chưa đọc']);
    expect(rows[0].read_at?.toISOString()).toBe(readAt?.toISOString());
    expect(await store.summary(users.giang)).toEqual({ unreadCount: 1, lastSequence: sequence + 2 });
    const events = (await eventsOf(users.giang)).filter((event) => event.sequence > sequence);
    expect(events.map((event) => event.event_name)).toEqual(['notification.updated', 'notification.summary-updated']);
    expect(events[1].payload).toEqual({ summary: { unreadCount: 1, lastSequence: sequence + 2 } });
  });

  describe('tin bị xoá hẳn tới trước hoặc cùng lúc với thông báo nhắc (sự cố 14/12/2026)', () => {
    const remove = (messageId: string) => {
      if (!rule) throw new Error('core.chat.message.recalled has no withdrawal rule');
      return store.withdrawByMessage(tenantId, { module: rule.module, sourceType: rule.sourceType, messageId, title: rule.title, body: rule.body, remove: true });
    };
    const mentionsOf = async (messageId: string) =>
      (await pool.query(`SELECT 1 FROM notification_schema.notifications WHERE data->>'messageId' = $1 OR data->'messageIds' ? $1`, [messageId])).rowCount;

    it('thu hồi được xử lý TRƯỚC thông báo nhắc: không tạo thông báo mang nội dung tin đã thu hồi', async () => {
      const messageId = randomUUID();
      await remove(messageId);
      await mention({ messageId, conversationId: randomUUID(), mentioned: [users.binh, users.chi], excerpt: 'nội dung đã thu hồi' });
      expect(await mentionsOf(messageId)).toBe(0);
      expect(await allEventPayloads()).not.toContain('nội dung đã thu hồi');
    });

    it('thu hồi và nhắc chạy song song nhiều lần: không bao giờ còn thông báo của tin đã thu hồi', async () => {
      for (let round = 0; round < 8; round += 1) {
        const messageId = randomUUID();
        await Promise.all([
          mention({ messageId, conversationId: randomUUID(), mentioned: [users.binh, users.chi], excerpt: `song song ${round}` }),
          remove(messageId),
        ]);
        expect(await mentionsOf(messageId)).toBe(0);
      }
    });
  });
});

