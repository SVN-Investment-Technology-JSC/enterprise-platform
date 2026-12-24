import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { CHAT_MENTION_ALL_ID } from '@enterprise-platform/contracts-chat';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement/migrations';
import { Pool, type PoolClient } from 'pg';
import { ChatService, type ChatDatabases, type ChatStorage } from './chat.service.js';

const integration = process.env.CORE_CHAT_TEST_ADMIN_URL ? describe : describe.skip;
const TENANT = '11111111-1111-4111-8111-111111111111';
const MIGRATION = '0080-chat-nhom-chung-thanh-vien';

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

function principal(userId: string, name: string, extra: Partial<TenantUserPrincipal> = {}): TenantUserPrincipal {
  return { kind: 'tenant-user', userId, sessionId: randomUUID(), email: `${name}@test.local`, displayName: name, roles: [], permissions: [], tenantId: TENANT, tenantSlug: 'test', membershipId: userId, ...extra };
}

/**
 * Migration 0080 (cuộc 'company' thành nhóm chung có thành viên) và luật của nhóm chung trên PostgreSQL thật: không tự tạo cuộc chung,
 * nhân viên mới không tự vào, thành viên thường thêm người thành yêu cầu chờ duyệt, người có quyền quản lý cuộc chung như phó nhóm.
 */
integration('Nhóm chung toàn công ty (migration 0080, PostgreSQL)', () => {
  const databaseName = `core_chat_cty_${randomUUID().replace(/-/g, '')}`;
  const root = resolve(process.cwd(), '../../../migrations');
  let admin: Pool;
  let pool: Pool;
  let chat: ChatService;
  let companyId: string;
  let oldMessageId: string;

  // an: vai trò tenant-admin; binh: vai trò có quyền core.chat.company.manage; chi: quyền gán trực tiếp; dung, giang, hoa: nhân viên;
  // off: đã nghỉ (có dòng thành viên cũ); em, phuc: nhân viên vào sau migration.
  const ids = { an: randomUUID(), binh: randomUUID(), chi: randomUUID(), dung: randomUUID(), giang: randomUUID(), hoa: randomUUID(), off: randomUUID(), em: randomUUID(), phuc: randomUUID() };
  const an = principal(ids.an, 'An', { roles: ['tenant-user', 'tenant-admin'], permissions: ['tenant.manage'] });
  const dung = principal(ids.dung, 'Dung');
  const giang = principal(ids.giang, 'Giang');
  const em = principal(ids.em, 'Em');
  // Hoa được cấp quyền quản lý cuộc chung trên web SAU khi chuyển: trong DB vẫn là thành viên thường.
  const hoaManager = principal(ids.hoa, 'Hoa', { permissions: ['core.chat.company.manage'] });

  const rejects = async (promise: Promise<unknown>, status: number) => {
    const error = await promise.then(() => null, (e: { getStatus?: () => number }) => e);
    expect(error).not.toBeNull();
    expect(error?.getStatus?.()).toBe(status);
  };
  const members = async () =>
    new Map(
      (await pool.query<{ user_id: string; role: string; left_at: Date | null; muted: boolean }>(
        `SELECT user_id, role, left_at, muted FROM chat_schema.members WHERE conversation_id = $1`,
        [companyId],
      )).rows.map((row) => [row.user_id, row]),
    );
  const outbox = async (type: string) =>
    (await pool.query<{ payload: { payload: Record<string, unknown> } }>(
      `SELECT payload FROM integration_schema.outbox_events WHERE event_type = $1 ORDER BY occurred_at, id`,
      [type],
    )).rows.map((row) => row.payload.payload);
  const addUser = (key: keyof typeof ids, status = 'active') =>
    pool.query(
      `INSERT INTO core_schema.users (id, username, full_name, email, password_hash, status, is_active) VALUES ($1, $2, $2, $2, 'x', $3, $4)`,
      [ids[key], `${key}@test.local`, status, status === 'active'],
    );

  beforeAll(async () => {
    const url = new URL(process.env.CORE_CHAT_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = new Pool({ connectionString: url.toString(), max: 1 });
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = `/${databaseName}`;
    pool = new Pool({ connectionString: url.toString(), max: 4 });
    await pool.query(await readFile(resolve(root, 'tenant/0001-integration.sql'), 'utf8'));
    for (const migration of TENANT_CORE_MIGRATIONS) {
      if (migration.version === MIGRATION) continue;
      await pool.query(await readFile(resolve(root, migration.path), 'utf8'));
    }
    for (const key of ['an', 'binh', 'chi', 'dung', 'giang', 'hoa'] as const) await addUser(key);
    await addUser('off', 'disabled');
    // Quyền: an là quản trị tenant, binh qua vai trò, chi gán trực tiếp.
    await pool.query(`INSERT INTO core_schema.user_roles (user_id, role_id) SELECT $1, id FROM core_schema.roles WHERE key = 'tenant-admin'`, [ids.an]);
    const permissionId = randomUUID();
    const roleId = randomUUID();
    await pool.query(`INSERT INTO core_schema.permissions (id, name) VALUES ($1, 'Quản lý chat chung')`, [permissionId]);
    await pool.query(`INSERT INTO core_schema.permission_actions (permission_id, action_key) VALUES ($1, 'core.chat.company.manage')`, [permissionId]);
    await pool.query(`INSERT INTO core_schema.roles (id, key, name) VALUES ($1, 'quan-ly-chat', 'Quản lý chat')`, [roleId]);
    await pool.query(`INSERT INTO core_schema.role_permissions (role_id, permission_id) VALUES ($1, $2)`, [roleId, permissionId]);
    await pool.query(`INSERT INTO core_schema.user_roles (user_id, role_id) VALUES ($1, $2)`, [ids.binh, roleId]);
    await pool.query(`INSERT INTO core_schema.user_permission_grants (user_id, action_key) VALUES ($1, 'core.chat.company.manage')`, [ids.chi]);

    // Cuộc 'company' cũ: không tên, có dòng thành viên của người từng đọc/tắt thông báo (cả người đã nghỉ) và một tin cũ.
    companyId = (
      await pool.query<{ id: string }>(
        `INSERT INTO chat_schema.conversations (kind, created_by, created_at) VALUES ('company', $1, now() - interval '30 days') RETURNING id`,
        [ids.an],
      )
    ).rows[0].id;
    await pool.query(`INSERT INTO chat_schema.members (conversation_id, user_id, role, muted) VALUES ($1, $2, 'member', true), ($1, $3, 'member', false)`, [companyId, ids.dung, ids.off]);
    oldMessageId = (
      await pool.query<{ id: string }>(
        `INSERT INTO chat_schema.messages (conversation_id, sender_id, body, created_at) VALUES ($1, $2, 'Thông báo cũ', now() - interval '1 day') RETURNING id`,
        [companyId, ids.giang],
      )
    ).rows[0].id;
    await pool.query(`UPDATE chat_schema.conversations SET last_message_at = now() - interval '1 day' WHERE id = $1`, [companyId]);

    const migration = TENANT_CORE_MIGRATIONS.find((item) => item.version === MIGRATION);
    if (!migration) throw new Error('Thiếu migration 0080 trong TENANT_CORE_MIGRATIONS');
    const sql = await readFile(resolve(root, migration.path), 'utf8');
    await pool.query(sql);
    // Chạy lại không đổi gì thêm.
    await pool.query(sql);
    // Nhân viên vào sau khi chuyển.
    await addUser('em');
    await addUser('phuc');
    chat = new ChatService(new TestDatabases(pool) as unknown as ChatDatabases, {} as ChatStorage, () => new Date());
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  it('migration: cuộc chung thành nhóm, đủ nhân viên đang hoạt động, người có quyền làm trưởng nhóm, bật duyệt thành viên', async () => {
    const row = (
      await pool.query<{ kind: string; title: string; company_wide: boolean; group_settings: Record<string, unknown> }>(
        `SELECT kind, title, company_wide, group_settings FROM chat_schema.conversations WHERE id = $1`,
        [companyId],
      )
    ).rows[0];
    expect(row).toMatchObject({ kind: 'group', title: 'Tất cả nội bộ', company_wide: true, group_settings: { joinApproval: true } });
    expect((await pool.query(`SELECT 1 FROM chat_schema.conversations WHERE kind = 'company'`)).rowCount).toBe(0);
    const list = await members();
    expect([...list.values()].filter((m) => m.left_at === null).map((m) => m.user_id).sort()).toEqual(
      [ids.an, ids.binh, ids.chi, ids.dung, ids.giang, ids.hoa].sort(),
    );
    expect([ids.an, ids.binh, ids.chi].map((id) => list.get(id)?.role)).toEqual(['owner', 'owner', 'owner']);
    expect([ids.dung, ids.giang, ids.hoa].map((id) => list.get(id)?.role)).toEqual(['member', 'member', 'member']);
    expect(list.get(ids.off)?.left_at).not.toBeNull();
    // Tuỳ chọn riêng của người đã có dòng thành viên giữ nguyên.
    expect(list.get(ids.dung)?.muted).toBe(true);
    // Nhóm chung luôn là nhóm.
    await expect(
      pool.query(`INSERT INTO chat_schema.conversations (kind, direct_key, created_by, company_wide) VALUES ('direct', 'a:b', $1, true)`, [ids.an]),
    ).rejects.toThrow(/ck_chat_conversations_company_wide/);
  });

  it('không ai có quyền thì người vào sớm nhất làm trưởng nhóm', async () => {
    const client = await pool.connect();
    try {
      // Thử trong giao dịch rồi bỏ: cuộc 'company' thứ hai và việc gỡ hết quyền không ảnh hưởng các ca sau.
      await client.query('BEGIN');
      const id = (await client.query<{ id: string }>(`INSERT INTO chat_schema.conversations (kind, created_by, created_at) VALUES ('company', $1, now() - interval '10 days') RETURNING id`, [ids.dung])).rows[0].id;
      await client.query(`DELETE FROM core_schema.user_permission_grants`);
      await client.query(`DELETE FROM core_schema.role_permissions`);
      await client.query(`DELETE FROM core_schema.user_roles`);
      await client.query(`UPDATE core_schema.users SET created_at = now() - interval '5 days' WHERE id = $1`, [ids.giang]);
      await client.query(await readFile(resolve(root, `tenant/core/${MIGRATION}.sql`), 'utf8'));
      const owners = await client.query<{ user_id: string }>(
        `SELECT user_id FROM chat_schema.members WHERE conversation_id = $1 AND role = 'owner' AND left_at IS NULL`,
        [id],
      );
      expect(owners.rows.map((row) => row.user_id)).toEqual([ids.giang]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('danh sách: nhóm chung ghim đầu, gắn companyWide; lịch sử cũ vẫn đọc được; không tự tạo cuộc chung', async () => {
    const list = await chat.conversations(dung);
    expect(list.items[0]).toMatchObject({ id: companyId, kind: 'group', companyWide: true, title: 'Tất cả nội bộ', myRole: 'member', canManage: false, memberCount: 6 });
    expect((await chat.messages(giang, companyId, {})).messages.map((message) => message.id)).toContain(oldMessageId);
    expect((await chat.conversations(an)).items[0]).toMatchObject({ id: companyId, myRole: 'owner', canManage: true });
    // Nhân viên mới không tự vào, không có cuộc chung nào được tạo cho họ.
    expect((await chat.conversations(em)).items.some((item) => item.id === companyId)).toBe(false);
    expect((await pool.query(`SELECT 1 FROM chat_schema.conversations WHERE kind = 'company'`)).rowCount).toBe(0);
  });

  it('GET conversations/company: trả nhóm chung cho thành viên, 404 cho người ngoài (không tạo mới)', async () => {
    expect((await chat.company(dung)).id).toBe(companyId);
    await rejects(chat.company(em), 404);
    await rejects(chat.conversation(em, companyId), 404);
    expect((await pool.query(`SELECT 1 FROM chat_schema.conversations WHERE kind = 'company'`)).rowCount).toBe(0);
  });

  it('thành viên thường thêm người thành yêu cầu chờ duyệt; trưởng nhóm duyệt', async () => {
    const view = await chat.addMembers(dung, companyId, [ids.em]);
    expect(view.memberIds).not.toContain(ids.em);
    expect((await chat.groups.info(an, companyId)).joinRequests.map((request) => request.userId)).toEqual([ids.em]);
    await chat.groups.approveRequest(an, companyId, ids.em);
    expect((await chat.conversation(em, companyId)).myRole).toBe('member');
  });

  it('người được cấp quyền quản lý cuộc chung sau này: như phó nhóm (thêm, mời ra, duyệt), không giải tán/nhường quyền', async () => {
    const view = await chat.conversation(hoaManager, companyId);
    expect(view).toMatchObject({ myRole: 'deputy', canManage: true });
    // Không có quyền thì vẫn là thành viên thường.
    expect((await chat.conversation(principal(ids.hoa, 'Hoa'), companyId)).myRole).toBe('member');
    // Thêm thẳng, không qua duyệt.
    expect((await chat.addMembers(hoaManager, companyId, [ids.phuc])).memberIds).toContain(ids.phuc);
    // Mời ra thành viên thường, không mời được trưởng nhóm.
    await chat.removeMember(hoaManager, companyId, ids.phuc);
    await rejects(chat.removeMember(hoaManager, companyId, ids.an), 403);
    // Duyệt yêu cầu do thành viên thường gửi.
    await chat.addMembers(giang, companyId, [ids.phuc]);
    const info = await chat.groups.info(hoaManager, companyId);
    expect(info.joinRequests.map((request) => request.userId)).toEqual([ids.phuc]);
    await chat.groups.approveRequest(hoaManager, companyId, ids.phuc);
    expect((await chat.conversation(dung, companyId)).memberIds).toContain(ids.phuc);
    await rejects(chat.groups.dissolve(hoaManager, companyId), 403);
    // Trưởng nhóm, kể cả quản trị tenant, cũng không giải tán được nhóm chung.
    await rejects(chat.groups.dissolve(an, companyId), 403);
    await rejects(chat.groups.dissolve(principal(ids.binh, 'Binh'), companyId), 403);
    expect((await chat.conversation(dung, companyId)).memberIds).toContain(ids.dung);
    await rejects(chat.groups.transferOwner(hoaManager, companyId, ids.dung), 403);
    await rejects(chat.groups.setRole(hoaManager, companyId, ids.dung, 'deputy'), 403);
    // Vai trò trong DB không đổi.
    expect((await members()).get(ids.hoa)?.role).toBe('member');
  });

  it('đổi tên nhóm chung: chỉ người có quyền hoặc trưởng nhóm, kể cả khi thiết lập cho thành viên đổi', async () => {
    await rejects(chat.updateConversation(dung, companyId, { title: 'Tên lạ' }), 403);
    await chat.groups.setRole(an, companyId, ids.giang, 'deputy');
    await rejects(chat.updateConversation(giang, companyId, { title: 'Phó nhóm đổi' }), 403);
    expect((await chat.updateConversation(hoaManager, companyId, { title: 'SAVINA - CÔNG VIỆC' })).title).toBe('SAVINA - CÔNG VIỆC');
    expect((await chat.updateConversation(an, companyId, { title: 'Tất cả nội bộ' })).title).toBe('Tất cả nội bộ');
    await chat.groups.setRole(an, companyId, ids.giang, 'member');
  });

  it('@all và đang nhập chỉ tới thành viên của nhóm chung', async () => {
    await pool.query('DELETE FROM integration_schema.outbox_events');
    const sent = await chat.send(dung, companyId, { body: '@all họp nhé', mentions: [CHAT_MENTION_ALL_ID] });
    const [mention] = await outbox('core.chat.mention');
    expect(mention).toMatchObject({ messageId: sent.message.id, mentionAll: true });
    const everyone = (mention?.mentionedUserIds as string[]).slice().sort();
    const active = [...(await members()).values()].filter((m) => m.left_at === null && m.user_id !== ids.dung).map((m) => m.user_id).sort();
    expect(everyone).toEqual(active);
    expect(everyone).not.toContain(ids.off);
    const changed = await outbox('core.chat.changed');
    expect(changed.find((payload) => payload.change === 'message.created')).toMatchObject({ audience: 'members' });
    expect(await chat.typingRecipients(dung, companyId)).toMatchObject({ audience: 'members' });
  });
});
