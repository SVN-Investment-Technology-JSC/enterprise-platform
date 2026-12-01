import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import { Pool } from 'pg';
import { DEFAULT_NOTIFICATION_POLICIES, DEFAULT_NOTIFICATION_WITHDRAWALS } from './notification-catalog.js';
import { NotificationPolicyRegistry, NotificationWithdrawalRegistry } from './notification-policy.js';
import { PostgresNotificationStore, type ProcessResult } from './postgres-notification-store.js';

const integration = process.env.NOTIFICATIONS_TEST_ADMIN_URL ? describe : describe.skip;

/**
 * Bài mới trên Tường công ty báo mọi người: đi đúng đường của notification-worker (chính sách
 * `social.wall.post.published` dựng thông báo cho mọi người dùng đang hoạt động, store lưu từng người), gộp trong
 * 15 phút, giao lại không tạo trùng, và xoá bài thì luật gỡ `social.post.changed` gỡ nội dung.
 */
integration('Thông báo bài mới trên Tường công ty (PostgreSQL)', () => {
  const databaseName = `notification_test_${randomUUID().replace(/-/g, '')}`;
  const tenantId = randomUUID();
  const users = { an: randomUUID(), binh: randomUUID(), chi: randomUUID() };
  const everyone = Object.values(users);
  const policies = new NotificationPolicyRegistry(DEFAULT_NOTIFICATION_POLICIES);
  const rule = new NotificationWithdrawalRegistry(DEFAULT_NOTIFICATION_WITHDRAWALS).find('social.post.changed', 1);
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

  function envelope(type: string, payload: Record<string, unknown>, occurredAt = new Date()): IntegrationEventEnvelope {
    return {
      id: randomUUID(),
      type,
      version: 1,
      occurredAt: occurredAt.toISOString(),
      tenantId,
      source: 'module-social',
      correlationId: randomUUID(),
      payload,
    };
  }

  /** Như NotificationProcessor.handle(): dựng thông báo từ chính sách thật rồi lưu cho từng người nhận. */
  async function deliver(event: IntegrationEventEnvelope): Promise<ProcessResult[]> {
    const resolved = await policies.resolve(event, {
      usersWithPermission: async () => [],
      activeUsers: async (ids) => ids,
      allActiveUsers: async () => everyone,
    });
    if (!resolved) throw new Error(`${event.type} has no policy`);
    const results: ProcessResult[] = [];
    for (const userId of resolved.recipients) {
      results.push(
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
        ),
      );
    }
    return results;
  }

  const notificationsOf = async (userId: string) =>
    (
      await pool.query<{
        category: string; priority: string; title: string; body: string; deep_link: string; source_id: string;
        aggregate_count: number; read_at: Date | null; data: Record<string, unknown>;
      }>(
        `SELECT category, priority, title, body, deep_link, source_id, aggregate_count, read_at, data
           FROM notification_schema.notifications WHERE user_id = $1 ORDER BY created_at, id`,
        [userId],
      )
    ).rows;

  const wall = (postId: string, extra: Record<string, unknown> = {}, at?: Date) =>
    envelope(
      'social.wall.post.published',
      { postId, authorId: users.an, authorName: 'Nguyễn Văn An', actorUserId: users.an, origin: 'direct', ...extra },
      at,
    );

  it('báo mọi người trừ tác giả; giao lại cùng sự kiện không tạo trùng; bài thứ hai trong 15 phút gộp lại', async () => {
    const first = randomUUID();
    const event = wall(first, { title: 'Tổng kết quý 3' });
    const created = await deliver(event);
    expect(created.map((result) => result.status)).toEqual(['created', 'created']);
    expect(await notificationsOf(users.an)).toEqual([]);
    const [binh] = await notificationsOf(users.binh);
    expect(binh).toMatchObject({
      category: 'wall-post',
      priority: 'informational',
      title: 'Bài viết mới trên Tường công ty',
      body: 'Nguyễn Văn An đã đăng: Tổng kết quý 3',
      deep_link: `/modules/social/posts/${first}`,
      source_id: first,
      aggregate_count: 1,
    });

    // Giao lại (RabbitMQ redelivery): inbox chặn theo (event, người nhận).
    expect((await deliver(event)).map((result) => result.status)).toEqual(['duplicate', 'duplicate']);
    expect(await notificationsOf(users.binh)).toHaveLength(1);

    const second = randomUUID();
    await deliver(wall(second, { excerpt: 'Chiều nay họp toàn công ty lúc 15h' }));
    const merged = await notificationsOf(users.chi);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      aggregate_count: 2,
      source_id: second,
      body: 'Nguyễn Văn An đã đăng: Chiều nay họp toàn công ty lúc 15h',
    });
    expect(merged[0].data).toMatchObject({ messageId: second, messageIds: [first, second] });
    expect(await store.summary(users.chi)).toMatchObject({ unreadCount: 1 });
  });

  it('thông báo công ty của cùng bài khác danh mục nên không đụng khoá duy nhất; xoá bài gỡ nội dung', async () => {
    await pool.query(`DELETE FROM notification_schema.notifications`);
    const later = new Date(Date.now() + 60 * 60_000);
    const post = randomUUID();
    await deliver(wall(post, { title: 'Nội dung sẽ bị gỡ' }, later));
    await deliver(
      envelope('social.post.published', { postId: post, authorId: users.an, kind: 'announcement', mentionsAll: false, title: 'Lịch nghỉ' }, later),
    );
    expect((await notificationsOf(users.binh)).map((row) => row.category).sort()).toEqual(['announcement', 'wall-post']);

    if (!rule) throw new Error('social.post.changed has no withdrawal rule');
    expect(rule.when?.({ postId: post, change: 'deleted' })).toBe(true);
    const result = await store.withdrawByMessage(tenantId, {
      module: rule.module,
      sourceType: rule.sourceType,
      messageId: post,
      title: rule.title,
      body: rule.body,
    });
    expect(result).toMatchObject({ withdrawn: 4, users: 2 });
    for (const row of await notificationsOf(users.binh)) {
      expect(row).toMatchObject({ title: 'Bài viết đã bị gỡ', body: 'Bài viết này đã bị xoá khỏi Mạng nội bộ.' });
      expect(row.read_at).not.toBeNull();
    }
    const payloads = JSON.stringify((await pool.query(`SELECT payload FROM notification_schema.notification_events`)).rows);
    expect(payloads).not.toContain('Nội dung sẽ bị gỡ');
  });
});
