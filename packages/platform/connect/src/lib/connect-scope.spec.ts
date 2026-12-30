import { ConnectScope, SCOPE_CONTEXT_TTL_MS, type ScopeActor } from './connect-scope.js';
import type { ConnectDatabases } from './connect-deps.js';

/**
 * DB giả cho phần tính phạm vi: người dùng `u-*` giữ một chức danh dưới đơn vị `unit-<tenant>`, đơn vị đó có cha `root-<tenant>`;
 * thành viên nhánh là chính người đó. Đếm số truy vấn theo tenant để kiểm trúng/trượt bộ nhớ đệm.
 */
function fakeDatabases() {
  const queries = new Map<string, number>();
  const databases = {
    async pool(tenantId: string) {
      return {
        async query(text: string, values?: unknown[]) {
          queries.set(tenantId, (queries.get(tenantId) ?? 0) + 1);
          if (text.includes('SELECT DISTINCT pos.parent_id AS id')) return { rows: [{ id: `unit-${tenantId}` }] };
          if (text.includes('WITH RECURSIVE up AS')) return { rows: [{ id: `unit-${tenantId}` }, { id: `root-${tenantId}` }] };
          if (text.includes('WITH RECURSIVE tree AS')) return { rows: [{ id: `unit-${tenantId}` }] };
          if (text.includes('WITH a AS')) return { rows: [{ employee_id: null, user_id: `member-of-${tenantId}` }] };
          if (text.includes('WITH RECURSIVE g AS')) return { rows: [{ grants: 0, unit_ids: [] }] };
          throw new Error(`unexpected query ${text.slice(0, 40)} ${JSON.stringify(values)}`);
        },
      };
    },
  } as unknown as ConnectDatabases;
  return { databases, queries: (tenantId: string) => queries.get(tenantId) ?? 0 };
}

const actor = (patch: Partial<ScopeActor> = {}): ScopeActor => ({
  userId: 'u-1',
  viewAll: false,
  inboxShared: false,
  messageAny: false,
  revision: '5',
  ...patch,
});

describe('ConnectScope.context cache', () => {
  let now = 0;
  beforeEach(() => {
    now = 0;
  });

  it('reuses the computed scope for the same user and revision within the TTL', async () => {
    const { databases, queries } = fakeDatabases();
    const scope = new ConnectScope(databases, SCOPE_CONTEXT_TTL_MS, () => now);
    const first = await scope.context('t1', actor());
    expect(first.unitChain).toEqual(['unit-t1', 'root-t1']);
    expect(first.branchUserIds).toEqual(['member-of-t1']);
    const used = queries('t1');
    now = SCOPE_CONTEXT_TTL_MS - 1;
    const second = await scope.context('t1', actor({ inboxShared: true }));
    expect(queries('t1')).toBe(used);
    // Cờ quyền lấy từ actor của lần gọi này, không phải lần đã giữ.
    expect(second.inboxShared).toBe(true);
    expect(second.unitChain).toEqual(first.unitChain);
  });

  it('recomputes after the TTL (org chart changes) and immediately when the revision changes', async () => {
    const { databases, queries } = fakeDatabases();
    const scope = new ConnectScope(databases, SCOPE_CONTEXT_TTL_MS, () => now);
    await scope.context('t1', actor());
    const once = queries('t1');
    await scope.context('t1', actor({ revision: '6' }));
    expect(queries('t1')).toBe(once * 2);
    now = SCOPE_CONTEXT_TTL_MS;
    await scope.context('t1', actor({ revision: '6' }));
    expect(queries('t1')).toBe(once * 3);
  });

  it('never caches without a revision', async () => {
    const { databases, queries } = fakeDatabases();
    const scope = new ConnectScope(databases, SCOPE_CONTEXT_TTL_MS, () => now);
    await scope.context('t1', actor({ revision: undefined }));
    const once = queries('t1');
    await scope.context('t1', actor({ revision: undefined }));
    expect(queries('t1')).toBe(once * 2);
  });

  it('keeps tenants, users and the personal-only mode apart', async () => {
    const { databases, queries } = fakeDatabases();
    const scope = new ConnectScope(databases, SCOPE_CONTEXT_TTL_MS, () => now);
    const a = await scope.context('t1', actor());
    const b = await scope.context('t2', actor());
    expect(a.unitChain).toEqual(['unit-t1', 'root-t1']);
    expect(b.unitChain).toEqual(['unit-t2', 'root-t2']);
    const personal = await scope.context('t1', actor({ personalOnly: true }));
    expect(personal.branchUserIds).toEqual([]);
    const other = await scope.context('t1', actor({ userId: 'u-2' }));
    expect(other.userId).toBe('u-2');
    expect(queries('t1')).toBeGreaterThan(queries('t2'));
  });

  it('skips all queries for view-all users', async () => {
    const { databases, queries } = fakeDatabases();
    const scope = new ConnectScope(databases, SCOPE_CONTEXT_TTL_MS, () => now);
    expect(await scope.context('t1', actor({ viewAll: true }))).toMatchObject({ unitChain: [], branchUserIds: [] });
    expect(queries('t1')).toBe(0);
  });

  it('does not keep failures', async () => {
    let fail = true;
    const databases = {
      async pool() {
        return {
          async query(text: string) {
            if (fail) throw new Error('db down');
            if (text.includes('SELECT DISTINCT pos.parent_id AS id')) return { rows: [] };
            return { rows: [{ grants: 0, unit_ids: [] }] };
          },
        };
      },
    } as unknown as ConnectDatabases;
    const scope = new ConnectScope(databases, SCOPE_CONTEXT_TTL_MS, () => now);
    await expect(scope.context('t1', actor())).rejects.toThrow('db down');
    fail = false;
    await expect(scope.context('t1', actor())).resolves.toMatchObject({ unitChain: [], branchUserIds: [] });
  });
});
