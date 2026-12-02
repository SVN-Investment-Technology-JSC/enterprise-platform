import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement/migrations';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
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

/** Hiệu năng chat: "đã nhận" theo lô, làm mới đúng một cuộc, đếm nhắc tên bằng chỉ mục (PostgreSQL). */
integration('Chat nội bộ: tải danh sách và làm mới một cuộc (PostgreSQL)', () => {
  const databaseName = `core_chat_perf_${randomUUID().replace(/-/g, '')}`;
  let admin: Pool;
  let pool: Pool;
  let chat: ChatService;
  const ids = { an: randomUUID(), binh: randomUUID(), chi: randomUUID(), dung: randomUUID() };
  const an = principal(ids.an, 'An');
  const binh = principal(ids.binh, 'Bình');
  const chi = principal(ids.chi, 'Chi');
  const dung = principal(ids.dung, 'Dũng');

  const delivered = async () =>
    (
      await pool.query<{ payload: { payload: { conversationId: string; change: string; recipientUserIds: string[]; actorUserId: string } } }>(
        `SELECT payload FROM integration_schema.outbox_events WHERE event_type = 'core.chat.changed' ORDER BY occurred_at, id`,
      )
    ).rows
      .map((row) => row.payload.payload)
      .filter((payload) => payload.change === 'delivered');
  const clearOutbox = () => pool.query('DELETE FROM integration_schema.outbox_events');

  beforeAll(async () => {
    const url = new URL(process.env.CORE_CHAT_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = new Pool({ connectionString: url.toString(), max: 1 });
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = `/${databaseName}`;
    pool = new Pool({ connectionString: url.toString(), max: 4 });
    const root = resolve(process.cwd(), '../../../migrations');
    await pool.query(await readFile(resolve(root, 'tenant/0001-integration.sql'), 'utf8'));
    for (const migration of TENANT_CORE_MIGRATIONS) await pool.query(await readFile(resolve(root, migration.path), 'utf8'));
    for (const [key, id] of Object.entries(ids)) {
      await pool.query(
        `INSERT INTO core_schema.users (id, username, full_name, email, password_hash, status, is_active)
         VALUES ($1, $2, $3, $2, 'x', 'active', true)`,
        [id, `${key}@test.local`, key],
      );
    }
    chat = new ChatService(new TestDatabases(pool) as unknown as ChatDatabases, {} as ChatStorage, () => new Date());
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  beforeEach(async () => {
    await clearOutbox();
  });

  it('tải danh sách báo "đã nhận" cho nhiều cuộc cùng lúc: mỗi cuộc một tín hiệu tới đúng người gửi tin, gộp trong một lần ghi', async () => {
    const withBinh = await chat.openDirect(an, ids.binh);
    const withChi = await chat.openDirect(an, ids.chi);
    const group = await chat.createGroup(an, { title: 'Nhóm đo', memberIds: [ids.binh, ids.chi, ids.dung] });
    for (const conversation of [withBinh, withChi, group]) await chat.send(an, conversation.id, { body: `Chào ${conversation.id}` });
    await clearOutbox();

    await chat.conversations(chi);
    const signals = await delivered();
    // Chi thuộc cuộc 1-1 với An và nhóm; không thuộc cuộc An-Bình.
    expect(signals.map((signal) => signal.conversationId).sort()).toEqual([withChi.id, group.id].sort());
    for (const signal of signals) {
      expect(signal.actorUserId).toBe(ids.chi);
      expect(signal.recipientUserIds).not.toContain(ids.chi);
    }
    expect(signals.find((signal) => signal.conversationId === withChi.id)?.recipientUserIds).toEqual([ids.an]);
    // Chỉ NGƯỜI GỬI tin (An) cần biết "đã nhận" (dấu ✓✓ nằm trên tin của An): không báo cả nhóm.
    expect(signals.find((signal) => signal.conversationId === group.id)?.recipientUserIds).toEqual([ids.an]);

    // Đã nhận rồi thì tải lại không ghi gì thêm.
    await clearOutbox();
    await chat.conversations(chi);
    expect(await delivered()).toEqual([]);
  });

  it('"đã nhận" chỉ báo cho những người ĐÃ GỬI tin vừa được nhận (không báo cả nhóm); tin đã nhận rồi không báo lại', async () => {
    const group = await chat.createGroup(an, { title: 'Báo người gửi', memberIds: [ids.binh, ids.chi, ids.dung] });
    await chat.send(an, group.id, { body: 'An nói' });
    await chat.send(binh, group.id, { body: 'Bình nói' });
    await clearOutbox();

    await chat.conversation(chi, group.id);
    let signals = await delivered();
    expect(signals).toHaveLength(1);
    expect([...signals[0].recipientUserIds].sort()).toEqual([ids.an, ids.binh].sort());

    // Chỉ Dũng nói thêm: lần nhận kế tiếp của Chi chỉ báo cho Dũng.
    await chat.send(dung, group.id, { body: 'Dũng nói' });
    await clearOutbox();
    await chat.conversation(chi, group.id);
    signals = await delivered();
    expect(signals).toHaveLength(1);
    expect(signals[0].recipientUserIds).toEqual([ids.dung]);
  });

  it('làm mới MỘT cuộc cũng ghi "đã nhận" của cuộc đó, không đụng các cuộc khác', async () => {
    const withBinh = await chat.openDirect(an, ids.binh);
    const withDung = await chat.openDirect(an, ids.dung);
    const sentBinh = await chat.send(an, withBinh.id, { body: 'Gửi Bình' });
    await chat.send(an, withDung.id, { body: 'Gửi Dũng' });
    await clearOutbox();

    const view = await chat.conversation(binh, withBinh.id);
    // Cuộc An-Bình đã có tin từ phép thử trước (chưa đọc) cộng tin vừa gửi.
    expect(view.unreadCount).toBe(2);
    const signals = await delivered();
    expect(signals).toEqual([expect.objectContaining({ conversationId: withBinh.id, actorUserId: ids.binh, recipientUserIds: [ids.an] })]);
    const page = await chat.messages(an, withBinh.id);
    expect(page.members.find((member) => member.userId === ids.binh)?.lastDeliveredAt).toBe(sentBinh.message.createdAt);

    // Cuộc của Dũng chưa được Bình/Dũng nhận vì chưa ai tải nó.
    const dungMark = (await chat.messages(an, withDung.id)).members.find((member) => member.userId === ids.dung);
    expect(dungMark?.lastDeliveredAt).toBeNull();

    // Làm mới lại: không có gì mới để nhận, không tín hiệu thừa.
    await clearOutbox();
    await chat.conversation(binh, withBinh.id);
    expect(await delivered()).toEqual([]);
  });

  it('đếm tin chưa đọc có nhắc tên mình chỉ tính tin nhắc đúng mình (không lẫn tin nhắc người khác)', async () => {
    const group = await chat.createGroup(an, { title: 'Nhắc tên', memberIds: [ids.binh, ids.chi] });
    await chat.send(an, group.id, { body: 'Nhắc Bình', mentions: [ids.binh] });
    await chat.send(an, group.id, { body: 'Nhắc Chi', mentions: [ids.chi] });
    await chat.send(an, group.id, { body: 'Nhắc cả hai', mentions: [ids.binh, ids.chi] });
    await chat.send(an, group.id, { body: 'Không nhắc ai' });

    const forBinh = (await chat.conversations(binh)).items.find((item) => item.id === group.id);
    const forChi = (await chat.conversations(chi)).items.find((item) => item.id === group.id);
    expect(forBinh).toMatchObject({ unreadCount: 4, unreadMentionCount: 2 });
    expect(forChi).toMatchObject({ unreadCount: 4, unreadMentionCount: 2 });
  });

  it('giới hạn tần suất gửi: quá 60 tin trong 10 giây thì từ chối (429), sang cửa sổ mới thì gửi lại được; người khác không bị ảnh hưởng', async () => {
    let clock = new Date('2026-12-02T09:00:00.000Z');
    const limited = new ChatService(new TestDatabases(pool) as unknown as ChatDatabases, {} as ChatStorage, () => clock);
    const direct = await limited.openDirect(an, ids.binh);
    for (let index = 0; index < 60; index += 1) await limited.send(an, direct.id, { body: `tin ${index}` });
    const blocked = await limited.send(an, direct.id, { body: 'tin 61' }).then(() => null, (error: { getStatus?: () => number }) => error);
    expect(blocked?.getStatus?.()).toBe(429);
    // Người khác cùng lúc vẫn gửi được.
    await limited.send(binh, direct.id, { body: 'Bình trả lời' });
    clock = new Date(clock.getTime() + 10_001);
    await limited.send(an, direct.id, { body: 'tin sau khi hết cửa sổ' });
  });
});
