import type { PlanDetail, PlatformLimitDefaults, TenantSupportContactView, UsageOverview } from '@enterprise-platform/contracts-tenancy';
import { authFetch } from '@enterprise-platform/shared-ui';
import { fetchModuleRegistry, fetchPlans, fetchSystemDefaults, fetchTenantLimits, fetchUsageOverview, saveTenantContact } from './limits-api';

jest.mock('@enterprise-platform/shared-ui', () => ({ authFetch: jest.fn() }));

const mocked = authFetch as jest.MockedFunction<typeof authFetch>;
// jsdom không có `Response`: giả lập phần mà `request()` dùng (`ok` và `json()`).
const reply = (body: unknown, status = 200) =>
  mocked.mockResolvedValueOnce({ ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response);

const plan: PlanDetail = {
  id: 'p1', key: 'goi-a', name: 'Gói A', description: null, version: 1, status: 'active', limits: [], features: [], modules: [], tenantCount: 0, unlimitedByDefault: false,
};
const defaults: PlatformLimitDefaults = {
  resources: [],
  features: [],
  settings: { warnPercent: 80, onTrialExpired: 'warn', fallbackPlanKey: null, isCustom: false, updatedAt: null },
};

afterEach(() => mocked.mockReset());

describe('limits-api: đọc đúng hình dạng backend', () => {
  it('GET /plans bọc trong { plans }, bản mảng trần bị từ chối bằng thông báo rõ ràng', async () => {
    reply({ plans: [plan] });
    await expect(fetchPlans()).resolves.toEqual([plan]);
    reply([plan]);
    await expect(fetchPlans()).rejects.toThrow(/không đúng định dạng/);
  });

  it('GET /limits/defaults trả { resources, features, settings }; bản cũ { limits } báo lỗi, không ném TypeError', async () => {
    reply(defaults);
    await expect(fetchSystemDefaults()).resolves.toEqual(defaults);
    reply({ limits: [], features: [], warnPercent: 80, onTrialExpired: 'warn', fallbackPlanKey: null });
    await expect(fetchSystemDefaults()).rejects.toThrow(/không đúng định dạng/);
  });

  it('thân lỗi { message } của máy chủ được giữ nguyên', async () => {
    reply({ code: 'TENANT_NOT_FOUND', message: 'Không tìm thấy công ty.' }, 404);
    await expect(fetchTenantLimits('abc')).rejects.toThrow('Không tìm thấy công ty.');
  });

  it('hạn mức tenant, tổng hợp, phân hệ thiếu trường thì báo lỗi', async () => {
    reply({ tenantId: 't' });
    await expect(fetchTenantLimits('t')).rejects.toThrow(/không đúng định dạng/);
    reply({ tenants: [] });
    await expect(fetchUsageOverview('2026-12')).rejects.toThrow(/không đúng định dạng/);
    reply({ modules: 'x' });
    await expect(fetchModuleRegistry()).rejects.toThrow(/không đúng định dạng/);
  });

  it('tổng hợp hợp lệ đi qua; PUT liên hệ riêng dùng đúng đường dẫn và nhận { override, effective }', async () => {
    const overview: UsageOverview = { periodKey: '2026-12', note: null, generatedAt: '2026-12-07T00:00:00.000Z', tenants: [] };
    reply(overview);
    await expect(fetchUsageOverview('2026-12')).resolves.toEqual(overview);
    const contact = { displayName: null, phone: '0900000000', email: null, zalo: null, website: null, workingHours: null, message: null, updatedAt: null };
    const view: TenantSupportContactView = { override: null, effective: contact };
    reply(view);
    await expect(saveTenantContact('t1', { phone: '0900000000' })).resolves.toEqual(view);
    expect(mocked.mock.calls.at(-1)?.[0]).toBe('/api/platform/v1/tenants/t1/support-contact');
    expect(mocked.mock.calls.at(-1)?.[1]).toMatchObject({ method: 'PUT' });
  });
});
