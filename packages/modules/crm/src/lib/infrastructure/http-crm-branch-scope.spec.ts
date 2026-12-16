import { defaultCrmDataScopeRoot, HttpCrmBranchScope } from './http-crm-branch-scope.js';

describe('đọc phạm vi xem CRM theo nhánh từ Platform', () => {
  it('gốc API suy từ địa chỉ cơ cấu tổ chức đã cấu hình', () => {
    expect(
      defaultCrmDataScopeRoot({ TENANT_CORE_ORGANIZATION_CONTEXT_URL: 'http://api:3333/api/platform/internal/v1/organization-contexts' }),
    ).toBe('http://api:3333/api/platform/internal/v1/data-scopes');
    expect(defaultCrmDataScopeRoot({ TENANT_CORE_DATA_SCOPE_URL: 'http://x/ds' })).toBe('http://x/ds');
    expect(defaultCrmDataScopeRoot({})).toBe('http://localhost:3333/api/platform/internal/v1/data-scopes');
  });

  it('gửi mã dịch vụ, chỉ lấy tài khoản, giữ 15 giây theo từng khu vực; lỗi thì coi như không có phạm vi', async () => {
    let now = 0;
    const urls: string[] = [];
    const fetcher = jest.fn(async (url: string, init?: RequestInit) => {
      urls.push(url);
      expect((init?.headers as Record<string, string>)['x-service-token']).toBe('tok');
      return { ok: true, json: async () => ({ scope: { unitIds: ['mn'], userIds: ['U9', 7], employeeIds: [] } }) } as Response;
    });
    const reader = new HttpCrmBranchScope('http://p/ds', 'tok', fetcher as unknown as typeof fetch, 15_000, () => now);
    expect(await reader.branchUserIds('t1', 'u1', 'crm.customer')).toEqual(['u9']);
    await reader.branchUserIds('t1', 'u1', 'crm.customer');
    expect(fetcher).toHaveBeenCalledTimes(1);
    await reader.branchUserIds('t1', 'u1', 'crm.order');
    expect(urls).toEqual(['http://p/ds/t1/users/u1?area=crm.customer', 'http://p/ds/t1/users/u1?area=crm.order']);
    now = 16_000;
    await reader.branchUserIds('t1', 'u1', 'crm.customer');
    expect(fetcher).toHaveBeenCalledTimes(3);

    const none = new HttpCrmBranchScope('http://p/ds', 'tok', (async () => ({ ok: true, json: async () => ({ scope: null }) })) as unknown as typeof fetch);
    expect(await none.branchUserIds('t1', 'u1', 'crm.customer')).toBeNull();
    const failing = new HttpCrmBranchScope('http://p/ds', 'tok', (async () => ({ ok: false, json: async () => ({}) })) as unknown as typeof fetch);
    expect(await failing.branchUserIds('t1', 'u1', 'crm.customer')).toBeNull();
    const throwing = new HttpCrmBranchScope('http://p/ds', 'tok', (async () => {
      throw new Error('down');
    }) as unknown as typeof fetch);
    expect(await throwing.branchUserIds('t1', 'u1', 'crm.customer')).toBeNull();
  });
});
