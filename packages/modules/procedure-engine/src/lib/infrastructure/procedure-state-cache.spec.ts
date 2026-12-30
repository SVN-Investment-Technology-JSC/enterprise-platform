/**
 * Cache state của máy chạy quy trình: dấu phiên bản, dựng bản chụp (chỉ đọc lại dòng đã đổi), giới hạn tuổi, gộp lần
 * tải. Bản chạy với PostgreSQL thật (nhiều tiến trình, trigger, ghi ngoài kho) ở `procedure-state-cache.integration.spec.ts`.
 */
import {
  PROCEDURE_HISTORY_DEFINITION_CATEGORY,
  PROCEDURE_HISTORY_SOURCE_TYPE,
} from '@enterprise-platform/contracts-procedure-engine';
import {
  FETCH_INSTANCES_SQL,
  FETCH_VERSIONS_SQL,
  IDEMPOTENCY_SQL,
  LEGACY_STATE_SQL,
  LIST_DEFINITIONS_SQL,
  LIST_INSTANCES_SQL,
  ProcedureStateCache,
  buildProcedureStateSnapshot,
  coversStateToken,
  loadProcedureStateSnapshot,
  parseStateJson,
  readStateToken,
  sameStateToken,
  snapshotJson,
  stateCacheOptionsFromEnv,
  type ProcedureStateSnapshot,
  type ProcedureStateToken,
} from './procedure-state-cache.js';

const token = (version: number, xmin = String(1000 + version)): ProcedureStateToken => ({ version: BigInt(version), xmin });

/** DB giả: các bảng chiếu tối thiểu, trả lời đúng các câu SQL của bản chụp và ghi lại từng câu. */
function fakeDb() {
  const tables = {
    definitions: [] as { id: string; versionId: string; xmin: string; json: string }[],
    instances: [] as { id: string; xmin: string; json: string }[],
    idempotency: '{}',
    legacy: '{"definitions":[],"instances":[],"idempotency":{}}',
  };
  const calls: { sql: string; params: unknown[] }[] = [];
  const db = {
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      if (sql === LIST_DEFINITIONS_SQL) {
        return { rows: tables.definitions.map((row) => ({ id: row.id, version_id: row.versionId, xmin: row.xmin })) };
      }
      if (sql === LIST_INSTANCES_SQL) return { rows: tables.instances.map((row) => ({ id: row.id, xmin: row.xmin })) };
      if (sql === FETCH_VERSIONS_SQL) {
        const ids = params[0] as string[];
        return { rows: tables.definitions.filter((row) => ids.includes(row.versionId)).map((row) => ({ id: row.versionId, json: row.json })) };
      }
      if (sql === FETCH_INSTANCES_SQL) {
        const ids = params[0] as string[];
        return { rows: tables.instances.filter((row) => ids.includes(row.id)).map((row) => ({ id: row.id, json: row.json })) };
      }
      if (sql === IDEMPOTENCY_SQL) return { rows: [{ json: tables.idempotency }] };
      if (sql === LEGACY_STATE_SQL) return { rows: [{ json: tables.legacy }] };
      throw new Error(`SQL lạ trong test: ${sql}`);
    },
  };
  const fetched = (sql: string) => calls.filter((call) => call.sql === sql).flatMap((call) => call.params[0] as string[]);
  return { tables, calls, db, fetched };
}

const definitionJson = (id: string, name: string) => JSON.stringify({ id, name, steps: [] });
const instanceJson = (id: string, title: string) => JSON.stringify({ id, title, definitionId: 'd1', activity: [] });

describe('dấu phiên bản của runtime_state', () => {
  it('đọc từ dòng SQL; thiếu dòng hoặc thiếu cột thì không có dấu', () => {
    expect(readStateToken({ version: '12', xmin: '777' })).toEqual({ version: BigInt(12), xmin: '777' });
    expect(readStateToken(undefined)).toBeUndefined();
    expect(readStateToken({ version: null, xmin: '1' })).toBeUndefined();
  });

  it('trùng khi cả version lẫn xmin trùng; bản chụp mới hơn dấu đã thấy thì vẫn dùng được', () => {
    expect(sameStateToken(token(3, 'a'), token(3, 'a'))).toBe(true);
    // Bản app cũ ghi state không tăng version nhưng xmin vẫn đổi: không được coi là trùng.
    expect(sameStateToken(token(3, 'a'), token(3, 'b'))).toBe(false);
    const snapshot = { token: token(5) } as ProcedureStateSnapshot;
    expect(coversStateToken(snapshot, token(5))).toBe(true);
    expect(coversStateToken(snapshot, token(4))).toBe(true);
    expect(coversStateToken(snapshot, token(6))).toBe(false);
    expect(coversStateToken(snapshot, token(5, 'khác'))).toBe(false);
  });
});

describe('bản chụp state', () => {
  it('lần đầu đọc mọi snapshot, giữ đúng thứ tự câu liệt kê; câu liệt kê loại lịch sử 1Office', async () => {
    const { tables, db, calls, fetched } = fakeDb();
    tables.definitions.push(
      { id: 'd1', versionId: 'v1', xmin: '10', json: definitionJson('d1', 'A') },
      { id: 'd2', versionId: 'v2', xmin: '10', json: definitionJson('d2', 'B') },
    );
    tables.instances.push({ id: 'i2', xmin: '20', json: instanceJson('i2', 'mới') }, { id: 'i1', xmin: '11', json: instanceJson('i1', 'cũ') });
    tables.idempotency = '{"start:k":"i1"}';
    const snapshot = await loadProcedureStateSnapshot(db, token(1), undefined, undefined, 0);
    expect(fetched(FETCH_VERSIONS_SQL).sort()).toEqual(['v1', 'v2']);
    expect(fetched(FETCH_INSTANCES_SQL).sort()).toEqual(['i1', 'i2']);
    expect(calls.find((call) => call.sql === LIST_DEFINITIONS_SQL)?.params).toEqual([PROCEDURE_HISTORY_DEFINITION_CATEGORY]);
    expect(calls.find((call) => call.sql === LIST_INSTANCES_SQL)?.params).toEqual([PROCEDURE_HISTORY_SOURCE_TYPE]);
    expect(calls.find((call) => call.sql === FETCH_INSTANCES_SQL)?.params[1]).toBe(PROCEDURE_HISTORY_SOURCE_TYPE);
    const state = parseStateJson(snapshotJson(snapshot));
    expect(state.definitions.map((item) => item.id)).toEqual(['d1', 'd2']);
    expect(state.instances.map((item) => item.id)).toEqual(['i2', 'i1']);
    expect(state.idempotency).toEqual({ 'start:k': 'i1' });
  });

  it('tải lại chỉ đọc dòng đã đổi dấu, dòng mới và quy trình đổi phiên bản; dòng đã xoá biến mất', async () => {
    const { tables, db, calls, fetched } = fakeDb();
    tables.definitions.push({ id: 'd1', versionId: 'v1', xmin: '10', json: definitionJson('d1', 'A') });
    tables.instances.push(
      { id: 'i1', xmin: '11', json: instanceJson('i1', 'một') },
      { id: 'i2', xmin: '12', json: instanceJson('i2', 'hai') },
      { id: 'i3', xmin: '13', json: instanceJson('i3', 'ba') },
    );
    const first = await loadProcedureStateSnapshot(db, token(1), undefined, undefined, 0);
    calls.length = 0;
    // i2 được ghi lại, i3 bị xoá, i4 mới; quy trình d1 công bố phiên bản mới.
    tables.instances = [
      { id: 'i4', xmin: '30', json: instanceJson('i4', 'bốn') },
      { id: 'i1', xmin: '11', json: instanceJson('i1', 'một') },
      { id: 'i2', xmin: '31', json: instanceJson('i2', 'hai (sửa)') },
    ];
    tables.definitions = [{ id: 'd1', versionId: 'v9', xmin: '30', json: definitionJson('d1', 'A2') }];
    const second = await loadProcedureStateSnapshot(db, token(2), first, undefined, 0);
    expect(fetched(FETCH_INSTANCES_SQL).sort()).toEqual(['i2', 'i4']);
    expect(fetched(FETCH_VERSIONS_SQL)).toEqual(['v9']);
    const state = parseStateJson(snapshotJson(second));
    expect(state.instances.map((item) => [item.id, item.title])).toEqual([['i4', 'bốn'], ['i1', 'một'], ['i2', 'hai (sửa)']]);
    expect(state.definitions[0]?.name).toBe('A2');
  });

  it('dòng vừa ghi trong transaction lấy từ bản đã ghi, không đọc lại từ DB', async () => {
    const { tables, db, fetched } = fakeDb();
    tables.definitions.push({ id: 'd1', versionId: 'v1', xmin: '10', json: definitionJson('d1', 'A') });
    tables.instances.push({ id: 'i1', xmin: '11', json: instanceJson('i1', 'một') });
    const base = await loadProcedureStateSnapshot(db, token(1), undefined, undefined, 0);
    tables.instances = [{ id: 'i1', xmin: '40', json: instanceJson('i1', 'một (đã duyệt)') }];
    const written = { instances: new Map([['i1', instanceJson('i1', 'một (đã duyệt)')]]), versions: new Map<string, string>() };
    const before = fetched(FETCH_INSTANCES_SQL).length;
    const next = await loadProcedureStateSnapshot(db, token(2), base, written, 0);
    expect(fetched(FETCH_INSTANCES_SQL)).toHaveLength(before);
    expect(parseStateJson(snapshotJson(next)).instances[0]?.title).toBe('một (đã duyệt)');
  });

  it('bảng chiếu trống thì state là nguyên JSON runtime_state; JSON null thành state rỗng như đường đọc cũ', async () => {
    const { tables, db } = fakeDb();
    tables.legacy = '{"definitions":[{"id":"x"}],"instances":[],"idempotency":{"a":"b"}}';
    const legacy = await loadProcedureStateSnapshot(db, token(1), undefined, undefined, 0);
    expect(parseStateJson(snapshotJson(legacy))).toEqual({ definitions: [{ id: 'x' }], instances: [], idempotency: { a: 'b' } });
    tables.legacy = 'null';
    const empty = await loadProcedureStateSnapshot(db, token(2), undefined, undefined, 0);
    expect(parseStateJson(snapshotJson(empty))).toEqual({ definitions: [], instances: [], idempotency: {} });
  });

  it('thiếu snapshot của một dòng đã liệt kê (có ai ghi lách khoá) thì báo lỗi, không trả state lệch', async () => {
    const { tables, db } = fakeDb();
    tables.definitions.push({ id: 'd1', versionId: 'v1', xmin: '10', json: definitionJson('d1', 'A') });
    tables.instances.push({ id: 'i1', xmin: '11', json: instanceJson('i1', 'một') });
    const realQuery = db.query.bind(db);
    db.query = async (sql: string, params: unknown[] = []) =>
      sql === FETCH_INSTANCES_SQL ? { rows: [] } : realQuery(sql, params);
    await expect(loadProcedureStateSnapshot(db, token(1), undefined, undefined, 0)).rejects.toThrow(/đổi trong lúc/);
  });

  it('ghép một chuỗi JSON cho cả state, nhớ đúng vị trí từng dòng (cả chữ có dấu)', () => {
    const built = buildProcedureStateSnapshot(
      token(1),
      0,
      [{ id: 'd1', token: 'v1:1', json: definitionJson('d1', 'Quy trình duyệt chi') }],
      [
        { id: 'i1', token: '5', json: instanceJson('i1', 'Hồ sơ “đặc biệt” ñ 😀') },
        { id: 'i2', token: '6', json: instanceJson('i2', 'hai') },
      ],
      '{"start:k":"i1"}',
    );
    expect(JSON.parse(built.json)).toEqual({
      definitions: [JSON.parse(definitionJson('d1', 'Quy trình duyệt chi'))],
      instances: [JSON.parse(instanceJson('i1', 'Hồ sơ “đặc biệt” ñ 😀')), JSON.parse(instanceJson('i2', 'hai'))],
      idempotency: { 'start:k': 'i1' },
    });
    const [first, second] = built.instances;
    expect(built.json.slice(first!.start, first!.end)).toBe(instanceJson('i1', 'Hồ sơ “đặc biệt” ñ 😀'));
    expect(built.json.slice(second!.start, second!.end)).toBe(instanceJson('i2', 'hai'));
    const empty = buildProcedureStateSnapshot(token(1), 0, [], [], '{}');
    expect(JSON.parse(empty.json)).toEqual({ definitions: [], instances: [], idempotency: {} });
  });

  it('mỗi lần đọc là một bản sao riêng: bên gọi sửa không ảnh hưởng lần đọc sau', async () => {
    const { tables, db } = fakeDb();
    tables.definitions.push({ id: 'd1', versionId: 'v1', xmin: '10', json: definitionJson('d1', 'A') });
    tables.instances.push({ id: 'i1', xmin: '11', json: instanceJson('i1', 'một') });
    const snapshot = await loadProcedureStateSnapshot(db, token(1), undefined, undefined, 0);
    const first = parseStateJson(snapshotJson(snapshot));
    first.instances[0]!.title = 'bị sửa';
    first.instances.pop();
    expect(parseStateJson(snapshotJson(snapshot)).instances[0]?.title).toBe('một');
  });
});

describe('ProcedureStateCache', () => {
  const snapshot = (version: number, loadedAt: number, chars = 0): ProcedureStateSnapshot =>
    buildProcedureStateSnapshot(token(version), loadedAt, [], chars ? [{ id: 'i', token: '1', json: `"${'x'.repeat(chars)}"` }] : [], '{}');

  it('chỉ dùng bản chụp khi dấu trùng và chưa quá tuổi tối đa (chặn trên độ trễ)', () => {
    let now = 0;
    const cache = new ProcedureStateCache<object>({ enabled: true, maxAgeMs: 1000, maxChars: 1e6, now: () => now });
    const key = {};
    cache.remember(key, snapshot(4, 0));
    expect(cache.hit(key, token(4))).toBeDefined();
    expect(cache.hit(key, token(5))).toBeUndefined();
    expect(cache.hit(key, token(4, 'xmin khác'))).toBeUndefined();
    now = 999;
    expect(cache.hit(key, token(4))).toBeDefined();
    now = 1000;
    expect(cache.hit(key, token(4))).toBeUndefined();
    // Quá tuổi vẫn dùng lại được dòng cũ khi tải lại.
    expect(cache.peek(key)?.token.version).toBe(BigInt(4));
  });

  it('không để bản chụp cũ hơn đè bản mới hơn; bản quá lớn thì không giữ', () => {
    const cache = new ProcedureStateCache<object>({ enabled: true, maxAgeMs: 1000, maxChars: 100, now: () => 0 });
    const key = {};
    cache.remember(key, snapshot(7, 0));
    cache.remember(key, snapshot(6, 0));
    expect(cache.peek(key)?.token.version).toBe(BigInt(7));
    cache.remember(key, snapshot(8, 0, 500));
    expect(cache.peek(key)).toBeUndefined();
  });

  it('tắt thì không giữ gì', () => {
    const cache = new ProcedureStateCache<object>({ enabled: false, maxAgeMs: 1000, maxChars: 100, now: () => 0 });
    const key = {};
    cache.remember(key, snapshot(1, 0));
    expect(cache.peek(key)).toBeUndefined();
    expect(cache.enabled).toBe(false);
  });

  it('gộp các lần tải chạy cùng lúc; lần tải đang chạy cũ hơn dấu đã thấy thì tải riêng', async () => {
    const cache = new ProcedureStateCache<object>({ enabled: true, maxAgeMs: 1000, maxChars: 1e6, now: () => 0 });
    const key = {};
    let release: (value: ProcedureStateSnapshot) => void = () => undefined;
    const slow = jest.fn(() => new Promise<ProcedureStateSnapshot>((resolve) => { release = resolve; }));
    const first = cache.load(key, token(3), slow);
    const second = cache.load(key, token(3), jest.fn(async () => snapshot(99, 0)));
    release(snapshot(3, 0));
    expect((await first)?.token.version).toBe(BigInt(3));
    expect((await second)?.token.version).toBe(BigInt(3));
    expect(slow).toHaveBeenCalledTimes(1);

    let releaseOld: (value: ProcedureStateSnapshot) => void = () => undefined;
    const old = cache.load(key, token(3), () => new Promise<ProcedureStateSnapshot>((resolve) => { releaseOld = resolve; }));
    const fresh = jest.fn(async () => snapshot(4, 0));
    const newer = cache.load(key, token(4), fresh);
    releaseOld(snapshot(3, 0));
    await old;
    expect((await newer)?.token.version).toBe(BigInt(4));
    expect(fresh).toHaveBeenCalledTimes(1);
  });

  it('lần tải đang chạy lỗi thì lần sau tự tải', async () => {
    const cache = new ProcedureStateCache<object>({ enabled: true, maxAgeMs: 1000, maxChars: 1e6, now: () => 0 });
    const key = {};
    const failing = cache.load(key, token(1), async () => { throw new Error('mất kết nối'); });
    const retry = cache.load(key, token(1), async () => snapshot(1, 0));
    await expect(failing).rejects.toThrow('mất kết nối');
    expect((await retry)?.token.version).toBe(BigInt(1));
  });

  it('đọc cấu hình từ env: mặc định bật, PROCEDURE_STATE_CACHE=off thì tắt', () => {
    expect(stateCacheOptionsFromEnv({}).enabled).toBe(true);
    expect(stateCacheOptionsFromEnv({ PROCEDURE_STATE_CACHE: 'off' }).enabled).toBe(false);
    expect(stateCacheOptionsFromEnv({ PROCEDURE_STATE_CACHE_MAX_AGE_MS: '5000' }).maxAgeMs).toBe(5000);
    expect(stateCacheOptionsFromEnv({ PROCEDURE_STATE_CACHE_MAX_AGE_MS: 'abc' }).maxAgeMs).toBe(60_000);
  });
});
