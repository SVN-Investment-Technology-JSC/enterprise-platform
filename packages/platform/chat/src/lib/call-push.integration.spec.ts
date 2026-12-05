import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement/migrations';
import { Pool } from 'pg';
import { FcmPushDispatcher, type FcmMulticastSender } from './fcm-dispatcher.js';
import { saveFcmDeviceToken } from './fcm.store.js';

const integration = process.env.CORE_CHAT_TEST_ADMIN_URL ? describe : describe.skip;

integration('cuộc gọi đến khi app mobile tắt (PostgreSQL thật)', () => {
  const databaseName = `call_push_${randomUUID().replace(/-/g, '')}`;
  const an = randomUUID();
  const binh = randomUUID();
  const chi = randomUUID();
  const groupId = randomUUID();
  const directId = randomUUID();
  let admin: Pool;
  let pool: Pool;

  beforeAll(async () => {
    const url = new URL(process.env.CORE_CHAT_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = new Pool({ connectionString: url.toString(), max: 1 });
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = `/${databaseName}`;
    pool = new Pool({ connectionString: url.toString(), max: 2 });
    const root = resolve(process.cwd(), '../../../migrations');
    await pool.query(await readFile(resolve(root, 'tenant/0001-integration.sql'), 'utf8'));
    for (const migration of TENANT_CORE_MIGRATIONS) await pool.query(await readFile(resolve(root, migration.path), 'utf8'));
    for (const [id, name, active] of [[an, 'Nguyễn An', true], [binh, 'Trần Bình', true], [chi, 'Lê Chi', false]] as const) {
      await pool.query(
        `INSERT INTO core_schema.users (id, username, full_name, email, password_hash, status, is_active) VALUES ($1, $2, $3, $2, 'x', $4, $5)`,
        [id, `${id}@test.local`, name, active ? 'active' : 'disabled', active],
      );
    }
    await pool.query(`INSERT INTO chat_schema.conversations (id, kind, title, created_by) VALUES ($1, 'group', 'Ban dự án', $2)`, [groupId, an]);
    await pool.query(`INSERT INTO chat_schema.conversations (id, kind, direct_key, created_by) VALUES ($1, 'direct', $2, $3)`, [directId, `${an}:${binh}`, an]);
    await saveFcmDeviceToken(pool, { userId: binh, sessionId: null, token: 'android_token_binh_integration_01', platform: 'android', deviceId: 'dev-a', userAgent: null });
    await saveFcmDeviceToken(pool, { userId: binh, sessionId: null, token: 'ios_token_binh_integration_00002', platform: 'ios', deviceId: 'dev-i', userAgent: null });
    await saveFcmDeviceToken(pool, { userId: chi, sessionId: null, token: 'android_token_chi_disabled_000003', platform: 'android', deviceId: 'dev-c', userAgent: null });
    await saveFcmDeviceToken(pool, { userId: an, sessionId: null, token: 'android_token_an_the_caller_004', platform: 'android', deviceId: 'dev-an', userAgent: null });
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  const base = () => ({
    callId: randomUUID(),
    media: 'audio' as const,
    fromUserId: an,
    participantCount: 3,
    ringTimeoutMs: 45_000,
    expiresAt: new Date(Date.now() + 40_000).toISOString(),
  });

  it('đổ chuông đúng thiết bị của người nhận còn hoạt động (không người gọi, không tài khoản đã khoá), tên người gọi và nhóm lấy từ DB', async () => {
    const sender: FcmMulticastSender = {
      sendEachForMulticast: jest.fn(),
      sendCallEachForMulticast: jest.fn(async (tokens) => tokens.map(() => ({ success: true }))),
    };
    const outcome = await new FcmPushDispatcher(sender, { callPushEnabled: true }).handleCallIncoming(pool, {
      ...base(),
      conversationId: groupId,
      recipientUserIds: [an, binh, chi],
    });
    expect(outcome).toEqual({ sent: 2, removed: 0, failed: 0 });
    const [tokens, message] = (sender.sendCallEachForMulticast as jest.Mock).mock.calls[0]!;
    expect([...tokens].sort()).toEqual(['android_token_binh_integration_01', 'ios_token_binh_integration_00002']);
    expect(message.data).toMatchObject({ type: 'call.incoming', fromName: 'Nguyễn An', groupName: 'Ban dự án', deepLink: `/chat/${groupId}` });
    const sent = await pool.query(`SELECT count(*)::int AS n FROM core_schema.fcm_device_tokens WHERE last_success_at IS NOT NULL`);
    expect(sent.rows[0].n).toBe(2);
  });

  it('cuộc 1-1: groupName rỗng; token FCM báo "không còn đăng ký" bị xoá khỏi bảng', async () => {
    const sender: FcmMulticastSender = {
      sendEachForMulticast: jest.fn(),
      sendCallEachForMulticast: jest.fn(async (tokens: readonly string[]) =>
        tokens.map((token) => (token.startsWith('ios_') ? { success: false, errorCode: 'messaging/registration-token-not-registered' } : { success: true })),
      ),
    };
    const outcome = await new FcmPushDispatcher(sender, { callPushEnabled: true }).handleCallIncoming(pool, {
      ...base(),
      conversationId: directId,
      recipientUserIds: [binh],
    });
    expect(outcome).toEqual({ sent: 1, removed: 1, failed: 0 });
    expect((sender.sendCallEachForMulticast as jest.Mock).mock.calls[0]![1].data.groupName).toBe('');
    const left = await pool.query(`SELECT platform FROM core_schema.fcm_device_tokens WHERE user_id = $1`, [binh]);
    expect(left.rows).toEqual([{ platform: 'android' }]);
  });

  it('huỷ chuông tới thiết bị của người còn lại', async () => {
    const sender: FcmMulticastSender = {
      sendEachForMulticast: jest.fn(),
      sendCallEachForMulticast: jest.fn(async (tokens) => tokens.map(() => ({ success: true }))),
    };
    const callId = randomUUID();
    const outcome = await new FcmPushDispatcher(sender, { callPushEnabled: true }).handleCallCancelled(pool, {
      callId,
      reason: 'accepted',
      handledBy: 'self',
      recipientUserIds: [binh],
    });
    expect(outcome.sent).toBe(1);
    expect((sender.sendCallEachForMulticast as jest.Mock).mock.calls[0]![1].data).toEqual({
      type: 'call.cancelled',
      callId,
      reason: 'accepted',
      handledBy: 'self',
    });
  });
});
