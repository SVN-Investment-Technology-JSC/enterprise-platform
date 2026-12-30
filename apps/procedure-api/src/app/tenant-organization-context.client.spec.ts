import { ServiceUnavailableException } from '@nestjs/common';
import { ORGANIZATION_CONTEXT_TTL_MS, TenantOrganizationContextClient } from './tenant-organization-context.client';

describe('TenantOrganizationContextClient — giữ ngữ cảnh tổ chức ngắn hạn', () => {
  const originalFetch = global.fetch;
  let now = 1_000_000;
  let calls = 0;
  let members: Record<string, unknown> = {};

  beforeEach(() => {
    now = 1_000_000;
    calls = 0;
    members = { m1: { organizationUnitIds: ['u1'], positionIds: [] } };
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    global.fetch = jest.fn(async () => {
      calls += 1;
      return { ok: true, json: async () => ({ membershipSubjects: { ...members }, units: [], members: [], call: calls }) };
    }) as unknown as typeof fetch;
  });
  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('nhiều request cùng tenant trong 15 giây chỉ gọi Tenant Core một lần (kể cả gọi cùng lúc); hết hạn thì gọi lại', async () => {
    const client = new TenantOrganizationContextClient();
    const [first, second] = await Promise.all([client.load('t1', 'm1'), client.load('t1', 'm1')]);
    expect(calls).toBe(1);
    expect(second).toBe(first);
    now += ORGANIZATION_CONTEXT_TTL_MS - 1;
    await client.load('t1');
    expect(calls).toBe(1);
    now += 1;
    await client.load('t1', 'm1');
    expect(calls).toBe(2);
    // Mỗi tenant một bản riêng.
    await client.load('t2', 'm1');
    expect(calls).toBe(3);
  });

  it('người chưa có trong bản đang giữ (vừa được bổ nhiệm) thì gọi lại ngay', async () => {
    const client = new TenantOrganizationContextClient();
    await client.load('t1', 'm1');
    members = { ...members, m2: { organizationUnitIds: ['u2'], positionIds: [] } };
    const fresh = await client.load('t1', 'm2');
    expect(calls).toBe(2);
    expect(fresh.membershipSubjects['m2']).toEqual({ organizationUnitIds: ['u2'], positionIds: [] });
    // Bản mới đã có người này: lần sau dùng lại.
    await client.load('t1', 'm2');
    expect(calls).toBe(2);
  });

  it('lỗi không được giữ: lần sau gọi lại, vẫn báo 503 như trước', async () => {
    const client = new TenantOrganizationContextClient();
    global.fetch = jest.fn(async () => ({ ok: false, status: 502, json: async () => ({}) })) as unknown as typeof fetch;
    await expect(client.load('t1', 'm1')).rejects.toBeInstanceOf(ServiceUnavailableException);
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ membershipSubjects: { m1: {} } }) })) as unknown as typeof fetch;
    await expect(client.load('t1', 'm1')).resolves.toMatchObject({ membershipSubjects: { m1: {} } });
  });
});
