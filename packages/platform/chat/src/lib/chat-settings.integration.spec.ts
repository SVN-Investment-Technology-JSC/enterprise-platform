import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement/migrations';
import { Pool, type PoolClient } from 'pg';
import { ChatService, type ChatDatabases, type ChatStorage } from './chat.service.js';

const integration = process.env.CORE_CHAT_TEST_ADMIN_URL ? describe : describe.skip;
const TENANT = '11111111-1111-4111-8111-111111111111';

class TestDatabases {
  constructor(private readonly testPool: Pool) {}
  async pool() {
    return this.testPool;
  }
  async transaction<T>(_tenantId: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.testPool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}

const storage = {} as ChatStorage;

function principal(userId: string, displayName: string): TenantUserPrincipal {
  return { kind: 'tenant-user', userId, sessionId: randomUUID(), email: `${displayName}@test.local`, displayName, roles: [], permissions: [], tenantId: TENANT, tenantSlug: 'test', membershipId: userId };
}

/** Cài đặt chat theo người: "Ẩn trạng thái đã xem" (PostgreSQL thật). */
integration('Cài đặt chat: ẩn trạng thái đã xem (PostgreSQL)', () => {
  const databaseName = `core_chat_set_${randomUUID().replace(/-/g, '')}`;
  let admin: Pool;
  let pool: Pool;
  let chat: ChatService;

  const ids = { an: randomUUID(), binh: randomUUID(), chi: randomUUID() };
  const an = principal(ids.an, 'An');
  const binh = principal(ids.binh, 'Binh');
  const chi = principal(ids.chi, 'Chi');
  const rejects = async (promise: Promise<unknown>, status: number) => {
    const error = await promise.then(() => null, (e: { getStatus?: () => number }) => e);
    expect(error).not.toBeNull();
    expect(error?.getStatus?.()).toBe(status);
  };
  const signals = async () =>
    (await pool.query<{ payload: { payload: Record<string, unknown> } }>(`SELECT payload FROM integration_schema.outbox_events WHERE event_type = 'core.chat.changed' ORDER BY occurred_at, id`)).rows.map((row) => row.payload.payload);
  /** Mốc của `who` như `viewer` thấy trong danh sách thành viên của cuộc. */
  const watermark = async (viewer: TenantUserPrincipal, conversationId: string, who: string) =>
    (await chat.messages(viewer, conversationId, {})).members.find((member) => member.userId === who);

  beforeAll(async () => {
    const url = new URL(process.env.CORE_CHAT_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = new Pool({ connectionString: url.toString(), max: 1 });
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = `/${databaseName}`;
    pool = new Pool({ connectionString: url.toString(), max: 4 });
    const root = resolve(process.cwd(), '../../../migrations');
    await pool.query(await readFile(resolve(root, 'tenant/0001-integration.sql'), 'utf8'));
    for (const migration of TENANT_CORE_MIGRATIONS) {
      await pool.query(await readFile(resolve(root, migration.path), 'utf8'));
      // Migration chạy lại được.
      if (migration.version === '0049-chat-user-settings') await pool.query(await readFile(resolve(root, migration.path), 'utf8'));
    }
    for (const [key, id] of Object.entries(ids)) {
      await pool.query(`INSERT INTO core_schema.users (id, username, full_name, email, password_hash, status, is_active) VALUES ($1, $2, $2, $2, 'x', 'active', true)`, [id, `${key}@test.local`]);
    }
    // Cuộc 'company' cũ (tenant chưa chạy migration 0080): máy chủ không còn tự tạo cuộc chung nên dựng sẵn để thử các nhánh cũ.
    await pool.query(`INSERT INTO chat_schema.conversations (kind, created_by) VALUES ('company', $1)`, [ids.an]);
    chat = new ChatService(new TestDatabases(pool) as unknown as ChatDatabases, storage, () => new Date());
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  beforeEach(async () => {
    await pool.query('DELETE FROM integration_schema.outbox_events');
  });

  it('mặc định không ẩn; đổi được và chỉ đổi của chính mình; giá trị sai bị từ chối', async () => {
    expect(await chat.getSettings(an)).toEqual({ hideReadReceipts: false, hidePresence: false });
    expect(await chat.updateSettings(an, { hideReadReceipts: true })).toEqual({ hideReadReceipts: true, hidePresence: false });
    expect(await chat.getSettings(an)).toEqual({ hideReadReceipts: true, hidePresence: false });
    expect(await chat.getSettings(binh)).toEqual({ hideReadReceipts: false, hidePresence: false });
    await rejects(chat.updateSettings(an, { hideReadReceipts: 'true' } as never), 400);
    await rejects(chat.updateSettings(an, { hidePresence: 1 } as never), 400);
    await rejects(chat.updateSettings(an, {} as never), 400);
    expect(await chat.updateSettings(an, { hideReadReceipts: false })).toEqual({ hideReadReceipts: false, hidePresence: false });
  });

  it('ẩn trạng thái hoạt động: chỉ đổi trường được gửi, phát sự kiện cho realtime khi đổi thật, danh sách ẩn cho realtime', async () => {
    const privacy = async () =>
      (await pool.query<{ payload: { payload: Record<string, unknown> } }>(`SELECT payload FROM integration_schema.outbox_events WHERE event_type = 'core.presence.privacy-changed' ORDER BY occurred_at, id`)).rows.map((row) => row.payload.payload);
    await chat.updateSettings(chi, { hideReadReceipts: true });
    expect(await chat.updateSettings(chi, { hidePresence: true })).toEqual({ hideReadReceipts: true, hidePresence: true });
    // Bản app cũ chỉ gửi hideReadReceipts: không làm mất "ẩn trạng thái hoạt động".
    expect(await chat.updateSettings(chi, { hideReadReceipts: false })).toEqual({ hideReadReceipts: false, hidePresence: true });
    expect(await chat.presenceHiddenUserIds(TENANT)).toEqual([ids.chi]);
    expect(await privacy()).toEqual([{ userId: ids.chi, hidden: true }]);
    // Gửi lại cùng giá trị: không phát thêm.
    await chat.updateSettings(chi, { hidePresence: true });
    expect(await privacy()).toHaveLength(1);
    await chat.updateSettings(chi, { hidePresence: false });
    expect(await privacy()).toEqual([{ userId: ids.chi, hidden: true }, { userId: ids.chi, hidden: false }]);
    expect(await chat.presenceHiddenUserIds(TENANT)).toEqual([]);
  });

  it('đổi cài đặt phát `prefs.changed` cho chính người đổi (các thiết bị khác), người khác không biết', async () => {
    await chat.updateSettings(binh, { hideReadReceipts: true });
    const changed = (await signals()).filter((payload) => payload.change === 'prefs.changed');
    expect(changed).toHaveLength(1);
    expect(changed[0]?.recipientUserIds).toEqual([ids.binh]);
    expect(changed[0]?.conversationId).toBe('00000000-0000-0000-0000-000000000000');
    await chat.updateSettings(binh, { hideReadReceipts: false });
  });

  it('A bật ẩn: A đọc tin của B thì B chỉ thấy "Đã nhận" (không có mốc đọc của A), A vẫn thấy mốc của mình; tắt ẩn thì B thấy mốc đọc', async () => {
    const direct = await chat.openDirect(binh, ids.an);
    await chat.updateSettings(an, { hideReadReceipts: true });
    const sent = await chat.send(binh, direct.id, { body: 'Họp lúc 9h nhé' });
    // A mở danh sách (đã nhận) rồi đọc tin.
    await chat.conversations(an);
    await chat.markRead(an, direct.id, sent.message.id);
    const seenByB = await watermark(binh, direct.id, ids.an);
    expect(seenByB?.lastReadAt).toBeNull();
    expect(Date.parse(seenByB?.lastDeliveredAt ?? '')).toBeGreaterThanOrEqual(Date.parse(sent.message.createdAt));
    // Chính A vẫn thấy mốc đọc của mình và số chưa đọc của A về 0.
    const seenByA = await watermark(an, direct.id, ids.an);
    expect(Date.parse(seenByA?.lastReadAt ?? '')).toBeGreaterThanOrEqual(Date.parse(sent.message.createdAt));
    expect((await chat.conversations(an)).items.find((item) => item.id === direct.id)?.unreadCount).toBe(0);
    // Không đối ứng: A vẫn thấy B đã đọc tin của A.
    const reply = await chat.send(an, direct.id, { body: 'Ok' });
    await chat.markRead(binh, direct.id, reply.message.id);
    expect(Date.parse((await watermark(an, direct.id, ids.binh))?.lastReadAt ?? '')).toBeGreaterThanOrEqual(Date.parse(reply.message.createdAt));
    // Tắt ẩn: B thấy mốc đọc của A trở lại.
    await chat.updateSettings(an, { hideReadReceipts: false });
    const after = await watermark(binh, direct.id, ids.an);
    expect(Date.parse(after?.lastReadAt ?? '')).toBeGreaterThanOrEqual(Date.parse(sent.message.createdAt));
  });

  it('người đã ẩn đọc tin không phát tín hiệu "đã xem" cho người khác; bình thường thì có', async () => {
    await chat.updateSettings(an, { hideReadReceipts: true });
    const direct = await chat.openDirect(an, ids.chi);
    const first = await chat.send(chi, direct.id, { body: 'Chào An' });
    await pool.query('DELETE FROM integration_schema.outbox_events');
    await chat.markRead(an, direct.id, first.message.id);
    expect((await signals()).filter((payload) => payload.change === 'read')).toHaveLength(0);
    await chat.updateSettings(an, { hideReadReceipts: false });
    const second = await chat.send(chi, direct.id, { body: 'Chào lại' });
    await pool.query('DELETE FROM integration_schema.outbox_events');
    await chat.markRead(an, direct.id, second.message.id);
    expect((await signals()).filter((payload) => payload.change === 'read')).toHaveLength(1);
  });

  it('nhóm: chỉ người đã bật ẩn bị ẩn mốc đọc, người khác vẫn hiện; "đọc tất cả" của người ẩn không báo đã xem', async () => {
    const group = await chat.createGroup(binh, { title: 'Nhóm thử', memberIds: [ids.an, ids.chi] });
    await chat.updateSettings(an, { hideReadReceipts: true });
    const sent = await chat.send(binh, group.id, { body: 'Cả nhóm xem giúp' });
    await chat.conversations(an);
    await chat.conversations(chi);
    await chat.markRead(an, group.id, sent.message.id);
    await chat.markRead(chi, group.id, sent.message.id);
    expect((await watermark(binh, group.id, ids.an))?.lastReadAt).toBeNull();
    expect((await watermark(binh, group.id, ids.chi))?.lastReadAt).not.toBeNull();
    await pool.query('DELETE FROM integration_schema.outbox_events');
    const another = await chat.send(binh, group.id, { body: 'Tin nữa' });
    await pool.query('DELETE FROM integration_schema.outbox_events');
    await chat.markAllRead(an);
    expect((await signals()).filter((payload) => payload.change === 'read')).toHaveLength(0);
    expect(another.message.id).toBeTruthy();
    await chat.updateSettings(an, { hideReadReceipts: false });
  });

  it('cuộc chung toàn công ty: người đã ẩn không có trong danh sách người đã đọc', async () => {
    const company = await chat.company(an);
    const sent = await chat.send(binh, company.id, { body: 'Thông báo chung' });
    await chat.updateSettings(an, { hideReadReceipts: true });
    await chat.markRead(an, company.id, sent.message.id);
    await chat.markRead(chi, company.id, sent.message.id);
    const readers = (await chat.messages(binh, company.id, {})).members.map((member) => member.userId);
    expect(readers).toContain(ids.chi);
    expect(readers).not.toContain(ids.an);
    // Người đã ẩn vẫn thấy mình trong danh sách của chính mình.
    expect((await chat.messages(an, company.id, {})).members.map((member) => member.userId)).toContain(ids.an);
    await chat.updateSettings(an, { hideReadReceipts: false });
  });

  it('tenant chưa chạy migration 0049: đọc trả mặc định, ghi trả 503, mốc đọc hiện như cũ', async () => {
    await pool.query('ALTER TABLE chat_schema.user_settings RENAME TO user_settings_off');
    try {
      const fresh = new ChatService(new TestDatabases(pool) as unknown as ChatDatabases, storage, () => new Date());
      const direct = await fresh.openDirect(an, ids.binh);
      const sent = await fresh.send(binh, direct.id, { body: 'Chưa có bảng' });
      await fresh.conversations(an);
      await fresh.markRead(an, direct.id, sent.message.id);
      expect(await fresh.getSettings(an)).toEqual({ hideReadReceipts: false, hidePresence: false });
      await rejects(fresh.updateSettings(an, { hideReadReceipts: true }), 503);
      expect((await fresh.messages(binh, direct.id, {})).members.find((member) => member.userId === ids.an)?.lastReadAt).not.toBeNull();
    } finally {
      await pool.query('ALTER TABLE chat_schema.user_settings_off RENAME TO user_settings');
    }
  });

  it('tenant chưa chạy migration 0094: vẫn đọc/ghi "đã xem", đổi trạng thái hoạt động trả 503, danh sách ẩn rỗng', async () => {
    await pool.query('ALTER TABLE chat_schema.user_settings RENAME COLUMN hide_presence TO hide_presence_off');
    try {
      const fresh = new ChatService(new TestDatabases(pool) as unknown as ChatDatabases, storage, () => new Date());
      expect(await fresh.updateSettings(binh, { hideReadReceipts: true })).toEqual({ hideReadReceipts: true, hidePresence: false });
      await rejects(fresh.updateSettings(binh, { hidePresence: true }), 503);
      expect(await fresh.presenceHiddenUserIds(TENANT)).toEqual([]);
      await fresh.updateSettings(binh, { hideReadReceipts: false });
    } finally {
      await pool.query('ALTER TABLE chat_schema.user_settings RENAME COLUMN hide_presence_off TO hide_presence');
    }
  });
});
