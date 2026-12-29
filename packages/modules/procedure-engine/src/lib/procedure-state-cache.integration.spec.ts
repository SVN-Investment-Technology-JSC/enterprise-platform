/**
 * Cache state của máy chạy quy trình trên PostgreSQL thật: mỗi lần đọc chỉ hỏi dấu `version`/`xmin` của runtime_state,
 * nhiều tiến trình (mỗi tiến trình một pool, một cache) luôn thấy lần ghi của nhau ngay ở lần đọc kế tiếp, câu ghi
 * ngoài kho (SQL tay, migration) đi qua trigger của migration 0017, và kết quả luôn đúng như đường đọc cũ (tắt cache).
 *
 * Chạy khi đặt `PROCEDURE_TEST_ADMIN_URL` (PostgreSQL cục bộ dùng xong bỏ, chỉ nhận localhost); không có thì bỏ qua cả file.
 */
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  createPostgresPool,
  type PostgresPoolRegistry,
  type TenantDatabaseRegistry,
} from '@enterprise-platform/adapter-database';
import type { CreateProcedureDefinitionRequest } from '@enterprise-platform/contracts-procedure-engine';
import type { Pool } from 'pg';
import { ProcedureEngineApplication } from './application/procedure-engine.application.js';
import type { ProcedureTenantState } from './application/procedure-store.port.js';
import type { ProcedureActor } from './domain/procedure-authorization.js';
import { PostgresProcedureStore, type PostgresProcedureStoreOptions } from './infrastructure/postgres-procedure-store.js';

const TEST_WORKSPACE_LINK = { projectId: '0a0a0a0a-0000-4000-8000-00000000d001', projectCode: 'DA-TEST' };
const ADMIN_URL_ENV = 'PROCEDURE_TEST_ADMIN_URL';
const integration = process.env[ADMIN_URL_ENV] ? describe : describe.skip;
const MIGRATIONS = resolve(process.cwd(), '../../../migrations');
const CORE_PREREQUISITES = [
  'tenant/core/0001-core-schema.sql',
  'tenant/core/0002-organization-soft-delete.sql',
  'tenant/core/0003-organization-tree-layout.sql',
  'tenant/core/0004-organization-category.sql',
  'tenant/core/0005-organization-head-position.sql',
];
const VERSION_MIGRATION = '0017-runtime-state-version.sql';

const TENANT = randomUUID();
const [REQUESTER, CHECKER] = [randomUUID(), randomUUID()];
/** Người duyệt bước 2: chỉ cần có tên trong quy trình, các thao tác ở đây đều của người tạo. */
const person = (userId: string, overrides: Partial<ProcedureActor> = {}): ProcedureActor => ({
  tenantId: TENANT,
  userId,
  displayName: `Người ${userId.slice(0, 4)}`,
  membershipId: userId,
  canDesign: false,
  canPublish: false,
  canCreateInstances: true,
  isOverride: false,
  organizationUnitIds: [],
  positionIds: [],
  ...overrides,
});
const admin = person(randomUUID(), { canDesign: true, canPublish: true, isOverride: true });
const requester = person(REQUESTER);

const definitionInput = (code: string): CreateProcedureDefinitionRequest => ({
  code,
  name: `Quy trình ${code}`,
  kind: 'process',
  category: 'finance',
  steps: [
    { key: 'TAO', order: 1, name: 'Tạo đơn', assignments: [{ role: 'S', subjectType: 'user', subjectId: REQUESTER }] },
    { key: 'KT', order: 2, name: 'Kiểm tra', assignments: [{ role: 'A', subjectType: 'user', subjectId: CHECKER }] },
  ],
});

/** Một "tiến trình": pool riêng, kho riêng (cache riêng), application riêng; ghi lại mọi câu SQL đi qua pool. */
interface Replica {
  readonly pool: Pool;
  readonly store: PostgresProcedureStore;
  readonly application: ProcedureEngineApplication;
  readonly statements: string[];
}

integration('Cache state Quy trình (PostgreSQL)', () => {
  let adminPool: Pool;
  let databaseUrl: URL;
  const databases: string[] = [];
  const replicas: Replica[] = [];
  let definitionId: string;

  const createDatabase = async (options: { withVersion: boolean }): Promise<URL> => {
    const name = 'procedure_test_' + randomUUID().replace(/-/g, '');
    databases.push(name);
    await adminPool.query(`CREATE DATABASE "${name}"`);
    const url = new URL(databaseUrl.toString());
    url.pathname = '/' + name;
    const pool = createPostgresPool(url.toString());
    try {
      await pool.query(await readFile(resolve(MIGRATIONS, 'tenant/0001-integration.sql'), 'utf8'));
      for (const file of CORE_PREREQUISITES) await pool.query(await readFile(resolve(MIGRATIONS, file), 'utf8'));
      const directory = resolve(MIGRATIONS, 'tenant/procedure');
      for (const file of (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort()) {
        if (!options.withVersion && file >= VERSION_MIGRATION) continue;
        await pool.query(await readFile(resolve(directory, file), 'utf8'));
      }
    } finally {
      await pool.end();
    }
    return url;
  };

  const replica = (url: URL, options: PostgresProcedureStoreOptions = {}): Replica => {
    const pool = createPostgresPool(url.toString());
    const statements: string[] = [];
    const record = (target: { query: (...args: unknown[]) => unknown }) => {
      const query = target.query.bind(target);
      target.query = (...args: unknown[]) => {
        const first = args[0];
        statements.push(typeof first === 'string' ? first : String((first as { text?: string })?.text ?? ''));
        return query(...args);
      };
    };
    // `pool.query` cũng đi qua `client.query` của kết nối nó mượn: đếm ở kết nối là đủ, không đếm hai lần.
    pool.on('connect', (client) => record(client as unknown as { query: (...args: unknown[]) => unknown }));
    const store = new PostgresProcedureStore(
      { require: () => ({ tenantId: TENANT }) } as unknown as TenantDatabaseRegistry,
      { forTenant: async () => pool } as unknown as PostgresPoolRegistry,
      options,
    );
    const application = new ProcedureEngineApplication(store, { now: () => new Date() }, { next: () => randomUUID() });
    const created = { pool, store, application, statements };
    replicas.push(created);
    return created;
  };

  /** Đường đọc cũ (tắt cache) làm chuẩn so sánh. */
  const truth = (url: URL) => replica(url, { stateCache: { enabled: false } });
  const sorted = (state: ProcedureTenantState) => ({
    ...state,
    definitions: [...state.definitions].sort((a, b) => a.id.localeCompare(b.id)),
    instances: [...state.instances].sort((a, b) => a.id.localeCompare(b.id)),
  });
  const snapshotFetches = (statements: readonly string[]) =>
    statements.filter((sql) => /AS json\s+FROM procedure_schema\.(versions|instances)|SELECT snapshot, definition_id|SELECT v\.snapshot/.test(sql))
      .length;

  let url: URL;
  let a: Replica;
  let b: Replica;
  let reference: Replica;

  beforeAll(async () => {
    databaseUrl = new URL(process.env[ADMIN_URL_ENV] ?? '');
    if (!['localhost', '127.0.0.1'].includes(databaseUrl.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    adminPool = createPostgresPool(databaseUrl.toString());
    url = await createDatabase({ withVersion: true });
    a = replica(url);
    b = replica(url);
    reference = truth(url);
    const draft = await a.application.createDefinition(admin, definitionInput('CACHE-1'));
    definitionId = (await a.application.publishDefinition(admin, draft.id)).id;
    for (let index = 0; index < 5; index += 1) {
      await a.application.startInstance(requester, {
        workspaceLink: TEST_WORKSPACE_LINK,
        definitionId,
        title: `Hồ sơ ${index}`,
        idempotencyKey: randomUUID(),
      });
    }
  }, 120_000);

  afterAll(async () => {
    for (const item of replicas) await item.pool.end().catch(() => undefined);
    if (adminPool) {
      for (const name of databases) {
        if (/^procedure_test_[a-f0-9]{32}$/.test(name)) await adminPool.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      }
      await adminPool.end();
    }
  }, 60_000);

  it('đọc lặp lại chỉ hỏi dấu runtime_state (một câu), kết quả đúng như đường đọc cũ', async () => {
    const first = await b.store.read(TENANT);
    b.statements.length = 0;
    const second = await b.store.read(TENANT);
    expect(b.statements).toHaveLength(1);
    expect(b.statements[0]).toMatch(/SELECT version::text AS version, xmin::text AS xmin FROM procedure_schema\.runtime_state/);
    expect(second).toEqual(first);
    expect(sorted(second)).toEqual(sorted(await reference.store.read(TENANT)));
    expect(second.instances).toHaveLength(5);
  });

  it('bên gọi sửa state đọc được không làm bẩn bản trong bộ nhớ', async () => {
    const state = await b.store.read(TENANT);
    state.instances[0]!.title = 'Sửa trong bộ nhớ của bên gọi';
    state.instances.length = 0;
    state.definitions.length = 0;
    const again = await b.store.read(TENANT);
    expect(again.instances).toHaveLength(5);
    expect(again.instances.some((item) => item.title === 'Sửa trong bộ nhớ của bên gọi')).toBe(false);
  });

  it('tiến trình khác ghi: lần đọc kế tiếp thấy ngay, chỉ tải lại đúng hồ sơ đã đổi', async () => {
    await b.store.read(TENANT);
    const target = (await a.store.read(TENANT)).instances.find((item) => item.title === 'Hồ sơ 0');
    const acted = await a.application.applyAction(requester, target!.id, { action: 'complete', idempotencyKey: randomUUID() });
    b.statements.length = 0;
    const seen = (await b.store.read(TENANT)).instances.find((item) => item.id === target!.id);
    expect(seen?.activity).toHaveLength(acted.activity.length);
    expect(seen?.currentStepId).toBe(acted.currentStepId);
    // Dấu + REPEATABLE READ + liệt kê + idempotency + đúng một lần đọc snapshot hồ sơ (không đọc lại quy trình).
    expect(snapshotFetches(b.statements)).toBe(1);
    expect(b.statements.some((sql) => /SELECT snapshot, definition_id/.test(sql))).toBe(false);
    expect(sorted(await b.store.read(TENANT))).toEqual(sorted(await reference.store.read(TENANT)));
  });

  it('tiến trình vừa ghi giữ luôn bản sau khi ghi: lần đọc sau không tải lại gì', async () => {
    const target = (await a.store.read(TENANT)).instances.find((item) => item.title === 'Hồ sơ 1');
    await a.application.applyAction(requester, target!.id, { action: 'complete', idempotencyKey: randomUUID() });
    a.statements.length = 0;
    const state = await a.store.read(TENANT);
    expect(a.statements).toHaveLength(1);
    expect(sorted(state)).toEqual(sorted(await reference.store.read(TENANT)));
  });

  it('runtime_state chỉ còn idempotency (không chép lại quy trình và hồ sơ); đường đọc cũ vẫn đọc đúng', async () => {
    const row = (
      await a.pool.query<{ state: ProcedureTenantState; version: string }>(
        'SELECT state, version::text AS version FROM procedure_schema.runtime_state WHERE singleton = true',
      )
    ).rows[0];
    expect(row?.state.definitions).toEqual([]);
    expect(row?.state.instances).toEqual([]);
    expect(Object.keys(row?.state.idempotency ?? {}).length).toBeGreaterThanOrEqual(5);
    expect(Number(row?.version)).toBeGreaterThan(0);
    const viaOldPath = await reference.store.read(TENANT);
    expect(viaOldPath.instances).toHaveLength(5);
    expect(viaOldPath.idempotency).toEqual(row?.state.idempotency);
  });

  it('ghi ngoài kho bằng SQL (sửa tay, migration dữ liệu): trigger tăng version, mọi tiến trình thấy ngay', async () => {
    const before = await b.store.read(TENANT);
    const target = before.instances.find((item) => item.title === 'Hồ sơ 2');
    const version = async () =>
      Number((await a.pool.query<{ v: string }>('SELECT version::text AS v FROM procedure_schema.runtime_state')).rows[0]?.v);
    const start = await version();
    await a.pool.query(
      `UPDATE procedure_schema.instances SET snapshot = jsonb_set(snapshot, '{title}', '"Sửa tay bằng SQL"') WHERE id = $1`,
      [target!.id],
    );
    expect(await version()).toBe(start + 1);
    expect((await b.store.read(TENANT)).instances.find((item) => item.id === target!.id)?.title).toBe('Sửa tay bằng SQL');
    expect((await a.store.read(TENANT)).instances.find((item) => item.id === target!.id)?.title).toBe('Sửa tay bằng SQL');
    await a.pool.query(
      `UPDATE procedure_schema.versions SET snapshot = jsonb_set(snapshot, '{description}', '"Mô tả sửa tay"')
        WHERE id = (SELECT current_version_id FROM procedure_schema.definitions WHERE id = $1)`,
      [definitionId],
    );
    expect((await b.store.read(TENANT)).definitions.find((item) => item.id === definitionId)?.description).toBe('Mô tả sửa tay');
    // Câu ghi của chính kho không đi qua trigger: một transaction của kho chỉ tăng version đúng một lần, dù ghi lại
    // hồ sơ (DELETE + INSERT instances) bên trong.
    const beforeAction = await version();
    await a.store.transaction(TENANT, (state) => {
      const next = state.instances.find((item) => item.title === 'Hồ sơ 3');
      next!.title = 'Hồ sơ 3 (đổi tên)';
    });
    expect(await version()).toBe(beforeAction + 1);
    expect((await b.store.read(TENANT)).instances.some((item) => item.title === 'Hồ sơ 3 (đổi tên)')).toBe(true);
  });

  it('thao tác lỗi giữa chừng (rollback): không tiến trình nào thấy thay đổi dở dang', async () => {
    const before = await a.store.read(TENANT);
    await expect(
      a.store.transaction(TENANT, (state) => {
        state.instances[0]!.title = 'Không được lưu';
        throw new Error('lỗi giữa chừng');
      }),
    ).rejects.toThrow('lỗi giữa chừng');
    expect(await a.store.read(TENANT)).toEqual(before);
    expect((await b.store.read(TENANT)).instances.some((item) => item.title === 'Không được lưu')).toBe(false);
  });

  it('hai tiến trình cùng ghi song song: không mất lần ghi nào, hai bên đọc ra cùng một state', async () => {
    const titles = Array.from({ length: 8 }, (_, index) => `Song song ${index}`);
    await Promise.all(
      titles.map((title, index) =>
        (index % 2 === 0 ? a : b).application.startInstance(requester, {
          workspaceLink: TEST_WORKSPACE_LINK,
          definitionId,
          title,
          idempotencyKey: randomUUID(),
        }),
      ),
    );
    const [fromA, fromB, expected] = await Promise.all([a.store.read(TENANT), b.store.read(TENANT), reference.store.read(TENANT)]);
    for (const title of titles) expect(fromA.instances.some((item) => item.title === title)).toBe(true);
    expect(sorted(fromA)).toEqual(sorted(expected));
    expect(sorted(fromB)).toEqual(sorted(expected));
    // Thứ tự hồ sơ như câu đọc cũ: mới mở trước.
    const started = fromA.instances.map((item) => item.startedAt);
    expect([...started].sort().reverse()).toEqual(started);
  });

  it('ghi lách cả trigger (session_replication_role = replica): chỉ trễ tối đa bằng tuổi tối đa của bản chụp', async () => {
    let now = 0;
    const timed = replica(url, { stateCache: { maxAgeMs: 1_000, now: () => now } });
    const target = (await timed.store.read(TENANT)).instances.find((item) => item.title === 'Hồ sơ 4');
    const client = await a.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL session_replication_role = replica`);
      await client.query(
        `UPDATE procedure_schema.instances SET snapshot = jsonb_set(snapshot, '{title}', '"Lách trigger"') WHERE id = $1`,
        [target!.id],
      );
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    now = 500;
    expect((await timed.store.read(TENANT)).instances.find((item) => item.id === target!.id)?.title).toBe('Hồ sơ 4');
    now = 1_000;
    expect((await timed.store.read(TENANT)).instances.find((item) => item.id === target!.id)?.title).toBe('Lách trigger');
  });

  it('chưa chạy migration 0017: đọc / ghi như cũ; chạy migration xong thì tiến trình mới dùng cache', async () => {
    const oldUrl = await createDatabase({ withVersion: false });
    const old = replica(oldUrl);
    const draft = await old.application.createDefinition(admin, definitionInput('CACHE-OLD'));
    const published = await old.application.publishDefinition(admin, draft.id);
    const created = await old.application.startInstance(requester, {
      workspaceLink: TEST_WORKSPACE_LINK,
      definitionId: published.id,
      title: 'Trước migration',
      idempotencyKey: randomUUID(),
    });
    old.statements.length = 0;
    expect((await old.store.read(TENANT)).instances.map((item) => item.id)).toEqual([created.id]);
    expect(old.statements.some((sql) => /SELECT snapshot, definition_id/.test(sql))).toBe(true);

    await old.pool.query(await readFile(resolve(MIGRATIONS, 'tenant/procedure', VERSION_MIGRATION), 'utf8'));
    const upgraded = replica(oldUrl);
    await upgraded.store.read(TENANT);
    upgraded.statements.length = 0;
    const state = await upgraded.store.read(TENANT);
    expect(upgraded.statements).toHaveLength(1);
    expect(state.instances.map((item) => item.title)).toEqual(['Trước migration']);
    // Bản cũ (chưa biết cột version) vẫn ghi được; trigger giữ cho bản mới không dùng nhầm state cũ.
    await old.application.applyAction(requester, created.id, { action: 'complete', idempotencyKey: randomUUID() });
    expect((await upgraded.store.read(TENANT)).instances[0]?.currentStepId).not.toBe(created.currentStepId);
    // Chạy lại migration không lỗi.
    await old.pool.query(await readFile(resolve(MIGRATIONS, 'tenant/procedure', VERSION_MIGRATION), 'utf8'));
  }, 120_000);
});
