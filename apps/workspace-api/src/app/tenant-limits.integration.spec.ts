import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import {
  HttpTenantLimitsGate,
  PostgresWorkspaceStore,
  ProjectService,
  type WorkspaceActor,
} from '@enterprise-platform/module-workspace';
import { TenantLimitGate, TenantLimitsService, TenantUsageService } from '@enterprise-platform/platform-identity';

// Platform dùng mã hoá/JWT (jose, ESM) mà test này không cần.
jest.mock('jose', () => ({}));

// Opt-in: chỉ chạy khi có LIMITS_TEST_ADMIN_URL trỏ tới PostgreSQL cục bộ dùng một lần; tạo và xoá CHỈ các database ngẫu nhiên
// limits_wsi_*.
const integration = process.env.LIMITS_TEST_ADMIN_URL ? describe : describe.skip;
type Pool = ReturnType<typeof createPostgresPool>;

/**
 * Migration của tenant theo thứ tự đăng ký (core, integration, workspace), đọc từ `tenant-migrations.ts` như test tích hợp của
 * module Workspace: app Workspace không được phụ thuộc package entitlement (ranh giới scope).
 */
async function registeredMigrations(): Promise<string[]> {
  const source = await readFile(resolve(process.cwd(), '../../packages/platform/entitlement/src/lib/tenant-migrations.ts'), 'utf8');
  const pathsBetween = (from: string, to: string) => {
    const start = source.indexOf(from);
    const end = source.indexOf(to, start + 1);
    return [...source.slice(start, end === -1 ? undefined : end).matchAll(/path:\s*'([^']+)'/g)].map((match) => match[1]);
  };
  return [
    ...pathsBetween('export const TENANT_CORE_MIGRATIONS', 'export const TENANT_MODULE_MIGRATIONS'),
    'tenant/0001-integration.sql',
    ...pathsBetween('  workspace: [', '  shared: ['),
  ];
}

/**
 * Luồng thật từ đầu đến cuối: ProjectService (Workspace) -> HttpTenantLimitsGate -> "endpoint check" của Platform
 * (TenantLimitGate thật + đếm mức dùng thật trong DB tenant) -> PostgreSQL. Chỉ lớp HTTP được thay bằng hàm gọi trực tiếp.
 */
integration('Chặn dự án theo hạn mức gói: luồng thật trên PostgreSQL', () => {
  const suffix = randomUUID().replace(/-/g, '');
  const names = { platform: `limits_wsi_p_${suffix}`, tenant: `limits_wsi_t_${suffix}` };
  const root = resolve(process.cwd(), '../..');
  const ACTOR_ID = randomUUID();
  let admin: Pool;
  let platform: Pool;
  let tenant: Pool;
  let usage: TenantUsageService;
  let projects: ProjectService;

  // Tenant đang chạy (gói full, như prod), tenant chưa có subscription, tenant bị đặt hạn mức.
  const onFull = randomUUID();
  const noPlan = randomUUID();
  const limited = randomUUID();
  const actor = (tenantId: string): WorkspaceActor => ({
    tenantId,
    userId: ACTOR_ID,
    displayName: 'Quản trị',
    isTenantAdmin: true,
    canManage: true,
    canWriteTasks: true,
    canWriteDocuments: true,
    canDeleteDocuments: true,
  });
  const url = (database: string) => {
    const base = new URL(process.env.LIMITS_TEST_ADMIN_URL as string);
    base.pathname = `/${database}`;
    return base.toString();
  };
  const sql = (path: string) => readFile(resolve(root, 'migrations', path), 'utf8');
  const insertTenant = async (id: string, slug: string) => {
    await platform.query(`INSERT INTO tenancy_schema.tenants (id, slug, name) VALUES ($1, $2, $3)`, [id, slug, `Công ty ${slug}`]);
    await platform.query(
      `INSERT INTO tenancy_schema.tenant_db_configs (id, tenant_id, database_name, host, port, secret_ref) VALUES ($1, $2, 'db', 'localhost', 5432, 'ref')`,
      [randomUUID(), id],
    );
  };
  const projectCount = async () => Number((await tenant.query(`SELECT count(*)::int AS n FROM workspace_schema.projects`)).rows[0].n);
  const create = (tenantId: string, code: string) => projects.create(actor(tenantId), { code, name: `Dự án ${code}` } as never);

  beforeAll(async () => {
    const base = new URL(process.env.LIMITS_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(base.hostname)) throw new Error('Test tích hợp chỉ chạy trên PostgreSQL cục bộ dùng một lần.');
    admin = createPostgresPool(base.toString());
    for (const name of Object.values(names)) await admin.query(`CREATE DATABASE "${name}"`);
    platform = createPostgresPool(url(names.platform));
    tenant = createPostgresPool(url(names.tenant));

    const directory = resolve(root, 'migrations/platform');
    for (const file of (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort()) {
      await platform.query(`BEGIN; ${await readFile(resolve(directory, file), 'utf8')}; COMMIT;`);
    }
    const migrations = await registeredMigrations();
    for (const path of migrations) await tenant.query(await sql(path));

    await insertTenant(onFull, 'dang-chay');
    await insertTenant(noPlan, 'chua-goi');
    await insertTenant(limited, 'bi-gioi-han');
    const full = await platform.query(`SELECT id FROM subscription_schema.plans WHERE key = 'full'`);
    // Tenant tạo sau migration 0019 nên chưa có subscription; gắn gói full cho tenant "đang chạy" như migration đã làm ở prod.
    await platform.query(`INSERT INTO subscription_schema.subscriptions (id, tenant_id, plan_id, status) VALUES ($1, $2, $3, 'active')`, [randomUUID(), onFull, full.rows[0].id]);

    // Cả ba tenant dùng chung một DB tenant (mức dùng đếm theo DB), nên mỗi test dùng tenant riêng và dọn dự án sau đó.
    usage = new TenantUsageService({ pool: async () => tenant as never });
    const limits = new TenantLimitsService(platform);
    const gate = new TenantLimitGate(limits, usage);
    const fetcher = (async (input: string, init: RequestInit) => {
      const match = /tenant-limits\/([^/]+)\/check$/.exec(input);
      if (!match) return new Response('{}', { status: 404 });
      const result = await gate.check(decodeURIComponent(match[1]), JSON.parse(String(init.body)));
      return new Response(JSON.stringify(result), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    const store = new PostgresWorkspaceStore({ require: () => ({}) } as never, { forTenant: async () => tenant } as never);
    projects = new ProjectService(store, undefined, undefined, undefined, undefined, new HttpTenantLimitsGate(fetcher));
  }, 180_000);

  afterAll(async () => {
    await Promise.all([platform?.end(), tenant?.end()]);
    for (const name of Object.values(names)) {
      if (!/^limits_wsi_[pt]_[a-f0-9]{32}$/.test(name)) throw new Error('Tên DB thử không hợp lệ');
      await admin?.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    }
    await admin?.end();
  }, 60_000);

  beforeEach(async () => {
    await tenant.query(`DELETE FROM workspace_schema.projects`);
    usage.invalidate();
  });

  it('tenant đang chạy ở gói full và tenant chưa có gói: tạo bao nhiêu dự án cũng được (hành vi cũ giữ nguyên)', async () => {
    for (const tenantId of [onFull, noPlan]) {
      await tenant.query(`DELETE FROM workspace_schema.projects`);
      usage.invalidate();
      for (const code of ['A1', 'A2', 'A3']) await create(tenantId, `${tenantId.slice(0, 4)}-${code}`);
      expect(await projectCount()).toBe(3);
    }
  });

  it('hạn mức projects_total = 1: dự án đầu tạo được, dự án thứ hai bị 402 và KHÔNG ghi dòng nào', async () => {
    await platform.query(
      `INSERT INTO subscription_schema.tenant_limit_overrides (tenant_id, resource_key, mode, limit_value, enforcement) VALUES ($1, 'projects_total', 'limited', 1, 'hard')`,
      [limited],
    );
    await create(limited, 'L-1');
    expect(await projectCount()).toBe(1);
    usage.invalidate();
    await expect(create(limited, 'L-2')).rejects.toMatchObject({
      status: 402,
      response: { code: 'TENANT_LIMIT_EXCEEDED', resourceKey: 'projects_total', limitValue: 1, used: 1 },
    });
    expect(await projectCount()).toBe(1);
  });

  it('đổi hạn mức sang không giới hạn thì tạo tiếp được; đưa về bị chặn (0) thì chặn ngay dự án đầu', async () => {
    await platform.query(`UPDATE subscription_schema.tenant_limit_overrides SET mode = 'unlimited', limit_value = 0 WHERE tenant_id = $1 AND resource_key = 'projects_total'`, [limited]);
    await create(limited, 'L-3');
    await create(limited, 'L-4');
    expect(await projectCount()).toBe(2);

    await platform.query(`UPDATE subscription_schema.tenant_limit_overrides SET mode = 'blocked' WHERE tenant_id = $1 AND resource_key = 'projects_total'`, [limited]);
    usage.invalidate();
    await expect(create(limited, 'L-5')).rejects.toMatchObject({ status: 402, response: { code: 'TENANT_LIMIT_EXCEEDED' } });
    expect(await projectCount()).toBe(2);
  });

  it('projects_month = 1 tính cả dự án đã xoá mềm trong tháng, nên không lách được bằng cách tạo rồi xoá', async () => {
    await platform.query(`DELETE FROM subscription_schema.tenant_limit_overrides WHERE tenant_id = $1`, [limited]);
    await platform.query(
      `INSERT INTO subscription_schema.tenant_limit_overrides (tenant_id, resource_key, mode, limit_value, enforcement) VALUES ($1, 'projects_month', 'limited', 1, 'hard')`,
      [limited],
    );
    const first = await create(limited, 'M-1');
    await tenant.query(`UPDATE workspace_schema.projects SET deleted_at = now() WHERE id = $1`, [first.id]);
    usage.invalidate();
    await expect(create(limited, 'M-2')).rejects.toMatchObject({ status: 402, response: { resourceKey: 'projects_month' } });
  });

  it('hết dùng thử + block_create: giữ nguyên mã TENANT_TRIAL_EXPIRED tới tận lỗi 402 của Workspace', async () => {
    await platform.query(`DELETE FROM subscription_schema.tenant_limit_overrides WHERE tenant_id = $1`, [limited]);
    const trial = await platform.query(`SELECT id FROM subscription_schema.plans WHERE key <> 'full' ORDER BY key LIMIT 1`);
    await platform.query(
      `INSERT INTO subscription_schema.subscriptions (id, tenant_id, plan_id, status, trial_ends_at) VALUES ($1, $2, $3, 'active', now() - interval '3 days')`,
      [randomUUID(), limited, trial.rows[0].id],
    );
    await platform.query(`INSERT INTO subscription_schema.tenant_limit_settings (tenant_id, on_trial_expired) VALUES ($1, 'block_create') ON CONFLICT (tenant_id) DO UPDATE SET on_trial_expired = 'block_create'`, [limited]);
    await expect(create(limited, 'T-1')).rejects.toMatchObject({ status: 402, response: { code: 'TENANT_TRIAL_EXPIRED' } });
    expect(await projectCount()).toBe(0);
  });
});
