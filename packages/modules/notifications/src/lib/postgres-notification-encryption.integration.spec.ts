import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  NOTIFICATION_MESSAGE_ENCRYPTION_TARGETS,
  parseMessageCryptoConfig,
  runMessageEncryptionJob,
  setMessageCryptoConfigForTests,
  type MessageEncryptionJobOptions,
} from '@enterprise-platform/contracts-integration/message-crypto';
import type { IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import { Pool } from 'pg';
import { NotificationDeliveryRelay } from './notification-delivery-relay.js';
import { PostgresNotificationStore } from './postgres-notification-store.js';

const integration = process.env.NOTIFICATIONS_TEST_ADMIN_URL ? describe : describe.skip;

/** Migration core theo thứ tự đăng ký (đọc từ tệp đăng ký vì module này không phụ thuộc gói entitlement). */
async function coreMigrations(root: string): Promise<string[]> {
  const source = await readFile(resolve(root, 'packages/platform/entitlement/src/lib/tenant-migrations.ts'), 'utf8');
  const start = source.indexOf('export const TENANT_CORE_MIGRATIONS');
  const end = source.indexOf('export const TENANT_MODULE_MIGRATIONS', start);
  return [...source.slice(start, end).matchAll(/path:\s*'([^']+)'/g)].map((m) => m[1] as string);
}

const KEK = randomBytes(32).toString('base64');
const on = () => setMessageCryptoConfigForTests(parseMessageCryptoConfig({ CHAT_ENCRYPTION: 'on', CHAT_ENCRYPTION_KEYS: `v1:${KEK}` }));
const off = () => setMessageCryptoConfigForTests(parseMessageCryptoConfig({ CHAT_ENCRYPTION: 'off', CHAT_ENCRYPTION_KEYS: `v1:${KEK}` }));

/** Chuông thông báo: tiêu đề/nội dung (và bản sao trong sự kiện đồng bộ) chỉ có bản mã trong DB; đọc, tìm, đồng bộ, giao realtime như cũ. */
integration('Thông báo: mã hoá nội dung khi lưu (PostgreSQL)', () => {
  const databaseName = `notification_test_${randomUUID().replace(/-/g, '')}`;
  const userId = randomUUID();
  const tenantId = randomUUID();
  let admin: Pool;
  let pool: Pool;
  let store: PostgresNotificationStore;

  const policy = { module: 'chat' as const, category: 'mention', priority: 'actionable' as const, feedEnabled: true, toastEnabled: true };
  const event = (title: string, body: string) => ({
    id: randomUUID(),
    tenantId,
    userId,
    type: 'core.chat.mention',
    version: 1,
    occurredAt: new Date().toISOString(),
    sourceType: 'chat_message',
    sourceId: randomUUID(),
    title,
    body,
    deepLink: '/dashboard#chat/x',
    data: { messageId: randomUUID() },
  });
  const runUntilDone = async (options: Omit<MessageEncryptionJobOptions, 'targets'>) => {
    for (let i = 0; i < 100; i += 1) {
      const result = await runMessageEncryptionJob(pool, { targets: NOTIFICATION_MESSAGE_ENCRYPTION_TARGETS, batchSize: 2, ...options });
      if (result.state === 'done') return;
      if (result.state === 'skipped') throw new Error(result.reason);
    }
    throw new Error('Job không xong');
  };

  beforeAll(async () => {
    const adminUrl = new URL(process.env.NOTIFICATIONS_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(adminUrl.hostname)) throw new Error('Use a local disposable PostgreSQL server');
    admin = new Pool({ connectionString: adminUrl.toString(), max: 1 });
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    adminUrl.pathname = `/${databaseName}`;
    pool = new Pool({ connectionString: adminUrl.toString(), max: 4 });
    const root = resolve(__dirname, '../../../../..');
    await pool.query(await readFile(resolve(root, 'migrations/tenant/0001-integration.sql'), 'utf8'));
    for (const path of await coreMigrations(root)) await pool.query(await readFile(resolve(root, 'migrations', path), 'utf8'));
    await pool.query(
      `INSERT INTO core_schema.users (id, username, full_name, email, password_hash) VALUES ($1, 'enc-user', 'Enc User', 'enc@test.local', 'x')`,
      [userId],
    );
    store = new PostgresNotificationStore(pool);
  }, 120_000);

  afterAll(async () => {
    setMessageCryptoConfigForTests(null);
    await pool?.end();
    if (!/^notification_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Unsafe test database name');
    await admin?.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.end();
  }, 60_000);

  it('ghi bản mã; danh sách, tìm (không dấu), đồng bộ và giao realtime trả bản rõ; thu hồi vẫn chạy', async () => {
    on();
    const created = await store.process(event('An nhắc đến bạn', 'Báo giá hợp đồng tháng 12'), policy);
    expect(created.status).toBe('created');
    const id = created.status === 'created' ? created.notification.id : '';
    expect(created.status === 'created' && created.notification.body).toBe('Báo giá hợp đồng tháng 12');
    const row = (await pool.query<{ title: string; body: string }>(`SELECT title, body FROM notification_schema.notifications WHERE id = $1`, [id])).rows[0]!;
    expect(row.title.startsWith('enc:v1:')).toBe(true);
    expect(row.body.startsWith('enc:v1:')).toBe(true);
    const events = (await pool.query<{ text: string }>(`SELECT payload::text AS text FROM notification_schema.notification_events WHERE notification_id = $1`, [id])).rows;
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((e) => !/Báo giá|nhắc đến/.test(e.text))).toBe(true);

    await store.process(event('Bình nhắc đến bạn', 'Lịch họp chiều nay'), policy);
    const list = await store.list(userId);
    expect(list.items.map((item) => item.body)).toEqual(['Lịch họp chiều nay', 'Báo giá hợp đồng tháng 12']);
    expect((await store.list(userId, { query: 'bao gia' })).items.map((item) => item.id)).toEqual([id]);
    expect((await store.list(userId, { query: 'BÌNH họp' })).items.map((item) => item.title)).toEqual(['Bình nhắc đến bạn']);
    expect((await store.list(userId, { query: 'không có' })).items).toEqual([]);

    const sync = await store.sync(userId, 0);
    const synced = sync.events.find((e) => (e.data as { notification?: { id: string } }).notification?.id === id);
    expect((synced?.data as { notification: { body: string } }).notification.body).toBe('Báo giá hợp đồng tháng 12');

    const published: IntegrationEventEnvelope[] = [];
    await new NotificationDeliveryRelay(pool, { publish: async (e) => void published.push(e) }).flush();
    const delivered = published.map((e) => e.payload as { data: { notification?: { id: string; title: string } } }).find((p) => p.data.notification?.id === id);
    expect(delivered?.data.notification?.title).toBe('An nhắc đến bạn');

    const read = await store.setRead(tenantId, userId, id, true);
    expect(read.title).toBe('An nhắc đến bạn');
  });

  it('job: chuyển thông báo và hộp của trợ lý bản rõ cũ sang bản mã, rồi giải mã ngược', async () => {
    off();
    const plain = await store.process(event('Nhắc hẹn', 'Gửi hồ sơ nghiệm thu'), policy);
    const id = plain.status === 'created' ? plain.notification.id : '';
    expect((await pool.query<{ body: string }>(`SELECT body FROM notification_schema.notifications WHERE id = $1`, [id])).rows[0]!.body).toBe('Gửi hồ sơ nghiệm thu');
    await pool.query(
      `INSERT INTO core_schema.desktop_notices (id, user_id, category, title, body, link) VALUES ($1, $2, 'chat', 'Tin mới từ An', 'Nội dung bí mật', '/x')`,
      [randomUUID(), userId],
    );
    on();
    await runUntilDone({ mode: 'encrypt' });
    const left = async (sql: string) => Number((await pool.query<{ n: string }>(sql)).rows[0]!.n);
    expect(await left(`SELECT count(*) AS n FROM notification_schema.notifications WHERE title NOT LIKE 'enc:%' OR body NOT LIKE 'enc:%'`)).toBe(0);
    expect(await left(`SELECT count(*) AS n FROM core_schema.desktop_notices WHERE title NOT LIKE 'enc:%' OR body NOT LIKE 'enc:%'`)).toBe(0);
    expect(
      await left(`SELECT count(*) AS n FROM notification_schema.notification_events WHERE payload->'notification'->>'body' NOT LIKE 'enc:%'`),
    ).toBe(0);
    expect((await store.list(userId, { query: 'nghiem thu' })).items.map((item) => item.body)).toEqual(['Gửi hồ sơ nghiệm thu']);

    off();
    await runUntilDone({ mode: 'decrypt' });
    expect(await left(`SELECT count(*) AS n FROM notification_schema.notifications WHERE title LIKE 'enc:%' OR body LIKE 'enc:%'`)).toBe(0);
    expect(await left(`SELECT count(*) AS n FROM core_schema.desktop_notices WHERE title LIKE 'enc:%' OR body LIKE 'enc:%'`)).toBe(0);
    expect(await left(`SELECT count(*) AS n FROM notification_schema.notification_events WHERE payload::text LIKE '%enc:v1:%'`)).toBe(0);
    setMessageCryptoConfigForTests(parseMessageCryptoConfig({}));
    expect((await store.list(userId, { query: 'nghiem thu' })).items.map((item) => item.body)).toEqual(['Gửi hồ sơ nghiệm thu']);
  });
});
