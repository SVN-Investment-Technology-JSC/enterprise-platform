import type { EffectiveLimit, LimitCheckResponse } from '@enterprise-platform/contracts-tenancy';
import { HttpException } from '@nestjs/common';
import { PlatformIdentityService } from './platform-identity.service';
import { evaluateLimitCheck } from './tenant-limit-check';
import { TenantLimitGate } from './tenant-limit-gate';
import type { TenantLimitsService } from './tenant-limits';
import type { TenantUsageService } from './tenant-usage';

jest.mock('jose', () => ({}));

const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';

const limit = (patch: Partial<EffectiveLimit> = {}): EffectiveLimit => ({
  resourceKey: 'active_users',
  mode: 'limited',
  limitValue: 3,
  enforcement: 'hard',
  source: 'plan',
  addOnValue: 0,
  overageUnitPrice: null,
  expiresAt: null,
  ...patch,
});

function gateWith(response: LimitCheckResponse | Error) {
  const gate = new TenantLimitGate({} as TenantLimitsService, {} as TenantUsageService);
  jest.spyOn(gate, 'check').mockImplementation(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  return gate;
}

async function caught(promise: Promise<unknown>): Promise<HttpException | undefined> {
  try {
    await promise;
  } catch (error) {
    return error as HttpException;
  }
  return undefined;
}

describe('TenantLimitGate.assertWithin', () => {
  it('chặn bằng HTTP 402 khi hết suất, kèm mã, mức dùng và thông báo của Platform', async () => {
    const error = await caught(gateWith(evaluateLimitCheck(limit(), 3, 1)).assertWithin(TENANT, 'active_users'));
    expect(error?.getStatus()).toBe(402);
    expect(error?.getResponse()).toMatchObject({ statusCode: 402, code: 'TENANT_LIMIT_EXCEEDED', resourceKey: 'active_users', limitValue: 3, used: 3 });
  });

  it('cho qua khi còn suất, khi không giới hạn và khi gói full', async () => {
    await expect(gateWith(evaluateLimitCheck(limit(), 2, 1)).assertWithin(TENANT, 'active_users')).resolves.toBeUndefined();
    const unlimited = limit({ mode: 'unlimited', limitValue: null });
    await expect(gateWith(evaluateLimitCheck(unlimited, 9999, 500)).assertWithin(TENANT, 'active_users', 500)).resolves.toBeUndefined();
  });

  it('giữ nguyên mã và thông báo hết dùng thử', async () => {
    const unlimited = limit({ mode: 'unlimited', limitValue: null });
    const error = await caught(gateWith(evaluateLimitCheck(unlimited, 0, 1, { trialBlocked: true })).assertWithin(TENANT, 'active_users'));
    expect(error?.getStatus()).toBe(402);
    expect(error?.getResponse()).toMatchObject({ code: 'TENANT_TRIAL_EXPIRED', message: expect.stringContaining('hết hạn') });
  });

  it('lỗi đếm thì cho qua (fail open)', async () => {
    await expect(gateWith(new Error('db down')).assertWithin(TENANT, 'active_users')).resolves.toBeUndefined();
  });
});

describe('TenantLimitGate.assertFeature', () => {
  const gateFeature = (response: unknown) => {
    const gate = new TenantLimitGate({} as TenantLimitsService, {} as TenantUsageService);
    jest.spyOn(gate, 'feature').mockImplementation(async () => {
      if (response instanceof Error) throw response;
      return response as never;
    });
    return gate;
  };

  it('tính năng tắt: HTTP 403 TENANT_FEATURE_DISABLED kèm thông báo của Platform', async () => {
    const gate = gateFeature({ featureKey: 'feature.meeting_link', enabled: false, source: 'plan', expiresAt: null, code: 'TENANT_FEATURE_DISABLED', message: 'Họp bằng link chưa bật.' });
    const error = await caught(gate.assertFeature(TENANT, 'feature.meeting_link'));
    expect(error?.getStatus()).toBe(403);
    expect(error?.getResponse()).toMatchObject({ statusCode: 403, code: 'TENANT_FEATURE_DISABLED', featureKey: 'feature.meeting_link', message: 'Họp bằng link chưa bật.' });
  });

  it('tính năng bật, tenant không rõ hoặc lỗi đọc cấu hình: cho qua', async () => {
    await expect(gateFeature({ featureKey: 'x', enabled: true, source: 'plan', expiresAt: null }).assertFeature(TENANT, 'x')).resolves.toBeUndefined();
    await expect(gateFeature(null).assertFeature(TENANT, 'x')).resolves.toBeUndefined();
    await expect(gateFeature(new Error('db down')).assertFeature(TENANT, 'x')).resolves.toBeUndefined();
  });
});

describe('PlatformIdentityService với hạn mức active_users', () => {
  type Testable = {
    pool: { query: jest.Mock };
  };

  function setup(options: { gate?: Pick<TenantLimitGate, 'assertWithin'>; currentStatus?: { status: string; is_active: boolean } } = {}) {
    const service = new PlatformIdentityService();
    (service as unknown as Testable).pool = { query: jest.fn().mockResolvedValue({ rowCount: 1, rows: [{}] }) };
    if (options.gate) service.useLimitGate(options.gate);
    const clientQuery = jest.fn(async (sql: string) => {
      if (sql.includes('SELECT status, is_active')) return { rows: options.currentStatus ? [options.currentStatus] : [], rowCount: 1 };
      if (sql.startsWith('UPDATE core_schema.users'))
        return { rows: [{ id: USER, status: 'active', isActive: true }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    });
    const mutate = jest.fn(async (_tenant: string, _actor: string, operation: (client: unknown) => Promise<unknown>) =>
      operation({ query: clientQuery }),
    );
    jest.spyOn(service.authorization, 'mutate').mockImplementation(mutate as never);
    jest.spyOn(service.authorization, 'protectAdmin').mockResolvedValue(undefined as never);
    jest.spyOn(service.authorization, 'assertAdminRemains').mockResolvedValue(undefined as never);
    jest.spyOn(service.authorization, 'audit').mockResolvedValue(undefined as never);
    (service as unknown as { pool: { query: jest.Mock } }).pool.query.mockImplementation(async (sql: string) =>
      sql.includes('tenant_admin_directory')
        ? { rows: [], rowCount: 0 }
        : sql.includes('SELECT slug FROM tenancy_schema.tenants')
          ? { rows: [{ slug: 'acme' }], rowCount: 1 }
          : { rows: [{}], rowCount: 1 },
    );
    return { service, mutate, clientQuery };
  }

  const refusing = (): Pick<TenantLimitGate, 'assertWithin'> => ({
    assertWithin: jest.fn(async () => {
      throw new HttpException({ statusCode: 402, code: 'TENANT_LIMIT_EXCEEDED' }, 402);
    }),
  });
  const allowing = (): Pick<TenantLimitGate, 'assertWithin'> => ({ assertWithin: jest.fn(async () => undefined) });

  const newUser = { fullName: 'An', email: 'an@acme.vn', password: 'secret123' };

  it('tạo người dùng: 402 thì không ghi gì, cho qua thì ghi như cũ', async () => {
    const blocked = setup({ gate: refusing() });
    await expect(blocked.service.createCoreUser(TENANT, newUser, USER)).rejects.toMatchObject({ status: 402 });
    expect(blocked.mutate).not.toHaveBeenCalled();

    const gate = allowing();
    const ok = setup({ gate });
    await ok.service.createCoreUser(TENANT, newUser, USER);
    expect(gate.assertWithin).toHaveBeenCalledWith(TENANT, 'active_users', 1);
    expect(ok.mutate).toHaveBeenCalledTimes(1);
  });

  it('email phải có nhãn sau @ trùng slug tenant (đuôi tuỳ ý); sai thì 400, không ghi gì', async () => {
    const plain = setup();
    for (const email of ['an@acme.com', 'an@acme.com.vn', 'an@ACME.io']) await plain.service.createCoreUser(TENANT, { ...newUser, email }, USER);
    expect(plain.mutate).toHaveBeenCalledTimes(3);
    for (const email of ['an@example.com', 'an@acme', 'an@sub.acme.com', 'an@inactive.invalid'])
      await expect(plain.service.createCoreUser(TENANT, { ...newUser, email }, USER)).rejects.toMatchObject({ status: 400 });
    expect(plain.mutate).toHaveBeenCalledTimes(3);
  });

  it('sửa email: chỉ kiểm khi email đổi, giữ được email cũ lạ của tài khoản đã khoá', async () => {
    const { service, clientQuery } = setup();
    clientQuery.mockImplementation((async (sql: string) => {
      if (sql.includes('SELECT full_name')) return { rows: [{ fullName: 'An', email: 'An@inactive.invalid', status: 'disabled' }], rowCount: 1 };
      if (sql.startsWith('UPDATE core_schema.users')) return { rows: [{ id: USER, status: 'disabled', isActive: false }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    }) as never);
    await expect(service.updateCoreUser(TENANT, USER, { fullName: 'An B', email: 'an@inactive.invalid' }, 'actor')).resolves.toBeDefined();
    await expect(service.updateCoreUser(TENANT, USER, { email: 'an@acme.com.vn' }, 'actor')).resolves.toBeDefined();
    await expect(service.updateCoreUser(TENANT, USER, { email: 'an@other.vn' }, 'actor')).rejects.toMatchObject({ status: 400 });
  });

  it('chưa gắn cổng (hành vi cũ): tạo người dùng không bị chặn', async () => {
    const plain = setup();
    await plain.service.createCoreUser(TENANT, newUser, USER);
    expect(plain.mutate).toHaveBeenCalledTimes(1);
  });

  it('nhập hàng loạt của super admin không kiểm từng người; kiểm một lần theo số lượng ở assertCanAddActiveUsers', async () => {
    const gate = allowing();
    const bulk = setup({ gate });
    const imported = jest.spyOn(bulk.service as unknown as { withTenantCoreDatabase: () => Promise<unknown> }, 'withTenantCoreDatabase').mockResolvedValue({ id: USER });
    await bulk.service.createCoreUser(TENANT, { ...newUser, systemRole: 'tenant-user' }, USER, true);
    expect(imported).toHaveBeenCalledTimes(1);
    expect(gate.assertWithin).not.toHaveBeenCalled();

    await bulk.service.assertCanAddActiveUsers(TENANT, 40);
    expect(gate.assertWithin).toHaveBeenCalledWith(TENANT, 'active_users', 40);
    await bulk.service.assertCanAddActiveUsers(TENANT, 0);
    expect(gate.assertWithin).toHaveBeenCalledTimes(1);
  });

  it('mở lại tài khoản đang khoá: tính một suất, 402 thì không cập nhật', async () => {
    const blocked = setup({ gate: refusing(), currentStatus: { status: 'disabled', is_active: false } });
    await expect(blocked.service.updateCoreUser(TENANT, USER, { status: 'active' }, 'actor')).rejects.toMatchObject({ status: 402 });
    expect(blocked.clientQuery.mock.calls.some(([sql]) => String(sql).startsWith('UPDATE core_schema.users'))).toBe(false);

    const gate = allowing();
    const ok = setup({ gate, currentStatus: { status: 'disabled', is_active: false } });
    await ok.service.updateCoreUser(TENANT, USER, { status: 'active' }, 'actor');
    expect(gate.assertWithin).toHaveBeenCalledWith(TENANT, 'active_users', 1);
  });

  it('không tính suất khi tài khoản vốn đang hoạt động, hay khi chỉ sửa tên', async () => {
    const gate = refusing();
    const active = setup({ gate, currentStatus: { status: 'active', is_active: true } });
    await expect(active.service.updateCoreUser(TENANT, USER, { status: 'active' }, 'actor')).resolves.toBeDefined();
    await expect(active.service.updateCoreUser(TENANT, USER, { fullName: 'Tên mới' }, 'actor')).resolves.toBeDefined();
    expect(gate.assertWithin).not.toHaveBeenCalled();
  });
});
