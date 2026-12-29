import {
  SCHEMA_PROBE_NEGATIVE_TTL_MS,
  databaseIdentity,
  rememberSchemaFact,
  resetSchemaProbeCache,
  schemaFlags,
  schemaReady,
} from './schema-probe.js';

/** Client giả mang định danh DB như `pg.Client`, đếm số lần hỏi. */
function fakeClient(database: string, rows: () => unknown[]) {
  const calls: string[] = [];
  return {
    calls,
    client: {
      host: 'db',
      port: 5432,
      database,
      async query(text: string) {
        calls.push(text);
        return { rows: rows() };
      },
    },
  };
}

describe('schema probe cache', () => {
  let now = 1_000;
  beforeEach(() => {
    now = 1_000;
    resetSchemaProbeCache(() => now);
  });

  it('reads the database identity from pg clients and pools', () => {
    expect(databaseIdentity({ host: 'h', port: 5432, database: 'savina' })).toBe('h:5432/savina');
    expect(databaseIdentity({ options: { connectionString: 'postgresql://u:secret@tenant-db:5433/posotec?sslmode=disable' } })).toBe(
      'tenant-db:5433/posotec',
    );
    expect(databaseIdentity({ options: { connectionString: 'postgresql://u@tenant-db/anphat' } })).toBe('tenant-db:5432/anphat');
    expect(databaseIdentity({ options: { host: 'h', port: 1, database: 'x' } })).toBe('h:1/x');
    expect(databaseIdentity({ query: async () => ({ rows: [] }) })).toBeUndefined();
    expect(databaseIdentity(null)).toBeUndefined();
  });

  it('remembers a positive result forever (hit after the first miss)', async () => {
    const db = fakeClient('t1', () => [{ ok: true }]);
    const sql = `SELECT to_regclass('hrm_schema.x') IS NOT NULL AS ok`;
    expect(await schemaReady(db.client, sql)).toBe(true);
    now += 365 * 24 * 3600_000;
    expect(await schemaReady(db.client, sql)).toBe(true);
    expect(db.calls).toHaveLength(1);
  });

  it('asks again after the negative TTL so a migration applied later is picked up', async () => {
    let ready = false;
    const db = fakeClient('t1', () => [{ ok: ready }]);
    const sql = `SELECT to_regclass('hrm_schema.x') IS NOT NULL AS ok`;
    expect(await schemaReady(db.client, sql)).toBe(false);
    ready = true;
    now += SCHEMA_PROBE_NEGATIVE_TTL_MS - 1;
    expect(await schemaReady(db.client, sql)).toBe(false);
    expect(db.calls).toHaveLength(1);
    now += 2;
    expect(await schemaReady(db.client, sql)).toBe(true);
    expect(db.calls).toHaveLength(2);
  });

  it('treats "no row" from SELECT 1 FROM information_schema.columns as missing', async () => {
    const db = fakeClient('t1', () => []);
    expect(await schemaReady(db.client, 'SELECT 1 FROM information_schema.columns WHERE false')).toBe(false);
    const present = fakeClient('t2', () => [{ '?column?': 1 }]);
    expect(await schemaReady(present.client, 'SELECT 1 FROM information_schema.columns WHERE true')).toBe(true);
    const relation = fakeClient('t3', () => [{ relation: null }]);
    expect(await schemaReady(relation.client, `SELECT to_regclass('x')::text AS relation`)).toBe(false);
    const emptyRow = fakeClient('t4', () => [{}]);
    expect(await schemaReady(emptyRow.client, 'SELECT 1 FROM information_schema.columns WHERE true')).toBe(true);
  });

  it('reads the aliased column like the old call sites did', async () => {
    // Câu `AS ok` mà dòng trả về chỉ có `ready` (bản giả cũ): coi như chưa có, đúng như `rows[0]?.ok === true`.
    const mismatched = fakeClient('alias-1', () => [{ ready: true }]);
    expect(await schemaReady(mismatched.client, `SELECT to_regclass('hrm_schema.request_time_rules') IS NOT NULL AS ok`)).toBe(false);
    const counted = fakeClient('alias-2', () => [{ ready: false }]);
    expect(
      await schemaReady(counted.client, `SELECT count(*) = 4 AS ready FROM information_schema.columns WHERE table_name = 'settings'`),
    ).toBe(false);
    const quoted = fakeClient('alias-3', () => [{ exists: true }]);
    expect(await schemaReady(quoted.client, `SELECT to_regclass('hrm_schema.employee_profiles') IS NOT NULL AS "exists"`)).toBe(true);
    const cast = fakeClient('alias-4', () => [{ ok: 1 }]);
    expect(await schemaReady(cast.client, `SELECT CAST(to_regclass('x') AS text) IS NOT NULL AS ok`)).toBe(true);
  });

  it('calls query exactly like the old call sites (no second argument without parameters)', async () => {
    const query = jest.fn(async () => ({ rows: [{ ok: true }] }));
    await schemaReady({ query }, 'SELECT true AS ok');
    expect(query.mock.calls[0]).toEqual(['SELECT true AS ok']);
    await schemaReady({ query }, 'SELECT $1::text IS NOT NULL AS ok', ['a']);
    expect(query.mock.calls[1]).toEqual(['SELECT $1::text IS NOT NULL AS ok', ['a']]);
  });

  it('keeps tenants (databases) apart', async () => {
    const savina = fakeClient('savina', () => [{ ok: true }]);
    const posotec = fakeClient('posotec', () => [{ ok: false }]);
    const sql = `SELECT to_regclass('crm_schema.x') IS NOT NULL AS ok`;
    expect(await schemaReady(savina.client, sql)).toBe(true);
    expect(await schemaReady(posotec.client, sql)).toBe(false);
    expect(await schemaReady(savina.client, sql)).toBe(true);
    expect(savina.calls).toHaveLength(1);
    expect(posotec.calls).toHaveLength(1);
  });

  it('keys by SQL parameters too', async () => {
    const db = fakeClient('t1', () => [{ ready: true }]);
    const sql = 'SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = $1) AS ready';
    await schemaReady(db.client, sql, ['a']);
    await schemaReady(db.client, sql, ['b']);
    await schemaReady(db.client, sql, ['a']);
    expect(db.calls).toHaveLength(2);
  });

  it('never caches without a database identity (test fakes keep their behaviour)', async () => {
    const calls: string[] = [];
    const db = { query: async (sql: string) => (calls.push(sql), { rows: [{ ok: true }] }) };
    await schemaReady(db, 'SELECT true AS ok');
    await schemaReady(db, 'SELECT true AS ok');
    expect(calls).toHaveLength(2);
  });

  it('shares one in-flight query between concurrent callers and does not remember errors', async () => {
    let release: (value: { rows: unknown[] }) => void = () => undefined;
    let calls = 0;
    const db = {
      host: 'db',
      port: 5432,
      database: 'inflight',
      query: () => {
        calls += 1;
        return new Promise<{ rows: unknown[] }>((resolve) => (release = resolve));
      },
    };
    const a = schemaReady(db, 'SELECT true AS ok');
    const b = schemaReady(db, 'SELECT true AS ok');
    release({ rows: [{ ok: true }] });
    expect(await Promise.all([a, b])).toEqual([true, true]);
    expect(calls).toBe(1);

    const failing = { host: 'db', port: 5432, database: 'failing', query: jest.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue({ rows: [{ ok: true }] }) };
    await expect(schemaReady(failing, 'SELECT true AS ok')).rejects.toThrow('boom');
    expect(await schemaReady(failing, 'SELECT true AS ok')).toBe(true);
    expect(failing.query).toHaveBeenCalledTimes(2);
  });

  it('remembers multi-flag rows only when every flag is present', async () => {
    let row: Record<string, unknown> = { keys: true, has_link: false };
    const db = fakeClient('flags', () => [row]);
    const sql = 'SELECT a AS keys, b AS has_link';
    expect(await schemaFlags(db.client, sql)).toEqual({ keys: true, has_link: false });
    row = { keys: true, has_link: true };
    expect(await schemaFlags(db.client, sql)).toEqual({ keys: true, has_link: false });
    now += SCHEMA_PROBE_NEGATIVE_TTL_MS;
    expect(await schemaFlags(db.client, sql)).toEqual({ keys: true, has_link: true });
    now += 10 * SCHEMA_PROBE_NEGATIVE_TTL_MS;
    expect(await schemaFlags(db.client, sql)).toEqual({ keys: true, has_link: true });
    expect(db.calls).toHaveLength(2);
  });

  it('supports custom settled checks', async () => {
    let n = 1;
    const db = fakeClient('count', () => [{ n }]);
    const load = async () => Number(((await db.client.query('count')).rows[0] as { n: number }).n);
    expect(await rememberSchemaFact(db.client, 'count', load, (value) => value === 2)).toBe(1);
    n = 2;
    now += SCHEMA_PROBE_NEGATIVE_TTL_MS;
    expect(await rememberSchemaFact(db.client, 'count', load, (value) => value === 2)).toBe(2);
    now += 10 * SCHEMA_PROBE_NEGATIVE_TTL_MS;
    expect(await rememberSchemaFact(db.client, 'count', load, (value) => value === 2)).toBe(2);
    expect(db.calls).toHaveLength(2);
  });
});
