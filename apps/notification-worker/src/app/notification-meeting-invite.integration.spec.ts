import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { buildMeetingInvitedPayload, CORE_MEETING_INVITED_EVENT } from '@enterprise-platform/contracts-chat';
import { createIntegrationEvent, type IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import {
  DEFAULT_NOTIFICATION_POLICIES,
  NotificationDeliveryRelay,
  NotificationPolicyRegistry,
  PostgresNotificationStore,
  PostgresRecipientDirectory,
} from '@enterprise-platform/module-notifications';
import { Pool } from 'pg';
import { NotificationProcessor } from './notification-processor.js';

/**
 * Chuỗi "mời họp trực tuyến" trên PostgreSQL thật (đĩa tạm cục bộ): sự kiện outbox do máy chủ dựng (`buildMeetingInvitedPayload`) → notification-worker
 * (chính sách mặc định, danh bạ người đang hoạt động, kho thông báo) → bảng `notification_schema.notifications` → gói giao `notification.delivery.v1`
 * (thứ realtime-api đẩy lên web/trợ lý và FCM đẩy tới mobile). Chạy khi có `NOTIFICATIONS_TEST_ADMIN_URL` (Postgres cục bộ dùng xong bỏ).
 */
const integration = process.env.NOTIFICATIONS_TEST_ADMIN_URL ? describe : describe.skip;

integration('Mời họp trực tuyến: outbox → bảng thông báo → gói giao (PostgreSQL)', () => {
  const databaseName = `notification_meeting_${randomUUID().replace(/-/g, '')}`;
  const tenantId = randomUUID();
  const actor = randomUUID();
  const binh = randomUUID();
  const chi = randomUUID();
  const nghi = randomUUID();
  let admin: Pool;
  let pool: Pool;

  beforeAll(async () => {
    const url = new URL(process.env.NOTIFICATIONS_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Use a local disposable PostgreSQL server');
    admin = new Pool({ connectionString: url.toString(), max: 1 });
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = `/${databaseName}`;
    pool = new Pool({ connectionString: url.toString(), max: 4 });
    const root = resolve(__dirname, '../../../..');
    for (const path of ['migrations/tenant/core/0001-core-schema.sql', 'migrations/tenant/core/0008-notifications.sql', 'migrations/tenant/core/0050-notification-pending-resolutions.sql']) {
      await pool.query(await readFile(resolve(root, path), 'utf8'));
    }
    for (const [id, name, active] of [[actor, 'An', true], [binh, 'Binh', true], [chi, 'Chi', true], [nghi, 'Nghi', false]] as const) {
      await pool.query(
        `INSERT INTO core_schema.users (id, username, full_name, email, password_hash, status, is_active) VALUES ($1, $2, $3, $2, 'x', $4, $5)`,
        [id, `${name.toLowerCase()}@test.local`, name, active ? 'active' : 'disabled', active],
      );
    }
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    if (!/^notification_meeting_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Unsafe test database name');
    await admin?.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.end();
  });

  it('người được mời (đang hoạt động) mỗi người một thông báo trong chuông, bấm mở /meet/<mã>; người nghỉ và người mời không nhận; gói giao bật popup/đẩy', async () => {
    const payload = buildMeetingInvitedPayload({
      meeting: { id: randomUUID(), code: 'k3m9x2tq7d4h', title: 'Họp kế hoạch', scheduledAt: '2026-12-20T02:00:00.000Z', endAt: null },
      actorUserId: actor,
      actorName: 'An',
      recipientUserIds: [binh, chi, nghi, actor],
    });
    if (!payload) throw new Error('không có người nhận');
    // Đúng dạng cột `outbox_events.payload` (JSON) mà relay outbox phát lên RabbitMQ.
    const event = JSON.parse(JSON.stringify(createIntegrationEvent({ id: randomUUID(), type: CORE_MEETING_INVITED_EVENT, tenantId, source: 'platform-chat', correlationId: payload.meetingId, payload }))) as IntegrationEventEnvelope;
    const published: IntegrationEventEnvelope[] = [];
    const runtime = {
      directory: new PostgresRecipientDirectory(pool),
      store: new PostgresNotificationStore(pool),
      relay: new NotificationDeliveryRelay(pool, { publish: async (delivery: IntegrationEventEnvelope) => void published.push(delivery) }),
    };
    const processor = new NotificationProcessor({ resolve: async () => runtime }, new NotificationPolicyRegistry(DEFAULT_NOTIFICATION_POLICIES));
    const outcome = await processor.handle(event);
    expect(outcome).toMatchObject({ status: 'processed', recipients: 2 });

    const rows = await pool.query<{ user_id: string; module: string; category: string; title: string; deep_link: string | null }>(
      `SELECT user_id, module, category, title, deep_link FROM notification_schema.notifications ORDER BY user_id`,
    );
    expect(rows.rows.map((row) => row.user_id).sort()).toEqual([binh, chi].sort());
    for (const row of rows.rows) {
      expect(row).toMatchObject({ module: 'chat', category: 'meeting', title: 'An mời bạn họp trực tuyến', deep_link: '/meet/k3m9x2tq7d4h' });
    }
    // Gói giao cho realtime (chuông + popup web, trợ lý) và FCM (đẩy mobile): mỗi người một gói `notification.created`, bật popup.
    const created = published.map((delivery) => delivery.payload as { event: string; userId: string; data: { notification?: { module: string; category: string; deepLink?: string }; toastEnabled?: boolean } });
    expect(created.filter((item) => item.event === 'notification.created').map((item) => item.userId).sort()).toEqual([binh, chi].sort());
    for (const item of created.filter((entry) => entry.event === 'notification.created')) {
      expect(item.data.notification).toMatchObject({ module: 'chat', category: 'meeting', deepLink: '/meet/k3m9x2tq7d4h' });
      expect(item.data.toastEnabled).toBe(true);
    }
    // Giao lại cùng sự kiện (RabbitMQ gửi lại): không tạo thông báo trùng.
    await processor.handle(event);
    const again = await pool.query(`SELECT 1 FROM notification_schema.notifications`);
    expect(again.rowCount).toBe(2);
  });
});
