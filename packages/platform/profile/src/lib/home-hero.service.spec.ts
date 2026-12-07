import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { HomeHeroService } from './home-hero.service';

const principal = (roles: string[], permissions: string[] = []) => ({ tenantId: 't1', userId: 'u1', roles, permissions }) as unknown as TenantUserPrincipal;

function setup(rows: { scope_key: string; settings: unknown }[] = []) {
  const query = jest.fn(async (sql: string) => {
    if (/SELECT/.test(sql)) return { rows: rows.map((row) => ({ ...row, updated_at: new Date('2026-12-07T00:00:00Z') })) };
    return { rows: [] };
  });
  const access = {
    pool: jest.fn(async () => ({ query })),
    transaction: jest.fn(async (_t: string, work: (db: { query: typeof query }) => unknown) => work({ query })),
  };
  return { service: new HomeHeroService(access as never), query };
}

describe('HomeHeroService', () => {
  it('chưa chỉnh thì trả mặc định; khoá lạ trong dữ liệu cũ bị bỏ', async () => {
    const { service } = setup([{ scope_key: 'user:u1', settings: { titleSize: 30, bogus: 1 } }]);
    const response = await service.get(principal([]));
    expect(response.user).toEqual({ titleSize: 30 });
    expect(response.effective.titleSize).toBe(30);
    expect(response.effective.accent).toBe('#8be1ff');
  });

  it('mặc định công ty áp cho người chưa chỉnh, người dùng ghi đè được', async () => {
    const { service } = setup([
      { scope_key: 'company', settings: { bodySize: 17, titleSize: 32 } },
      { scope_key: 'user:u1', settings: { titleSize: 24 } },
    ]);
    const { effective } = await service.get(principal([]));
    expect(effective.bodySize).toBe(17);
    expect(effective.titleSize).toBe(24);
  });

  it('người dùng thường lưu được của mình, giá trị chuẩn hoá', async () => {
    const { service, query } = setup();
    await service.saveMine(principal(['tenant-user']), { settings: { bgFrom: '#0A5A96', titleSize: '28' } });
    const write = query.mock.calls.find(([sql]) => /INSERT/.test(String(sql))) as unknown as [string, unknown[]];
    expect(write[1]).toEqual(['user:u1', 'u1', JSON.stringify({ bgFrom: '#0a5a96', titleSize: 28 }), 'u1']);
  });

  it('thân rỗng xoá tuỳ chỉnh (về mặc định)', async () => {
    const { service, query } = setup();
    await service.saveMine(principal([]), { settings: {} });
    expect(query.mock.calls.some(([sql]) => /DELETE FROM core_schema.home_hero_prefs/.test(String(sql)))).toBe(true);
  });

  it('giá trị sai thì từ chối và không ghi', async () => {
    const { service, query } = setup();
    await expect(service.saveMine(principal([]), { settings: { titleSize: 999 } })).rejects.toBeInstanceOf(BadRequestException);
    expect(query).not.toHaveBeenCalled();
  });

  it('chữ không đạt tương phản với nền thì không cho lưu', async () => {
    const { service, query } = setup();
    await expect(service.saveMine(principal([]), { settings: { bgMode: 'solid', bgFrom: '#ffffff' } })).rejects.toMatchObject({
      response: { code: 'HOME_HERO_LOW_CONTRAST' },
    });
    expect(query.mock.calls.some(([sql]) => /INSERT|DELETE/.test(String(sql)))).toBe(false);
  });

  it('chỉ quản trị hoặc người có core.appearance.manage đặt được mặc định công ty', async () => {
    const { service, query } = setup();
    await expect(service.saveCompany(principal(['tenant-user']), { settings: { titleSize: 30 } })).rejects.toBeInstanceOf(ForbiddenException);
    expect(query).not.toHaveBeenCalled();
    await expect(service.saveCompany(principal(['tenant-admin']), { settings: { titleSize: 30 } })).resolves.toBeDefined();
    await expect(service.saveCompany(principal(['tenant-user'], ['core.appearance.manage']), { settings: {} })).resolves.toBeDefined();
    const write = query.mock.calls.find(([sql]) => /INSERT/.test(String(sql))) as unknown as [string, unknown[]];
    expect(write[1][0]).toBe('company');
    expect(write[1][1]).toBeNull();
  });
});
