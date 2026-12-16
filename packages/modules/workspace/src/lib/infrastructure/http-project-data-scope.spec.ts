import { defaultDataScopeRoot, HttpProjectDataScope } from './http-project-data-scope.js';

describe('đọc phạm vi xem dự án theo nhánh từ Platform', () => {
  it('gốc API suy từ địa chỉ danh bạ đã cấu hình', () => {
    expect(defaultDataScopeRoot({ TENANT_CORE_ORGANIZATION_CONTEXT_URL: 'http://api:3333/api/platform/internal/v1/organization-contexts' })).toBe(
      'http://api:3333/api/platform/internal/v1/data-scopes',
    );
    expect(defaultDataScopeRoot({ TENANT_CORE_DATA_SCOPE_URL: 'http://x/ds' })).toBe('http://x/ds');
    expect(defaultDataScopeRoot({})).toBe('http://localhost:3333/api/platform/internal/v1/data-scopes');
  });

  it('gửi mã dịch vụ, đọc phạm vi, giữ 15 giây; lỗi thì coi như không có phạm vi', async () => {
    let now = 0;
    const fetcher = jest.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe('http://p/ds/t1/users/u1?area=workspace.project');
      expect((init?.headers as Record<string, string>)['x-service-token']).toBe('tok');
      return { ok: true, json: async () => ({ scope: { unitIds: ['mn'], userIds: ['u9'], employeeIds: [] } }) } as Response;
    });
    const reader = new HttpProjectDataScope('http://p/ds', 'tok', fetcher as unknown as typeof fetch, 15_000, () => now);
    expect(await reader.projectScope('t1', 'u1')).toEqual({ unitIds: ['mn'], userIds: ['u9'] });
    await reader.projectScope('t1', 'u1');
    expect(fetcher).toHaveBeenCalledTimes(1);
    now = 16_000;
    await reader.projectScope('t1', 'u1');
    expect(fetcher).toHaveBeenCalledTimes(2);
    const failing = new HttpProjectDataScope('http://p/ds', 'tok', (async () => ({ ok: false, json: async () => ({}) })) as unknown as typeof fetch);
    expect(await failing.projectScope('t1', 'u1')).toBeNull();
    const throwing = new HttpProjectDataScope('http://p/ds', 'tok', (async () => {
      throw new Error('down');
    }) as unknown as typeof fetch);
    expect(await throwing.projectScope('t1', 'u1')).toBeNull();
  });

  it('Công việc ngoài dự án hỏi khu vực riêng, giữ riêng với dự án', async () => {
    const urls: string[] = [];
    const fetcher = jest.fn(async (url: string) => {
      urls.push(url);
      return { ok: true, json: async () => ({ scope: { unitIds: [], userIds: ['u9'] } }) } as Response;
    });
    const reader = new HttpProjectDataScope('http://p/ds', 'tok', fetcher as unknown as typeof fetch);
    expect(await reader.taskScope('t1', 'u1')).toEqual({ unitIds: [], userIds: ['u9'] });
    await reader.projectScope('t1', 'u1');
    expect(urls).toEqual(['http://p/ds/t1/users/u1?area=workspace.task', 'http://p/ds/t1/users/u1?area=workspace.project']);
  });
});
