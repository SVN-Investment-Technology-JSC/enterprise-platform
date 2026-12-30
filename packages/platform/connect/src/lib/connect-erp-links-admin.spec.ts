import { TENANT_ADMIN_ROLE } from '@enterprise-platform/contracts-identity';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { ConnectErpLinksAdmin } from './connect-erp-links-admin';
import { bridgeUserAgent } from './connect-partner.service';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const U1 = 'a1000000-0000-4000-8000-000000000001';
const U2 = 'a2000000-0000-4000-8000-000000000002';
const ID1 = 'b1000000-0000-4000-8000-000000000001';
const ID2 = 'b2000000-0000-4000-8000-000000000002';
const ACC_B = 'c1000000-0000-4000-8000-000000000001';
const ACC_C = 'c2000000-0000-4000-8000-000000000002';
const ADMIN = 'd1000000-0000-4000-8000-000000000001';

const admin = { tenantId: A, tenantSlug: 'cty-a', userId: ADMIN, roles: [TENANT_ADMIN_ROLE], permissions: [] as string[] };
const manager = { ...admin, roles: [] as string[], permissions: ['tenant.manage'] };
const plain = { ...admin, roles: [] as string[], permissions: ['connect.inbox.view'] };

function build(options: { links?: unknown[]; failTenant?: string; missingTable?: boolean } = {}) {
  const linked = new Date('2026-12-29T01:00:00.000Z');
  const platform = {
    query: jest.fn(async (sql: string, params: unknown[]) => {
      if (options.missingTable) throw Object.assign(new Error('missing'), { code: '42P01' });
      if (sql.includes('LEFT JOIN connect_platform_schema.connect_identity_tenants')) {
        expect(params).toEqual([A]);
        return {
          rows: options.links ?? [
            { user_id: U1, identity_id: ID1, created_at: linked, tenant_id: B, slug: 'cty-b', name: 'Công ty B', customer_account_id: ACC_B, joined_at: new Date('2026-12-29T02:00:00.000Z') },
            { user_id: U1, identity_id: ID1, created_at: linked, tenant_id: C, slug: 'cty-c', name: 'Công ty C', customer_account_id: ACC_C, joined_at: null },
            { user_id: U2, identity_id: ID2, created_at: linked, tenant_id: null, slug: null, name: null, customer_account_id: null, joined_at: null },
          ],
        };
      }
      if (sql.includes('SELECT identity_id FROM connect_platform_schema.connect_identity_erp_links')) {
        return { rows: params[1] === U1 && params[0] === A ? [{ identity_id: ID1 }] : [] };
      }
      throw new Error(`SQL lạ: ${sql}`);
    }),
  };
  const tenantQueries: Array<{ tenantId: string; sql: string; params: unknown[] }> = [];
  const databases = {
    pool: jest.fn(async (tenantId: string) => ({
      query: async (sql: string, params: unknown[]) => {
        tenantQueries.push({ tenantId, sql, params });
        if (tenantId === options.failTenant) throw new Error('db lỗi');
        if (sql.includes('core_schema.users')) return { rows: [{ id: U1, name: 'Nguyễn An', email: 'an@a.vn', active: true }, { id: U2, name: null, email: 'binh@a.vn', active: false }] };
        if (sql.includes('customer_sessions')) return { rows: tenantId === B ? [{ account_id: ACC_B, at: new Date('2026-12-29T03:00:00.000Z') }] : [] };
        throw new Error(`SQL lạ: ${sql}`);
      },
    })),
    transaction: jest.fn(),
  };
  const bridge = { revokeLink: jest.fn().mockResolvedValue(2) };
  const audit = jest.fn().mockResolvedValue(undefined);
  return { service: new ConnectErpLinksAdmin(platform as never, databases as never, bridge, audit), platform, databases, bridge, audit, tenantQueries };
}

describe('ConnectErpLinksAdmin', () => {
  it('chỉ quản trị công ty (vai trò quản trị hoặc tenant.manage): người khác 403', async () => {
    const { service } = build();
    await expect(service.list(plain)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.revoke(plain, U1)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.list(manager)).resolves.toBeDefined();
  });

  it('liệt kê nhân viên của chính công ty mình, gom doanh nghiệp; lần cuối dùng theo phiên cầu nối của công ty mình; doanh nghiệp lỗi DB thì không biết', async () => {
    const { service, tenantQueries } = build({ failTenant: C });
    const { links } = await service.list(admin);
    expect(links).toEqual([
      {
        userId: U1, userName: 'Nguyễn An', userEmail: 'an@a.vn', userActive: true, linkedAt: '2026-12-29T01:00:00.000Z',
        companies: [
          { tenantCode: 'cty-b', tenantName: 'Công ty B', joinedAt: '2026-12-29T02:00:00.000Z', lastUsedAt: '2026-12-29T03:00:00.000Z' },
          { tenantCode: 'cty-c', tenantName: 'Công ty C', joinedAt: '2026-12-29T01:00:00.000Z', lastUsedAt: null },
        ],
      },
      { userId: U2, userName: 'binh@a.vn', userEmail: 'binh@a.vn', userActive: false, linkedAt: '2026-12-29T01:00:00.000Z', companies: [] },
    ]);
    // Tên nhân viên đọc ở DB của A; ở B chỉ đọc phiên của chính thiết bị cầu nối của A, theo đúng tài khoản khách.
    expect(tenantQueries.find((q) => q.sql.includes('core_schema.users'))?.tenantId).toBe(A);
    expect(tenantQueries.find((q) => q.tenantId === B)?.params).toEqual([[ACC_B], bridgeUserAgent('cty-a')]);
  });

  it('DB nền tảng chưa chạy 0043: danh sách rỗng, thu hồi 404', async () => {
    const { service } = build({ missingTable: true });
    expect(await service.list(admin)).toEqual({ links: [] });
    await expect(service.revoke(admin, U1)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('thu hồi: chỉ liên kết đang hiệu lực của công ty mình (404 nếu không có), gọi revokeLink với mã công ty mình, ghi nhật ký kèm người thu hồi', async () => {
    const { service, bridge, audit } = build();
    expect(await service.revoke(admin, U1.toUpperCase())).toEqual({ revokedSessions: 2 });
    expect(bridge.revokeLink).toHaveBeenCalledWith(A, U1, 'cty-a');
    expect(audit).toHaveBeenCalledWith(ID1, 'identity.erp-unlink.admin', { tenantId: A, userId: U1, byUserId: ADMIN, revokedSessions: 2 });
    await expect(service.revoke(admin, U2)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.revoke(admin, 'rác')).rejects.toBeInstanceOf(NotFoundException);
    expect(bridge.revokeLink).toHaveBeenCalledTimes(1);
  });
});
