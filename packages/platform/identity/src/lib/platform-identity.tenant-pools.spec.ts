import { PlatformIdentityService } from './platform-identity.service';

jest.mock('jose', () => ({
  exportJWK: jest.fn().mockResolvedValue({}),
  generateKeyPair: jest.fn().mockResolvedValue({ privateKey: {}, publicKey: {} }),
  importPKCS8: jest.fn().mockResolvedValue({}),
  importSPKI: jest.fn().mockResolvedValue({}),
  jwtVerify: jest.fn(),
  SignJWT: jest.fn(),
}));

type FakePool = { query: jest.Mock; end: jest.Mock; connectionString: string };
const created: FakePool[] = [];

jest.mock('@enterprise-platform/adapter-database', () => {
  const actual = jest.requireActual('@enterprise-platform/adapter-database');
  return {
    ...actual,
    createPostgresPool: jest.fn((connectionString: string) => {
      const pool = { connectionString, query: jest.fn(async () => ({ rows: [], rowCount: 0 })), end: jest.fn(async () => undefined) };
      created.push(pool);
      return pool;
    }),
  };
});

type Testable = {
  pool: { query: jest.Mock };
  withTenantCoreDatabase: <T>(tenantId: string, operation: (pool: FakePool) => Promise<T>) => Promise<T>;
};

describe('PlatformIdentityService - long-lived tenant pools and service snapshot cache', () => {
  let service: PlatformIdentityService;
  let testable: Testable;
  let configVersion = 1;

  beforeEach(() => {
    created.length = 0;
    configVersion = 1;
    process.env.TENANT_DB_SECRET = 'postgresql://u:p@db:5432/tenant';
    service = new PlatformIdentityService();
    testable = service as unknown as Testable;
    testable.pool = {
      query: jest.fn(async () => ({
        rows: [{ secret_ref: 'TENANT_DB_SECRET', database_name: 'tenant', config_version: configVersion }],
      })),
    };
  });

  afterEach(async () => {
    await service.onModuleDestroy().catch(() => undefined);
  });

  it('reuses one pool per tenant across calls and never ends it after an operation', async () => {
    const seen: FakePool[] = [];
    await testable.withTenantCoreDatabase('t1', async (pool) => seen.push(pool));
    await testable.withTenantCoreDatabase('t1', async (pool) => seen.push(pool));
    expect(seen[0]).toBe(seen[1]);
    expect(seen[0].end).not.toHaveBeenCalled();
    // Vẫn hỏi DB platform (tenant còn hoạt động) ở mỗi lần gọi.
    expect(testable.pool.query).toHaveBeenCalledTimes(2);
  });

  it('keeps tenants on separate pools', async () => {
    const a = await testable.withTenantCoreDatabase('t1', async (pool) => pool);
    const b = await testable.withTenantCoreDatabase('t2', async (pool) => pool);
    expect(a).not.toBe(b);
  });

  it('replaces the pool when the tenant database config version changes', async () => {
    const first = await testable.withTenantCoreDatabase('t1', async (pool) => pool);
    configVersion = 2;
    const second = await testable.withTenantCoreDatabase('t1', async (pool) => pool);
    expect(second).not.toBe(first);
    expect(first.end).toHaveBeenCalledTimes(1);
  });

  it('fails when the tenant has no active database, without creating a pool', async () => {
    testable.pool.query.mockResolvedValueOnce({ rows: [] });
    const before = created.length;
    await expect(testable.withTenantCoreDatabase('t9', async () => 1)).rejects.toThrow('Tenant chưa có database đang hoạt động.');
    expect(created.length).toBe(before);
  });

  it('serves internal organization snapshots from a short per-tenant cache', async () => {
    let now = 1_000_000;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      let built = 0;
      const snapshot = jest
        .spyOn(service, 'tenantOrganizationSnapshot')
        .mockImplementation(async (tenantId: string) => ({ tenantId, build: ++built }));
      const [a, b] = await Promise.all([
        service.tenantOrganizationSnapshotForService('t1'),
        service.tenantOrganizationSnapshotForService('t1'),
      ]);
      expect(a).toEqual({ tenantId: 't1', build: 1 });
      expect(b).toBe(a);
      expect(await service.tenantOrganizationSnapshotForService('t2')).toEqual({ tenantId: 't2', build: 2 });
      now += 9_999;
      expect(await service.tenantOrganizationSnapshotForService('t1')).toBe(a);
      now += 1;
      expect(await service.tenantOrganizationSnapshotForService('t1')).toEqual({ tenantId: 't1', build: 3 });
      expect(snapshot).toHaveBeenCalledTimes(3);

      snapshot.mockRejectedValueOnce(new Error('db down'));
      now += 10_000;
      await expect(service.tenantOrganizationSnapshotForService('t1')).rejects.toThrow('db down');
      expect(await service.tenantOrganizationSnapshotForService('t1')).toEqual({ tenantId: 't1', build: 4 });
    } finally {
      clock.mockRestore();
    }
  });
});
