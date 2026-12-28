import { CONNECT_PERMISSIONS } from '@enterprise-platform/contracts-connect';
import { ConnectAccessLog, PLATFORM_ACCESS_AUDIT_ACTIONS, TENANT_ACCESS_AUDIT_ACTIONS, accessDevice } from './connect-access-log.js';
import type { ConnectDatabases } from './connect-deps.js';
import { ConnectMaintenance } from './connect-maintenance.js';
import { ConnectModeration, MODERATION_ACTIONS, reasonOrThrow } from './connect-moderation.service.js';
import type { ConnectPlatformStore } from './connect-platform-store.js';
import type { ConnectStaffService, StaffPrincipal } from './connect-staff.service.js';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TENANT = uuid(1);
const CUSTOMER = uuid(2);
const MESSAGE = uuid(3);
const CONV = uuid(4);
const STAFF = uuid(5);

type Rule = [RegExp, (params: readonly unknown[]) => readonly unknown[]];
interface Call {
  readonly sql: string;
  readonly params: readonly unknown[];
}

/** CSDL giả theo mẫu câu SQL: câu không khớp trả rỗng; ghi lại mọi câu đã chạy. `fail` ném lỗi PostgreSQL cho câu khớp. */
function fakeDb(rules: Rule[], fail?: { re: RegExp; code: string }) {
  const calls: Call[] = [];
  const db = {
    query: async (sql: string, params: readonly unknown[] = []) => {
      calls.push({ sql, params });
      if (fail && fail.re.test(sql)) throw Object.assign(new Error('pg'), { code: fail.code });
      for (const [re, rows] of rules) if (re.test(sql)) return { rows: rows(params), rowCount: rows(params).length };
      return { rows: [], rowCount: 0 };
    },
  };
  return { db, calls };
}

describe('Nhật ký truy cập (NĐ 147/2024)', () => {
  it('ghi một dòng: không bao giờ làm hỏng đăng nhập, DB chưa có bảng thì bỏ qua', async () => {
    const missing = fakeDb([], { re: /access_log/, code: '42P01' });
    await expect(new ConnectAccessLog(missing.db as never).record({ scope: 'account', event: 'login', identityId: CUSTOMER })).resolves.toBeUndefined();
    const broken = fakeDb([], { re: /access_log/, code: '57014' });
    await expect(new ConnectAccessLog(broken.db as never).record({ scope: 'account', event: 'login' })).resolves.toBeUndefined();
  });

  it('ghi trùng an toàn (ON CONFLICT DO NOTHING), cắt độ dài cột, IP rỗng thành null', async () => {
    const { db, calls } = fakeDb([]);
    const log = new ConnectAccessLog(db as never);
    await log.recordMany([{ scope: 'company', event: 'logout', tenantId: TENANT, accountId: CUSTOMER, userAgent: 'x'.repeat(500), ip: '', reason: 'user' }]);
    const insert = calls.find((c) => /INSERT INTO connect_platform_schema\.access_log/.test(c.sql));
    expect(insert?.sql).toContain('ON CONFLICT DO NOTHING');
    expect((insert?.params[7] as string[])[0]).toHaveLength(300);
    expect((insert?.params[9] as Array<string | null>)[0]).toBeNull();
  });

  it('bù từ phiên doanh nghiệp: mỗi phiên một dòng đăng nhập; đã thu hồi → "thu hồi"; quá hạn → "hết phiên"; còn sống thì chưa có dòng kết thúc', async () => {
    const past = new Date(Date.now() - 86_400_000);
    const future = new Date(Date.now() + 86_400_000);
    const tenantDb = fakeDb([
      [
        /FROM connect_schema\.customer_sessions/,
        () => [
          { id: uuid(11), account_id: CUSTOMER, identity_id: uuid(9), platform: 'web', user_agent: 'Chrome', ip: '1.1.1.1', last_ip: '2.2.2.2', source: 'account', created_at: past, revoked_at: past, expires_at: future },
          { id: uuid(12), account_id: CUSTOMER, identity_id: null, platform: 'android', user_agent: '', ip: null, last_ip: null, source: null, created_at: past, revoked_at: null, expires_at: past },
          { id: uuid(13), account_id: CUSTOMER, identity_id: null, platform: 'web', user_agent: '', ip: null, last_ip: null, source: null, created_at: past, revoked_at: null, expires_at: future },
        ],
      ],
    ]);
    const platform = fakeDb([]);
    await new ConnectAccessLog(platform.db as never).syncCompanySessions(TENANT, tenantDb.db as never);
    const insert = platform.calls.find((c) => /INSERT INTO connect_platform_schema\.access_log/.test(c.sql));
    expect(insert?.params[1]).toEqual(['login', 'revoked', 'login', 'expired', 'login']);
    expect(insert?.params[0]).toEqual(Array(5).fill('company'));
    // "thu hồi" dùng IP lần dùng cuối.
    expect((insert?.params[9] as string[])[1]).toBe('2.2.2.2');
  });

  it('thời hạn giữ: mặc định 24 tháng, kẹp trong 24..120; dọn chỉ dòng truy cập (không đụng nhật ký kiểm duyệt)', async () => {
    const { db, calls } = fakeDb([[/SELECT access_log_months/, () => [{ months: 6 }]]]);
    const log = new ConnectAccessLog(db as never);
    expect(await log.retentionMonths()).toBe(24);
    const now = new Date('2026-12-25T00:00:00Z');
    expect((await log.cutoff(now)).toISOString()).toBe('2024-12-25T00:00:00.000Z');
    await log.purge(now);
    const auditPurge = calls.find((c) => /DELETE FROM connect_platform_schema\.identity_audit/.test(c.sql));
    expect(auditPurge?.params[1]).toEqual(PLATFORM_ACCESS_AUDIT_ACTIONS);
    const tenant = fakeDb([]);
    await log.purgeCompany(tenant.db as never, now);
    expect(tenant.calls[0].params[1]).toEqual(TENANT_ACCESS_AUDIT_ACTIONS);
    for (const action of MODERATION_ACTIONS) expect(TENANT_ACCESS_AUDIT_ACTIONS).not.toContain(action);
  });

  it('thiết bị: tên máy khách đặt, không có thì đoán từ User-Agent', () => {
    expect(accessDevice('iPhone 15 của Lan', '', 'ios')).toBe('iPhone 15 của Lan');
    expect(accessDevice('', 'Mozilla/5.0 (Windows NT 10.0) Chrome/120', 'web')).toBe('Windows · Chrome');
  });

  it('nhịp dọn: ghi nhật ký TRƯỚC khi xoá phiên cũ; ghi lỗi thì giữ phiên cho lượt sau', async () => {
    const tenant = fakeDb([[/to_regclass/, () => [{ r: 'connect_schema.attachments' }]]]);
    const databases: ConnectDatabases = { pool: async () => tenant.db as never, transaction: async (_t, work) => work(tenant.db as never) };
    const platform = { activeTenantIds: async () => [TENANT], purgeExpired: async () => ({ pairings: 0, otpRequests: 0, otpLog: 0, sessions: 0, handoffs: 0, shortCodes: 0 }) } as unknown as ConnectPlatformStore;
    const order: string[] = [];
    const failing = {
      syncCompanySessions: async (_tenantId: string, _db: unknown) => {
        order.push('sync');
        throw new Error('platform down');
      },
      purgeCompany: async (_db: unknown) => 0,
      syncAccountSessions: async () => 0,
      purge: async () => ({ accessLog: 0, identityAudit: 0 }),
    } as unknown as ConnectAccessLog;
    const sweep = new ConnectMaintenance(platform, databases, { deleteObjects: async (_keys: string[]) => undefined } as never, failing);
    await sweep.sweep();
    expect(order).toEqual(['sync']);
    expect(tenant.calls.some((c) => /DELETE FROM connect_schema\.customer_sessions/.test(c.sql))).toBe(false);
    const ok = new ConnectMaintenance(platform, databases, { deleteObjects: async (_keys: string[]) => undefined } as never, { ...failing, syncCompanySessions: async (_tenantId: string, _db: unknown) => 3 } as unknown as ConnectAccessLog);
    const result = await ok.sweep();
    expect(result.accessLogged).toBe(3);
    expect(tenant.calls.some((c) => /DELETE FROM connect_schema\.customer_sessions/.test(c.sql))).toBe(true);
  });
});

describe('Kiểm duyệt: gỡ tin của khách', () => {
  const principal: StaffPrincipal = { tenantId: TENANT, userId: STAFF, displayName: 'Quản trị An', roles: [], permissions: [CONNECT_PERMISSIONS.moderate] };
  const setup = (sender: 'customer' | 'staff', deleted: Date | null = null) => {
    const { db, calls } = fakeDb([
      [/SELECT conversation_id FROM connect_schema\.messages/, () => [{ conversation_id: CONV }]],
      [/information_schema\.columns/, () => [{ ready: true }]],
      [/FOR UPDATE/, () => [{ id: MESSAGE, conversation_id: CONV, sender_type: sender, sender_id: CUSTOMER, body: 'Nội dung vi phạm', created_at: new Date('2026-12-25T01:00:00Z'), deleted_at: deleted }]],
      [/FROM connect_schema\.attachments/, () => [{ file_name: 'a.png', content_type: 'image/png', size_bytes: '10' }]],
      [/participant/, () => [{ participant_type: 'customer', participant_id: CUSTOMER }]],
    ]);
    const databases: ConnectDatabases = { pool: async () => db as never, transaction: async (_t, work) => work(db as never) };
    const required: string[] = [];
    const staff = {
      require: async (_p: StaffPrincipal, action: string) => {
        required.push(action);
      },
      visibleConversation: async (_p: StaffPrincipal, _id: string) => ({ id: CONV }),
    } as unknown as ConnectStaffService;
    return { moderation: new ConnectModeration(databases, staff, {} as ConnectPlatformStore), calls, required };
  };

  it('bắt nhập lý do', () => {
    expect(() => reasonOrThrow('')).toThrow(/lý do/);
    expect(reasonOrThrow(' Lừa đảo ')).toBe('Lừa đảo');
  });

  it('gỡ: cần quyền connect.moderate; ẩn nội dung với mọi người; bản gốc + lý do + người gỡ vào nhật ký kiểm duyệt; báo realtime', async () => {
    const { moderation, calls, required } = setup('customer');
    await moderation.removeMessage(principal, MESSAGE, 'Lừa đảo');
    expect(required).toEqual([CONNECT_PERMISSIONS.moderate]);
    const update = calls.find((c) => /UPDATE connect_schema\.messages SET deleted_at/.test(c.sql));
    expect(update?.sql).toContain("body = ''");
    expect(update?.sql).toContain('moderated_at = now()');
    const audit = calls.find((c) => /INSERT INTO connect_schema\.audit_logs/.test(c.sql));
    expect(audit?.params[2]).toBe('message.moderate');
    const detail = JSON.parse(audit?.params[5] as string);
    expect(detail).toMatchObject({ reason: 'Lừa đảo', actorName: 'Quản trị An', customerId: CUSTOMER, original: { body: 'Nội dung vi phạm', attachments: [{ name: 'a.png', mimeType: 'image/png', sizeBytes: 10 }] } });
    expect(calls.some((c) => /outbox/i.test(c.sql))).toBe(true);
  });

  it('không gỡ được tin của nhân viên hay tin đã thu hồi; thiếu lý do thì không chạm CSDL', async () => {
    await expect(setup('staff').moderation.removeMessage(principal, MESSAGE, 'Lừa đảo')).rejects.toThrow(/tin của khách/);
    await expect(setup('customer', new Date()).moderation.removeMessage(principal, MESSAGE, 'Lừa đảo')).rejects.toThrow(/đã được gỡ/);
    const empty = setup('customer');
    await expect(empty.moderation.removeMessage(principal, MESSAGE, ' ')).rejects.toThrow(/lý do/);
    expect(empty.calls).toHaveLength(0);
  });
});
