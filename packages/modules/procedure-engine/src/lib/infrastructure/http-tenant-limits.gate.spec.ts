import { HttpTenantLimitsGate } from './http-tenant-limits.gate.js';

const reply = (body: unknown, status = 200) =>
  jest.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

describe('HttpTenantLimitsGate', () => {
  const previous = { ...process.env };
  beforeEach(() => {
    process.env.PLATFORM_TENANT_LIMITS_URL = 'http://api:3333/api/platform/internal/v1/tenant-limits';
    process.env.INTERNAL_SERVICE_TOKEN = 'token-thu';
  });
  afterAll(() => {
    process.env = previous;
  });

  it('hỏi đúng endpoint check kèm service token, số lượng định thêm', async () => {
    const fetcher = reply({ allowed: true, used: 1, limit: { limitValue: null } });
    await new HttpTenantLimitsGate(fetcher as never).assertWithinLimit('t-1', 'procedure_definitions', 2);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://api:3333/api/platform/internal/v1/tenant-limits/t-1/check');
    expect(init.headers).toMatchObject({ 'x-service-token': 'token-thu' });
    expect(JSON.parse(String(init.body))).toEqual({ resourceKey: 'procedure_definitions', adding: 2 });
  });

  it('allowed=false: ném 402 giữ nguyên mã và thông báo (kể cả TENANT_TRIAL_EXPIRED)', async () => {
    const fetcher = reply({ allowed: false, used: 3, limit: { limitValue: 3 }, code: 'TENANT_TRIAL_EXPIRED', message: 'Dùng thử đã hết hạn.' });
    await expect(new HttpTenantLimitsGate(fetcher as never).assertWithinLimit('t-1', 'procedure_instances_month')).rejects.toMatchObject({
      status: 402,
      response: { code: 'TENANT_TRIAL_EXPIRED', message: 'Dùng thử đã hết hạn.', resourceKey: 'procedure_instances_month', used: 3 },
    });
  });

  it('cho qua khi Platform lỗi hoặc không trả lời', async () => {
    await expect(new HttpTenantLimitsGate(reply({}, 500) as never).assertWithinLimit('t-1', 'x')).resolves.toBeUndefined();
    await expect(new HttpTenantLimitsGate((async () => { throw new Error('ECONNREFUSED'); }) as never).assertWithinLimit('t-1', 'x')).resolves.toBeUndefined();
  });
});
