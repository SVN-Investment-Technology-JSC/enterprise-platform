import { DataScopeResolver, type DataScopeQueryable } from './data-scope-resolver.js';

/** DB giả: phạm vi của mỗi người là một đơn vị, đếm số lần tính. */
function fakeDb(unitsFor: (userId: string) => string[] | null) {
  let scopeQueries = 0;
  const db: DataScopeQueryable = {
    async query<R>(text: string, values?: unknown[]) {
      if (text.includes('WITH RECURSIVE g AS')) {
        scopeQueries += 1;
        const units = unitsFor(String(values?.[0]));
        return { rows: [{ grants: units ? 1 : 0, unit_ids: units ?? [] }] as R[] };
      }
      // membersOfUnits
      return { rows: [] as R[] };
    },
  };
  return { db, scopeQueries: () => scopeQueries };
}

describe('DataScopeResolver', () => {
  let now = 0;
  beforeEach(() => {
    now = 0;
  });

  it('hits within the TTL and recomputes after it', async () => {
    const { db, scopeQueries } = fakeDb(() => ['u1']);
    const resolver = new DataScopeResolver(15_000, () => now);
    expect((await resolver.resolve('t', db, 'a', 'hrm.request'))?.unitIds).toEqual(['u1']);
    now = 14_999;
    await resolver.resolve('t', db, 'a', 'hrm.request');
    expect(scopeQueries()).toBe(1);
    now = 15_000;
    await resolver.resolve('t', db, 'a', 'hrm.request');
    expect(scopeQueries()).toBe(2);
  });

  it('drops the cached scope immediately when the authorization revision changes', async () => {
    let units: string[] | null = ['u1'];
    const { db, scopeQueries } = fakeDb(() => units);
    const resolver = new DataScopeResolver(60_000, () => now);
    expect((await resolver.resolve('t', db, 'a', 'hrm.request', '10'))?.unitIds).toEqual(['u1']);
    units = null;
    expect((await resolver.resolve('t', db, 'a', 'hrm.request', '10'))?.unitIds).toEqual(['u1']);
    expect(await resolver.resolve('t', db, 'a', 'hrm.request', '11')).toBeNull();
    expect(scopeQueries()).toBe(2);
  });

  it('keeps tenants, users and areas apart', async () => {
    const { db, scopeQueries } = fakeDb((userId) => [`unit-of-${userId}`]);
    const resolver = new DataScopeResolver(60_000, () => now);
    expect((await resolver.resolve('t1', db, 'a', 'hrm.request'))?.unitIds).toEqual(['unit-of-a']);
    expect((await resolver.resolve('t2', db, 'a', 'hrm.request'))?.unitIds).toEqual(['unit-of-a']);
    expect((await resolver.resolve('t1', db, 'b', 'hrm.request'))?.unitIds).toEqual(['unit-of-b']);
    await resolver.resolve('t1', db, 'a', 'connect.customer');
    expect(scopeQueries()).toBe(4);
    await resolver.resolve('t2', db, 'a', 'hrm.request');
    expect(scopeQueries()).toBe(4);
  });

  it('shares one computation between concurrent callers and forgets failures', async () => {
    let fail = true;
    let calls = 0;
    const db: DataScopeQueryable = {
      async query<R>(text: string) {
        if (text.includes('WITH RECURSIVE g AS')) {
          calls += 1;
          if (fail) throw new Error('boom');
          return { rows: [{ grants: 1, unit_ids: [] }] as R[] };
        }
        return { rows: [] as R[] };
      },
    };
    const resolver = new DataScopeResolver(60_000, () => now);
    const results = await Promise.allSettled([resolver.resolve('t', db, 'a', 'hrm.request'), resolver.resolve('t', db, 'a', 'hrm.request')]);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(calls).toBe(1);
    fail = false;
    expect(await resolver.resolve('t', db, 'a', 'hrm.request')).toEqual({ unitIds: [], employeeIds: [], userIds: [] });
    expect(calls).toBe(2);
  });

  it('evicts the oldest entry when full', async () => {
    const { db, scopeQueries } = fakeDb(() => ['u']);
    const resolver = new DataScopeResolver(60_000, () => now, 2);
    await resolver.resolve('t', db, 'a', 'hrm.request');
    await resolver.resolve('t', db, 'b', 'hrm.request');
    await resolver.resolve('t', db, 'c', 'hrm.request');
    await resolver.resolve('t', db, 'b', 'hrm.request');
    expect(scopeQueries()).toBe(3);
    await resolver.resolve('t', db, 'a', 'hrm.request');
    expect(scopeQueries()).toBe(4);
  });
});
