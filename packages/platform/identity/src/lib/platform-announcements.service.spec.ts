import type { PlatformAdminPrincipal, SendPlatformAnnouncementRequest } from '@enterprise-platform/contracts-identity';
import { PLATFORM_ANNOUNCEMENT_PUBLISHED } from '@enterprise-platform/contracts-integration';
import { PlatformAnnouncementsService } from './platform-announcements.service.js';

const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';
const T3 = '33333333-3333-4333-8333-333333333333';
const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const admin: PlatformAdminPrincipal = {
  kind: 'platform-admin',
  userId: '99999999-9999-4999-8999-999999999999',
  sessionId: 's',
  email: 'root@svn.vn',
  displayName: 'Quản trị SVN',
  roles: [],
  permissions: [],
};

type Row = Record<string, unknown>;

/** DB nền tảng giả: doanh nghiệp đang hoạt động, bảng lịch sử, outbox, nhật ký; ghi nhận câu lệnh và giao dịch. */
function fakePool(tenants: { id: string; slug: string; name: string }[] = [
  { id: T1, slug: 'anphat', name: 'An Phát' },
  { id: T2, slug: 'savina', name: 'Savina' },
  { id: T3, slug: 'posotec', name: 'Posotec' },
]) {
  const announcements = new Map<string, Row>();
  const outbox: Row[] = [];
  const audits: unknown[][] = [];
  const statements: string[] = [];
  const query = async (sql: string, values: unknown[] = []) => {
    statements.push(sql.trim().split(/\s+/).slice(0, 2).join(' '));
    if (sql.includes('FROM tenancy_schema.tenants') && sql.includes("status = 'active'")) return { rows: tenants, rowCount: tenants.length };
    if (sql.includes('INSERT INTO subscription_schema.platform_announcements')) {
      if (announcements.has(String(values[0]))) return { rows: [], rowCount: 0 };
      announcements.set(String(values[0]), {
        id: values[0], kind: values[1], title: values[2], body: values[3], scope: values[4], tenant_ids: values[5],
        recipient_estimate: values[6], created_by: values[7], created_by_name: values[8], created_at: new Date('2026-12-25T02:00:00Z'),
      });
      return { rows: [{ id: values[0] }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO integration_schema.outbox_events')) {
      outbox.push({ id: values[0], aggregate_id: values[1], event_type: values[2], payload: JSON.parse(String(values[4])) });
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('audit_schema.audit_logs')) {
      audits.push(values);
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('FROM subscription_schema.platform_announcements a')) {
      const rows = (sql.includes('WHERE a.id = $1') ? [announcements.get(String(values[0]))].filter(Boolean) : [...announcements.values()]) as Row[];
      return {
        rows: rows.map((row) => ({
          ...row,
          tenant_count: (row.tenant_ids as string[]).length,
          tenants: tenants.filter((tenant) => (row.tenant_ids as string[]).includes(tenant.id)).map(({ id, name }) => ({ id, name })),
        })),
        rowCount: rows.length,
      };
    }
    if (sql.includes('FROM subscription_schema.platform_announcements')) {
      const row = announcements.get(String(values[0]));
      const visible = row && (row.tenant_ids as string[]).includes(String(values[1]));
      return { rows: visible ? [row] : [], rowCount: visible ? 1 : 0 };
    }
    return { rows: [], rowCount: 0 };
  };
  const client = { query, release: () => undefined };
  return { pool: { query, connect: async () => client } as never, announcements, outbox, audits, statements };
}

function counter(values: Record<string, number | Error>) {
  return {
    usage: async (tenantId: string) => {
      const value = values[tenantId];
      if (value instanceof Error) throw value;
      return { used: value ?? 0 };
    },
  };
}

const base: SendPlatformAnnouncementRequest = {
  id: ID,
  kind: 'maintenance',
  title: 'Bảo trì hệ thống 26/12',
  body: 'Hệ thống tạm dừng từ 22:00 đến 23:00.',
  scope: 'all',
};

describe('PlatformAnnouncementsService (thông báo hệ thống của Super admin)', () => {
  it('liệt kê doanh nghiệp nhận được kèm số người đang hoạt động; đếm lỗi thì null, không chặn', async () => {
    const { pool } = fakePool();
    const service = new PlatformAnnouncementsService(pool, counter({ [T1]: 12, [T2]: new Error('db down'), [T3]: 3 }));
    expect(await service.targets()).toEqual([
      { id: T1, slug: 'anphat', name: 'An Phát', activeUsers: 12 },
      { id: T2, slug: 'savina', name: 'Savina', activeUsers: null },
      { id: T3, slug: 'posotec', name: 'Posotec', activeUsers: 3 },
    ]);
  });

  it('gửi tất cả: một giao dịch ghi lịch sử, mỗi doanh nghiệp một sự kiện outbox (tenantId riêng) và nhật ký audit', async () => {
    const { pool, outbox, audits, statements } = fakePool();
    const service = new PlatformAnnouncementsService(pool, counter({ [T1]: 12, [T2]: 40, [T3]: 3 }));
    const sent = await service.send(base, admin);
    expect(sent).toMatchObject({ id: ID, scope: 'all', tenantCount: 3, recipientCount: 55, createdByName: 'Quản trị SVN', kind: 'maintenance' });
    expect(outbox).toHaveLength(3);
    expect(outbox.map((row) => (row.payload as { tenantId: string }).tenantId).sort()).toEqual([T1, T2, T3].sort());
    for (const row of outbox) {
      expect(row.event_type).toBe(PLATFORM_ANNOUNCEMENT_PUBLISHED);
      expect(row.aggregate_id).toBe(ID);
      expect(row.payload).toMatchObject({
        type: PLATFORM_ANNOUNCEMENT_PUBLISHED,
        version: 1,
        source: 'platform-core',
        correlationId: ID,
        payload: { announcementId: ID, kind: 'maintenance', title: base.title, body: base.body, actorUserId: null },
      });
    }
    expect(new Set(outbox.map((row) => row.id)).size).toBe(3);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toContain('platform.announcement.sent');
    expect(statements).toContain('BEGIN');
    expect(statements).toContain('COMMIT');
  });

  it('gửi lại cùng mã (bấm hai lần, mạng lỗi) trả bản đã gửi, không phát thêm sự kiện', async () => {
    const { pool, outbox, audits } = fakePool();
    const service = new PlatformAnnouncementsService(pool, counter({}));
    await service.send(base, admin);
    const again = await service.send({ ...base, title: 'Khác' }, admin);
    expect(again.title).toBe(base.title);
    expect(outbox).toHaveLength(3);
    expect(audits).toHaveLength(1);
  });

  it('chọn doanh nghiệp: chỉ phát tới doanh nghiệp đã chọn; doanh nghiệp không còn hoạt động thì báo lỗi, không ghi gì', async () => {
    const { pool, outbox, announcements } = fakePool();
    const service = new PlatformAnnouncementsService(pool, counter({ [T1]: 5, [T3]: new Error('x') }));
    const sent = await service.send({ ...base, scope: 'tenants', tenantIds: [T1, T3] }, admin);
    expect(sent.tenants.map((tenant) => tenant.name).sort()).toEqual(['An Phát', 'Posotec']);
    expect(sent.recipientCount).toBe(5);
    expect(outbox.map((row) => (row.payload as { tenantId: string }).tenantId).sort()).toEqual([T1, T3].sort());

    await expect(
      service.send({ ...base, id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', scope: 'tenants', tenantIds: ['44444444-4444-4444-8444-444444444444'] }, admin),
    ).rejects.toMatchObject({ response: { code: 'INVALID_INPUT' } });
    expect(announcements.size).toBe(1);
    expect(outbox).toHaveLength(2);
  });

  it('không có doanh nghiệp nào đang hoạt động thì không gửi', async () => {
    const { pool, outbox } = fakePool([]);
    const service = new PlatformAnnouncementsService(pool, counter({}));
    await expect(service.send(base, admin)).rejects.toMatchObject({ response: { code: 'INVALID_INPUT' } });
    expect(outbox).toHaveLength(0);
  });

  it('người dùng chỉ đọc được thông báo đã phát tới doanh nghiệp mình', async () => {
    const { pool } = fakePool();
    const service = new PlatformAnnouncementsService(pool, counter({}));
    await service.send({ ...base, scope: 'tenants', tenantIds: [T1] }, admin);
    expect(await service.viewForTenant(ID, T1)).toEqual({
      id: ID,
      kind: 'maintenance',
      title: base.title,
      body: base.body,
      createdAt: '2026-12-25T02:00:00.000Z',
    });
    await expect(service.viewForTenant(ID, T2)).rejects.toMatchObject({ status: 404 });
  });

  it('lịch sử: chưa chạy migration thì rỗng', async () => {
    const pool = { query: async () => Promise.reject(Object.assign(new Error('missing'), { code: '42P01' })) } as never;
    expect(await new PlatformAnnouncementsService(pool, counter({})).list()).toEqual([]);
  });
});
