import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement/migrations';
import { Pool, type PoolClient } from 'pg';
import { ChatAliasService, cleanAlias } from './chat-alias.service.js';
import type { ChatDatabases } from './chat.service.js';

const integration = process.env.CORE_CHAT_TEST_ADMIN_URL ? describe : describe.skip;
const TENANT = '22222222-2222-4222-8222-222222222222';
const ALIAS_MIGRATION = '0024-chat-contact-aliases';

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

describe('cleanAlias', () => {
  it('gọn khoảng trắng; rỗng hoặc null là xoá; quá dài hoặc ký tự điều khiển bị từ chối', () => {
    expect(cleanAlias('  An   kế toán ')).toBe('An kế toán');
    expect(cleanAlias('   ')).toBeNull();
    expect(cleanAlias(null)).toBeNull();
    expect(() => cleanAlias('x'.repeat(61))).toThrow(/tối đa 60/);
    expect(() => cleanAlias('a\u0007b')).toThrow();
    expect(() => cleanAlias(5)).toThrow();
  });
});

integration('Tên gợi nhớ của chat core (PostgreSQL)', () => {
  const suffix = randomUUID().replace(/-/g, '');
  const ids = { an: randomUUID(), binh: randomUUID(), nghi: randomUUID() };
  const an = principal(ids.an, 'An');
  const binh = principal(ids.binh, 'Binh');
  let admin: Pool;
  let pool: Pool;
  let legacyPool: Pool;
  let service: ChatAliasService;
  let legacyService: ChatAliasService;

  const rejects = async (promise: Promise<unknown>, status: number) => {
    const error = await promise.then(() => null, (e: { getStatus?: () => number }) => e);
    expect(error).not.toBeNull();
    expect(error?.getStatus?.()).toBe(status);
  };

  async function createDatabase(name: string, includeAlias: boolean): Promise<Pool> {
    const url = new URL(process.env.CORE_CHAT_TEST_ADMIN_URL as string);
    await admin.query(`CREATE DATABASE "${name}"`);
    url.pathname = `/${name}`;
    const created = new Pool({ connectionString: url.toString(), max: 4 });
    const root = resolve(process.cwd(), '../../../migrations');
    await created.query(await readFile(resolve(root, 'tenant/0001-integration.sql'), 'utf8'));
    for (const migration of TENANT_CORE_MIGRATIONS) {
      if (!includeAlias && migration.version === ALIAS_MIGRATION) continue;
      await created.query(await readFile(resolve(root, migration.path), 'utf8'));
    }
    for (const [key, id] of Object.entries(ids)) {
      await created.query(
        `INSERT INTO core_schema.users (id, username, full_name, email, password_hash, status, is_active)
         VALUES ($1, $2, $3, $2, 'x', $4, $5)`,
        [id, `${key}@test.local`, key, key === 'nghi' ? 'disabled' : 'active', key !== 'nghi'],
      );
    }
    return created;
  }

  beforeAll(async () => {
    const url = new URL(process.env.CORE_CHAT_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = new Pool({ connectionString: url.toString(), max: 1 });
    pool = await createDatabase(`core_chat_alias_${suffix}`, true);
    legacyPool = await createDatabase(`core_chat_alias_legacy_${suffix}`, false);
    service = new ChatAliasService(new TestDatabases(pool) as unknown as ChatDatabases);
    legacyService = new ChatAliasService(new TestDatabases(legacyPool) as unknown as ChatDatabases);
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await legacyPool?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "core_chat_alias_${suffix}" WITH (FORCE)`);
      await admin.query(`DROP DATABASE IF EXISTS "core_chat_alias_legacy_${suffix}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  it('đặt, đọc, đổi và xoá tên gợi nhớ; chỉ chủ của tên thấy', async () => {
    expect(await service.list(an)).toEqual({ aliases: [] });
    expect(await service.set(an, ids.binh.toUpperCase(), { alias: '  Bình   IT ' })).toEqual({ userId: ids.binh, alias: 'Bình IT' });
    expect((await service.list(an)).aliases).toEqual([{ userId: ids.binh, alias: 'Bình IT' }]);
    // Bình không thấy tên An đặt cho mình, và tên của An không ảnh hưởng tên Bình đặt cho An.
    expect(await service.list(binh)).toEqual({ aliases: [] });
    await service.set(binh, ids.an, { alias: 'An sếp' });
    expect((await service.list(binh)).aliases).toEqual([{ userId: ids.an, alias: 'An sếp' }]);
    expect((await service.list(an)).aliases).toEqual([{ userId: ids.binh, alias: 'Bình IT' }]);

    await service.set(an, ids.binh, { alias: 'Bình mới' });
    expect((await service.list(an)).aliases).toEqual([{ userId: ids.binh, alias: 'Bình mới' }]);
    expect(await service.set(an, ids.binh, { alias: '   ' })).toEqual({ userId: ids.binh, alias: null });
    expect(await service.list(an)).toEqual({ aliases: [] });
    // Xoá khi chưa có tên là thao tác an toàn.
    expect(await service.set(an, ids.binh, { alias: null })).toEqual({ userId: ids.binh, alias: null });
    expect((await service.list(binh)).aliases).toHaveLength(1);
  });

  it('từ chối: chính mình, người không hoạt động hoặc không tồn tại, id sai, thiếu trường, quá dài', async () => {
    await rejects(service.set(an, ids.an, { alias: 'Tôi' }), 400);
    await rejects(service.set(an, ids.nghi, { alias: 'Đã nghỉ' }), 404);
    await rejects(service.set(an, randomUUID(), { alias: 'Lạ' }), 404);
    await rejects(service.set(an, 'khong-phai-uuid', { alias: 'x' }), 400);
    await rejects(service.set(an, ids.binh, {}), 400);
    await rejects(service.set(an, ids.binh, null), 400);
    await rejects(service.set(an, ids.binh, { alias: 'x'.repeat(61) }), 400);
    expect((await service.list(an)).aliases).toEqual([]);
  });

  it('thay đổi tên gợi nhớ báo cho chính người đặt (prefs.changed), không báo ai khác', async () => {
    await pool.query('DELETE FROM integration_schema.outbox_events');
    await service.set(an, ids.binh, { alias: 'Bình kho' });
    const rows = await pool.query<{ payload: { payload: { change: string; recipientUserIds?: string[]; audience?: string } } }>(
      `SELECT payload FROM integration_schema.outbox_events WHERE event_type = 'core.chat.changed'`,
    );
    expect(rows.rows).toHaveLength(1);
    const signal = rows.rows[0].payload.payload;
    expect(signal.change).toBe('prefs.changed');
    expect(JSON.stringify(signal)).toContain(ids.an);
    expect(JSON.stringify(signal)).not.toContain(ids.binh);
    // Mốc cố định, không còn tự tạo cuộc chung toàn công ty để làm mốc.
    expect((signal as { conversationId?: string }).conversationId).toBe('00000000-0000-0000-0000-000000000000');
    expect((await pool.query(`SELECT 1 FROM chat_schema.conversations WHERE kind = 'company'`)).rowCount).toBe(0);
  });

  it('tenant chưa chạy migration 0024: danh sách rỗng, đặt tên trả 503', async () => {
    expect(await legacyService.list(an)).toEqual({ aliases: [] });
    await rejects(legacyService.set(an, ids.binh, { alias: 'Bình' }), 503);
  });
});
