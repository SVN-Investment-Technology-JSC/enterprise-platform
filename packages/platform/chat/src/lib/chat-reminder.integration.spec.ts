import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement/migrations';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { Pool, type PoolClient } from 'pg';
import { ChatReminderService } from './chat-reminder.service.js';
import { chatReminderReady, sweepChatReminders } from './chat-reminder-sweep.js';
import { ChatService, type ChatDatabases, type ChatStorage } from './chat.service.js';

const integration = process.env.CORE_CHAT_TEST_ADMIN_URL ? describe : describe.skip;
const TENANT = '33333333-3333-4333-8333-333333333333';
const REMINDER_MIGRATION = '0025-chat-reminders';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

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

function principal(userId: string, displayName: string): TenantUserPrincipal {
  return {
    kind: 'tenant-user',
    userId,
    sessionId: randomUUID(),
    email: `${displayName}@test.local`,
    displayName,
    roles: [],
    permissions: [],
    tenantId: TENANT,
    tenantSlug: 'test',
    membershipId: userId,
  };
}

integration('Nhắc hẹn trong chat nội bộ của core (PostgreSQL)', () => {
  const suffix = randomUUID().replace(/-/g, '');
  const ids = { an: randomUUID(), binh: randomUUID(), chi: randomUUID(), ngoai: randomUUID() };
  const an = principal(ids.an, 'An');
  const binh = principal(ids.binh, 'Binh');
  const chi = principal(ids.chi, 'Chi');
  const ngoai = principal(ids.ngoai, 'Ngoai');
  const names: Record<string, string> = { an: 'An', binh: 'Binh', chi: 'Chi', ngoai: 'Ngoai' };

  let admin: Pool;
  let pool: Pool;
  let legacyPool: Pool;
  let chat: ChatService;
  const clock = new Date('2026-12-02T03:00:00.000Z');
  let reminders: ReminderServiceHandle;
  let legacyReminders: ReminderServiceHandle;
  const storage = {} as ChatStorage;
  type ReminderServiceHandle = ChatReminderService;

  const rejects = async (promise: Promise<unknown>, status: number) => {
    const error = await promise.then(() => null, (e: { getStatus?: () => number }) => e);
    expect(error).not.toBeNull();
    expect(error?.getStatus?.()).toBe(status);
  };
  const outbox = async () =>
    (await pool.query<{ payload: { payload: Record<string, unknown> } }>(
      `SELECT payload FROM integration_schema.outbox_events WHERE event_type = 'core.chat.reminder.due' ORDER BY occurred_at, id`,
    )).rows.map((row) => row.payload.payload);
  const clearOutbox = () => pool.query('DELETE FROM integration_schema.outbox_events');
  const at = (offsetMs: number) => new Date(clock.getTime() + offsetMs).toISOString();

  async function createDatabase(name: string, includeReminders: boolean): Promise<Pool> {
    const url = new URL(process.env.CORE_CHAT_TEST_ADMIN_URL as string);
    await admin.query(`CREATE DATABASE "${name}"`);
    url.pathname = `/${name}`;
    const created = new Pool({ connectionString: url.toString(), max: 4 });
    const root = resolve(process.cwd(), '../../../migrations');
    await created.query(await readFile(resolve(root, 'tenant/0001-integration.sql'), 'utf8'));
    for (const migration of TENANT_CORE_MIGRATIONS) {
      if (!includeReminders && migration.version === REMINDER_MIGRATION) continue;
      await created.query(await readFile(resolve(root, migration.path), 'utf8'));
    }
    for (const [key, id] of Object.entries(ids)) {
      await created.query(
        `INSERT INTO core_schema.users (id, username, full_name, email, password_hash, status, is_active)
         VALUES ($1, $2, $3, $2, 'x', 'active', true)`,
        [id, `${key}@test.local`, names[key]],
      );
    }
    return created;
  }

  beforeAll(async () => {
    const url = new URL(process.env.CORE_CHAT_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = new Pool({ connectionString: url.toString(), max: 1 });
    pool = await createDatabase(`core_chat_remind_${suffix}`, true);
    legacyPool = await createDatabase(`core_chat_remind_legacy_${suffix}`, false);
    // Cuộc 'company' cũ (tenant chưa chạy migration 0080): máy chủ không còn tự tạo cuộc chung nên dựng sẵn để thử các nhánh cũ.
    await pool.query(`INSERT INTO chat_schema.conversations (kind, created_by) VALUES ('company', $1)`, [ids.an]);
    chat = new ChatService(new TestDatabases(pool) as unknown as ChatDatabases, storage);
    reminders = new ChatReminderService(new TestDatabases(pool) as unknown as ChatDatabases, () => clock);
    legacyReminders = new ChatReminderService(new TestDatabases(legacyPool) as unknown as ChatDatabases, () => clock);
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await legacyPool?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "core_chat_remind_${suffix}" WITH (FORCE)`);
      await admin.query(`DROP DATABASE IF EXISTS "core_chat_remind_legacy_${suffix}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  it('tạo, liệt kê, sửa, hoàn thành và xoá nhắc hẹn trong nhóm', async () => {
    const group = await chat.createGroup(an, { title: 'Nhóm kế toán', memberIds: [ids.binh, ids.chi] });
    const created = await reminders.create(an, group.id, { title: '  Họp   giao ban ', remindAt: at(2 * HOUR), repeat: 'WEEKLY', audience: 'ALL' });
    expect(created).toMatchObject({ title: 'Họp giao ban', repeat: 'WEEKLY', audience: 'ALL', done: false, fired: false, canManage: true });

    // Thành viên khác thấy nhắc gửi cho mọi người nhưng không sửa được.
    const seen = await reminders.list(binh, group.id);
    expect(seen.reminders.map((r) => r.id)).toEqual([created.id]);
    expect(seen.reminders[0]?.canManage).toBe(false);
    await rejects(reminders.update(binh, created.id, { title: 'Đổi' }), 403);
    await rejects(reminders.remove(binh, created.id), 403);

    const renamed = await reminders.update(an, created.id, { title: 'Họp giao ban tuần' });
    expect(renamed.title).toBe('Họp giao ban tuần');
    const done = await reminders.update(an, created.id, { done: true });
    expect(done.done).toBe(true);
    const reopened = await reminders.update(an, created.id, { done: false });
    expect(reopened.done).toBe(false);

    await reminders.remove(an, created.id);
    expect((await reminders.list(an, group.id)).reminders).toEqual([]);
  });

  it('nhắc "chỉ mình tôi" không lộ cho người khác, người ngoài hội thoại không đụng được', async () => {
    const direct = await chat.openDirect(an, ids.binh);
    const mine = await reminders.create(an, direct.id, { title: 'Chuyện riêng', remindAt: at(HOUR) });
    expect(mine.audience).toBe('SELF');
    expect((await reminders.list(binh, direct.id)).reminders).toEqual([]);
    await rejects(reminders.update(binh, mine.id, { title: 'x' }), 404);
    await rejects(reminders.remove(binh, mine.id), 404);
    await rejects(reminders.list(ngoai, direct.id), 404);
    await rejects(reminders.create(ngoai, direct.id, { title: 'Lén', remindAt: at(HOUR) }), 404);
    await rejects(reminders.update(ngoai, mine.id, { title: 'x' }), 404);
  });

  it('kiểm tra đầu vào: rỗng, quá dài, giờ quá khứ, lặp sai, tin không thuộc hội thoại, cuộc chung chỉ gửi cho mình', async () => {
    const direct = await chat.openDirect(an, ids.chi);
    const other = await chat.openDirect(an, ids.binh);
    const sent = (await chat.send(an, other.id, { body: 'tin ở cuộc khác' })).message;
    await rejects(reminders.create(an, direct.id, { title: '   ', remindAt: at(HOUR) }), 400);
    await rejects(reminders.create(an, direct.id, { title: 'x'.repeat(201), remindAt: at(HOUR) }), 400);
    await rejects(reminders.create(an, direct.id, { title: 'Quá khứ', remindAt: at(-HOUR) }), 400);
    await rejects(reminders.create(an, direct.id, { title: 'Sai giờ', remindAt: 'không phải giờ' }), 400);
    await rejects(reminders.create(an, direct.id, { title: 'Quá xa', remindAt: at(6 * 365 * DAY) }), 400);
    await rejects(reminders.create(an, direct.id, { title: 'Sai lặp', remindAt: at(HOUR), repeat: 'YEARLY' }), 400);
    await rejects(reminders.create(an, direct.id, { title: 'Sai đối tượng', remindAt: at(HOUR), audience: 'EVERYONE' }), 400);
    await rejects(reminders.create(an, direct.id, { title: 'Tin lạ', remindAt: at(HOUR), messageId: sent.id }), 400);
    const company = await chat.company(an);
    await rejects(reminders.create(an, company.id, { title: 'Cả công ty', remindAt: at(HOUR), audience: 'ALL' }), 400);
    const own = await reminders.create(an, company.id, { title: 'Riêng tôi ở cuộc chung', remindAt: at(HOUR) });
    expect(own.audience).toBe('SELF');
    // Lặp mà giờ gốc đã qua thì bắt đầu từ lần kế tiếp.
    const past = await reminders.create(an, direct.id, { title: 'Hằng ngày 8h', remindAt: at(-DAY + HOUR), repeat: 'DAILY' });
    expect(new Date(past.remindAt).getTime()).toBeGreaterThan(clock.getTime());
    // Đổi giờ thì đặt lại trạng thái.
    const moved = await reminders.update(an, past.id, { remindAt: at(5 * HOUR) });
    expect(moved.remindAt).toBe(at(5 * HOUR));
  });

  it('tạo từ một tin: giữ liên kết tin', async () => {
    const direct = await chat.openDirect(an, ids.binh);
    const message = (await chat.send(an, direct.id, { body: 'Nhớ gửi báo giá' })).message;
    const created = await reminders.create(an, direct.id, { title: 'Nhớ gửi báo giá', remindAt: at(3 * HOUR), messageId: message.id });
    expect(created.messageId).toBe(message.id);
  });

  it('worker: đến giờ thì phát đúng một sự kiện cho đúng người, không gửi lặp; nhắc lặp dời sang lần kế', async () => {
    await pool.query('DELETE FROM chat_schema.reminders');
    await clearOutbox();
    const group = await chat.createGroup(an, { title: 'Nhóm sweep', memberIds: [ids.binh, ids.chi] });
    await chat.leave(chi, group.id);
    const everyone = await reminders.create(an, group.id, { title: 'Nhắc cả nhóm', remindAt: at(HOUR), audience: 'ALL' });
    const onlyMe = await reminders.create(binh, group.id, { title: 'Nhắc riêng Bình', remindAt: at(HOUR) });
    const later = await reminders.create(an, group.id, { title: 'Chưa tới', remindAt: at(3 * HOUR), audience: 'ALL' });
    const daily = await reminders.create(an, group.id, { title: 'Hằng ngày', remindAt: at(HOUR), repeat: 'DAILY', audience: 'SELF' });

    // Chưa tới giờ: không phát gì.
    expect((await sweepChatReminders(pool, TENANT, new Date(clock.getTime()))).reminders).toBe(0);

    const due = new Date(clock.getTime() + HOUR + 30_000);
    expect((await sweepChatReminders(pool, TENANT, due)).reminders).toBe(3);
    const events = await outbox();
    const byTitle = Object.fromEntries(events.map((e) => [e['title'] as string, e]));
    expect(Object.keys(byTitle).sort()).toEqual(['Hằng ngày', 'Nhắc cả nhóm', 'Nhắc riêng Bình']);
    // Gửi cho mọi người ĐANG ở trong nhóm (Chi đã rời nên không nhận).
    expect((byTitle['Nhắc cả nhóm']?.['recipientUserIds'] as string[]).sort()).toEqual([ids.an, ids.binh].sort());
    expect(byTitle['Nhắc riêng Bình']?.['recipientUserIds']).toEqual([ids.binh]);
    expect(byTitle['Hằng ngày']?.['recipientUserIds']).toEqual([ids.an]);
    expect(byTitle['Nhắc cả nhóm']).toMatchObject({ conversationTitle: 'Nhóm sweep', conversationId: group.id, deepLink: `/chat/${group.id}` });

    // Quét lại ngay: không gửi trùng.
    expect((await sweepChatReminders(pool, TENANT, due)).reminders).toBe(0);
    expect(await outbox()).toHaveLength(3);

    // Nhắc không lặp ở lại trạng thái "đã đến giờ"; nhắc lặp dời sang lần kế (ngày hôm sau), chưa đến giờ.
    const listed = (await reminders.list(an, group.id)).reminders;
    expect(listed.find((r) => r.id === everyone.id)).toMatchObject({ fired: true, done: false });
    expect(listed.find((r) => r.id === later.id)?.fired).toBe(false);
    const dailyNow = listed.find((r) => r.id === daily.id);
    expect(dailyNow?.fired).toBe(false);
    expect(new Date(dailyNow?.remindAt as string).getTime()).toBe(clock.getTime() + HOUR + DAY);
    expect(onlyMe.id).toBeTruthy();

    // Hoàn thành thì không còn nhắc nữa; lần lặp kế tiếp đến giờ lại phát.
    await reminders.update(an, everyone.id, { done: true });
    expect((await sweepChatReminders(pool, TENANT, new Date(due.getTime() + DAY))).reminders).toBe(2);
    expect((await outbox()).filter((e) => e['title'] === 'Hằng ngày')).toHaveLength(2);
    expect((await outbox()).filter((e) => e['title'] === 'Chưa tới')).toHaveLength(1);
  });

  it('worker ngừng lâu: nhắc lặp chỉ phát một lần rồi trở lại đúng nhịp, không dồn', async () => {
    await pool.query('DELETE FROM chat_schema.reminders');
    await clearOutbox();
    const direct = await chat.openDirect(an, ids.chi);
    const daily = await reminders.create(an, direct.id, { title: 'Uống thuốc', remindAt: at(HOUR), repeat: 'DAILY' });
    const afterOutage = new Date(clock.getTime() + 10 * DAY + 2 * HOUR);
    expect((await sweepChatReminders(pool, TENANT, afterOutage)).reminders).toBe(1);
    const next = (await reminders.list(an, direct.id)).reminders.find((r) => r.id === daily.id);
    expect(new Date(next?.remindAt as string).getTime()).toBe(clock.getTime() + 11 * DAY + HOUR);
  });

  it('tenant chưa chạy migration 0025: danh sách rỗng, tạo trả 503, worker bỏ qua', async () => {
    expect(await chatReminderReady(legacyPool)).toBe(false);
    expect(await chatReminderReady(pool)).toBe(true);
    const legacyChat = new ChatService(new TestDatabases(legacyPool) as unknown as ChatDatabases, storage);
    const direct = await legacyChat.openDirect(an, ids.binh);
    expect((await legacyReminders.list(an, direct.id)).reminders).toEqual([]);
    await rejects(legacyReminders.create(an, direct.id, { title: 'x', remindAt: at(HOUR) }), 503);
  });
});
