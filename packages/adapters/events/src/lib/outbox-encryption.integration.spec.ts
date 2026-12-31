import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createIntegrationEvent, type IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import {
  OUTBOX_SEALED_PAYLOAD_KEYS,
  parseMessageCryptoConfig,
  sealOutboxEnvelopeFor,
  setMessageCryptoConfigForTests,
} from '@enterprise-platform/contracts-integration/message-crypto';
import { Pool } from 'pg';
import { RabbitMqPublisher, TransactionalOutboxRelay, outboxRetentionDaysFromEnv, purgeDeliveredOutbox } from './adapter-events.js';

const adminUrl = process.env.EVENTS_TEST_ADMIN_URL;
const integration = adminUrl ? describe : describe.skip;

/**
 * Outbox trên PostgreSQL tạm: nội dung (đoạn trích tin...) chỉ có bản mã trong `payload`, relay giải mã trước khi phát; dọn sự kiện đã giao quá N ngày.
 * Bảng khoá dựng theo đúng DDL của migration core 0090 (gói này không đọc được danh sách migration core).
 */
integration('Outbox: mã hoá nội dung khi lưu và dọn sự kiện đã giao (PostgreSQL)', () => {
  const databaseName = `events_enc_${randomUUID().replace(/-/g, '')}`;
  let admin: Pool;
  let pool: Pool;
  const tenantId = randomUUID();

  const insert = async (event: IntegrationEventEnvelope, publishedAt: string | null = null) =>
    pool.query(
      `INSERT INTO integration_schema.outbox_events (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at, published_at)
       VALUES ($1, 'test', $2, $3, 1, $4::jsonb, $5, $6::timestamptz)`,
      [event.id, event.id, event.type, JSON.stringify(event), event.occurredAt, publishedAt],
    );
  const mention = (excerpt: string) =>
    createIntegrationEvent({
      id: randomUUID(),
      type: 'core.chat.mention',
      tenantId,
      source: 'test',
      correlationId: randomUUID(),
      payload: { conversationId: randomUUID(), excerpt, actorName: 'An', mentionedUserIds: [randomUUID()] },
    });

  beforeAll(async () => {
    const url = new URL(adminUrl as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = new Pool({ connectionString: url.toString(), max: 1 });
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = `/${databaseName}`;
    pool = new Pool({ connectionString: url.toString(), max: 3 });
    await pool.query(await readFile(resolve(process.cwd(), '../../../migrations/tenant/0001-integration.sql'), 'utf8'));
    await pool.query(`CREATE SCHEMA IF NOT EXISTS core_schema;
      CREATE TABLE core_schema.message_encryption_keys (
        version integer PRIMARY KEY, wrapped_key text NOT NULL, kek_version varchar(32) NOT NULL, label varchar(64),
        is_active boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now(), rewrapped_at timestamptz, retired_at timestamptz);`);
  }, 60_000);

  afterAll(async () => {
    setMessageCryptoConfigForTests(null);
    await pool?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  it('đoạn trích chỉ có bản mã trong DB; relay giải mã trước khi phát; sự kiện không có nội dung để nguyên', async () => {
    setMessageCryptoConfigForTests(parseMessageCryptoConfig({ CHAT_ENCRYPTION: 'on', CHAT_ENCRYPTION_KEYS: `v1:${randomBytes(32).toString('base64')}` }));
    const sealed = await sealOutboxEnvelopeFor(pool, mention('Anh xem giúp báo giá hợp đồng nhé'));
    await insert(sealed);
    const signal = createIntegrationEvent({ id: randomUUID(), type: 'core.chat.changed', tenantId, source: 'test', correlationId: randomUUID(), payload: { change: 'message.created' } });
    await insert(await sealOutboxEnvelopeFor(pool, signal));
    const stored = (await pool.query<{ payload: { payload: Record<string, unknown> }; text: string }>(
      `SELECT payload, payload::text AS text FROM integration_schema.outbox_events WHERE id = $1`,
      [sealed.id],
    )).rows[0]!;
    expect(String(stored.payload.payload.excerpt).startsWith('enc:v1:')).toBe(true);
    expect(stored.text).not.toMatch(/báo giá|hợp đồng/);
    expect(stored.payload.payload.actorName).toBe('An');

    const published: IntegrationEventEnvelope[] = [];
    const publisher = { publish: async (event: IntegrationEventEnvelope) => void published.push(event), publishBatch: async (events: IntegrationEventEnvelope[]) => void published.push(...events) };
    expect(await new TransactionalOutboxRelay(pool, publisher as unknown as RabbitMqPublisher, 50, undefined, tenantId).flush()).toBe(2);
    const byId = new Map(published.map((event) => [event.id, event]));
    expect((byId.get(sealed.id)?.payload as Record<string, unknown>).excerpt).toBe('Anh xem giúp báo giá hợp đồng nhé');
    expect(byId.get(signal.id)?.payload).toEqual({ change: 'message.created' });
    // Danh sách khoá được mã hoá đúng loại sự kiện đã khai báo.
    expect(OUTBOX_SEALED_PAYLOAD_KEYS['core.chat.mention']).toEqual(['excerpt']);
  });

  it('dọn: chỉ xoá sự kiện đã giao quá N ngày, không đụng sự kiện chưa giao; biến môi trường mặc định 7, 0 là tắt', async () => {
    await pool.query('DELETE FROM integration_schema.outbox_events');
    const old = mention('cũ');
    const fresh = mention('mới');
    const pending = mention('chưa giao');
    await insert(old, new Date(Date.now() - 9 * 86_400_000).toISOString());
    await insert(fresh, new Date(Date.now() - 2 * 86_400_000).toISOString());
    await insert(pending);
    await pool.query(`UPDATE integration_schema.outbox_events SET occurred_at = now() - interval '30 days' WHERE id = $1`, [pending.id]);
    expect(await purgeDeliveredOutbox(pool, { olderThanDays: 0 })).toBe(0);
    expect(await purgeDeliveredOutbox(pool, { olderThanDays: 7, batchSize: 1 })).toBe(1);
    const left = (await pool.query<{ id: string }>(`SELECT id FROM integration_schema.outbox_events ORDER BY id`)).rows.map((row) => row.id);
    expect(left.sort()).toEqual([fresh.id, pending.id].sort());
    expect(outboxRetentionDaysFromEnv({})).toBe(7);
    expect(outboxRetentionDaysFromEnv({ OUTBOX_RETENTION_DAYS: '30' })).toBe(30);
    expect(outboxRetentionDaysFromEnv({ OUTBOX_RETENTION_DAYS: '0' })).toBe(0);
    expect(outboxRetentionDaysFromEnv({ OUTBOX_RETENTION_DAYS: 'abc' })).toBe(7);
  });
});
