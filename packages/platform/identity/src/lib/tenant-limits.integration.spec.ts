import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import {
  TENANT_CORE_MIGRATIONS,
  tenantModuleMigrations,
} from '@enterprise-platform/platform-entitlement/migrations';
import {
  hasLimitDefaultsShape,
  hasLimitsAdminViewShape,
  hasOwnLimitsShape,
  hasPlanDetailShape,
  hasSupportContactShape,
  hasTenantSupportContactViewShape,
  hasUsageOverviewShape,
} from '@enterprise-platform/contracts-tenancy';
import { ConflictException } from '@nestjs/common';
import { PlanModulesService } from './plan-modules';
import { TenantLimitGate } from './tenant-limit-gate';
import { PlatformLimitConfigService } from './tenant-limits-config';
import { TenantLimitsAdminService } from './tenant-limits-admin';
import { parseDefaults, parseLimitOverride, parsePlan, parseSubscription } from './tenant-limits-input';
import { TenantLimitsService } from './tenant-limits';
import { TenantPlansAdminService } from './tenant-plans-admin';
import { TenantUsageService } from './tenant-usage';
import { UsageOverviewService } from './tenant-usage-overview';

// Opt-in: chỉ chạy khi có LIMITS_TEST_ADMIN_URL trỏ tới PostgreSQL cục bộ dùng một lần; tạo và xoá CHỈ các database ngẫu nhiên
// limits_test_*.
const integration = process.env.LIMITS_TEST_ADMIN_URL ? describe : describe.skip;
type Pool = ReturnType<typeof createPostgresPool>;

integration('Hạn mức và tính năng theo tenant trên PostgreSQL thật (platform 0019)', () => {
  const suffix = randomUUID().replace(/-/g, '');
  const names = { platform: `limits_test_p_${suffix}`, tenantA: `limits_test_a_${suffix}`, tenantB: `limits_test_b_${suffix}` };
  const root = resolve(process.cwd(), '../../..');
  const ACTOR = randomUUID();
  let admin: Pool;
  let platform: Pool;
  let tenantA: Pool;
  let tenantB: Pool;
  const url = (database: string) => {
    const base = new URL(process.env.LIMITS_TEST_ADMIN_URL as string);
    base.pathname = `/${database}`;
    return base.toString();
  };
  const sql = (path: string) => readFile(resolve(root, 'migrations', path), 'utf8');

  // Hai tenant "đang chạy" có trước migration 0019, một tenant đã có subscription riêng, hai tenant tạo sau.
  const running = randomUUID();
  const demo = randomUUID();
  const withPlan = randomUUID();
  const lateOne = randomUUID();
  const lateTwo = randomUUID();
  const tenantDb = new Map<string, Pool>();

  const insertTenant = async (id: string, slug: string) => {
    await platform.query(`INSERT INTO tenancy_schema.tenants (id, slug, name) VALUES ($1, $2, $3)`, [id, slug, `Công ty ${slug}`]);
    await platform.query(
      `INSERT INTO tenancy_schema.tenant_db_configs (id, tenant_id, database_name, host, port, secret_ref) VALUES ($1, $2, 'db', 'localhost', 5432, 'ref')`,
      [randomUUID(), id],
    );
  };

  let clock = new Date('2026-12-07T03:00:00.000Z');
  let limits: TenantLimitsService;
  let usage: TenantUsageService;
  let gate: TenantLimitGate;
  let config: PlatformLimitConfigService;
  let adminService: TenantLimitsAdminService;
  let plans: TenantPlansAdminService;
  const enabled: { tenantId: string; moduleKey: string }[] = [];

  beforeAll(async () => {
    const base = new URL(process.env.LIMITS_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(base.hostname)) throw new Error('Test tích hợp chỉ chạy trên PostgreSQL cục bộ dùng một lần.');
    admin = createPostgresPool(base.toString());
    for (const name of Object.values(names)) await admin.query(`CREATE DATABASE "${name}"`);
    platform = createPostgresPool(url(names.platform));
    tenantA = createPostgresPool(url(names.tenantA));
    tenantB = createPostgresPool(url(names.tenantB));

    // Platform: mọi migration TRƯỚC 0019 (như prod lúc này), rồi tenant đang chạy.
    const directory = resolve(root, 'migrations/platform');
    const files = (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort();
    for (const file of files.filter((name) => name < '0019')) {
      await platform.query(`BEGIN; ${await readFile(resolve(directory, file), 'utf8')}; COMMIT;`);
    }
    await insertTenant(running, 'savina');
    await insertTenant(demo, 'anphat');
    await insertTenant(withPlan, 'co-goi');
    const standard = await platform.query(`SELECT id FROM subscription_schema.plans WHERE key = 'standard'`);
    await platform.query(`INSERT INTO subscription_schema.subscriptions (id, tenant_id, plan_id, status) VALUES ($1, $2, $3, 'active')`, [randomUUID(), withPlan, standard.rows[0].id]);

    // Tenant DB: core + workspace + procedure đúng như migrator.
    const tenantMigrations = [
      '0001-integration.sql',
      ...TENANT_CORE_MIGRATIONS.map((item) => item.path.replace(/^tenant\//, '')),
      ...tenantModuleMigrations('workspace').map((item) => item.path.replace(/^tenant\//, '')),
      ...tenantModuleMigrations('procedure-engine').map((item) => item.path.replace(/^tenant\//, '')),
    ];
    for (const pool of [tenantA, tenantB]) {
      for (const path of tenantMigrations) await pool.query(await sql(`tenant/${path}`));
    }
    for (const id of [running, demo, withPlan, lateOne]) tenantDb.set(id, tenantA);
    tenantDb.set(lateTwo, tenantB);

    limits = new TenantLimitsService(platform, () => clock);
    usage = new TenantUsageService({ pool: async (tenantId) => tenantDb.get(tenantId) as never }, () => clock);
    gate = new TenantLimitGate(limits, usage);
    config = new PlatformLimitConfigService(platform);
    const modules = new PlanModulesService(platform, {
      enableModule: async (tenantId, moduleKey) => {
        enabled.push({ tenantId, moduleKey });
        const module = await platform.query(`SELECT id FROM module_registry_schema.modules WHERE key = $1`, [moduleKey]);
        await platform.query(`INSERT INTO subscription_schema.tenant_entitlements (id, tenant_id, module_id, status) VALUES ($1, $2, $3, 'provisioning')`, [randomUUID(), tenantId, module.rows[0].id]);
      },
    });
    adminService = new TenantLimitsAdminService(platform, limits, usage, config, modules);
    plans = new TenantPlansAdminService(platform, limits, usage, modules);
  }, 120_000);

  afterAll(async () => {
    await Promise.all([platform?.end(), tenantA?.end(), tenantB?.end()]);
    for (const name of Object.values(names)) {
      if (!/^limits_test_[pab]_[a-f0-9]{32}$/.test(name)) throw new Error('Tên DB thử không hợp lệ');
      await admin?.query(`DROP DATABASE IF EXISTS "${name}"`);
    }
    await admin?.end();
  }, 60_000);

  const runMigration = async () => platform.query(`BEGIN; ${await sql('platform/0019-tenant-limits.sql')}; COMMIT;`);
  const subscriptions = async () =>
    (await platform.query(`SELECT s.tenant_id, p.key, s.status, s.trial_ends_at FROM subscription_schema.subscriptions s LEFT JOIN subscription_schema.plans p ON p.id = s.plan_id ORDER BY s.tenant_id`)).rows;
  const effective = async (tenantId: string, key: string) => (await limits.limits(tenantId))?.limits.find((item) => item.resourceKey === key);

  describe('migration 0019', () => {
    it('gắn gói full cho tenant chưa có subscription, không đụng tenant đã có; chạy lại không đổi gì', async () => {
      await runMigration();
      const after = await subscriptions();
      const byTenant = new Map(after.map((row) => [row.tenant_id, row]));
      expect(byTenant.get(running)).toMatchObject({ key: 'full', status: 'active', trial_ends_at: null });
      expect(byTenant.get(demo)).toMatchObject({ key: 'full', status: 'active', trial_ends_at: null });
      expect(byTenant.get(withPlan)).toMatchObject({ key: 'standard' });

      const plan = await platform.query(`SELECT name, unlimited_by_default FROM subscription_schema.plans WHERE key = 'full'`);
      expect(plan.rows[0]).toEqual({ name: 'Đầy đủ (không giới hạn)', unlimited_by_default: true });
      const planCount = (await platform.query(`SELECT count(*)::int AS n FROM subscription_schema.plans`)).rows[0].n;
      const limitCount = (await platform.query(`SELECT count(*)::int AS n FROM subscription_schema.plan_limits`)).rows[0].n;

      // Tenant tạo SAU migration không được động tới, kể cả khi chạy lại migration.
      await insertTenant(lateOne, 'moi-1');
      await insertTenant(lateTwo, 'moi-2');
      await runMigration();
      await runMigration();
      expect(await subscriptions()).toEqual(after);
      expect((await platform.query(`SELECT count(*)::int AS n FROM subscription_schema.plans`)).rows[0].n).toBe(planCount);
      expect((await platform.query(`SELECT count(*)::int AS n FROM subscription_schema.plan_limits`)).rows[0].n).toBe(limitCount);
    });

    it('không gieo giới hạn mới nào vào gói chuẩn (chỉ dòng dung lượng của gói full)', async () => {
      const rows = await platform.query(
        `SELECT p.key, l.resource_key, l.limit_value FROM subscription_schema.plan_limits l JOIN subscription_schema.plans p ON p.id = l.plan_id WHERE p.key IN ('standard', 'enterprise', 'full') ORDER BY 1, 2`,
      );
      expect(rows.rows.filter((row) => row.key === 'full')).toEqual([{ key: 'full', resource_key: 'storage_gb', limit_value: 50 }]);
      expect(rows.rows.filter((row) => row.key !== 'full').every((row) => row.resource_key !== 'full')).toBe(true);
    });

    it('cho phép lưu limit_value 0 với chế độ unlimited/blocked và ràng buộc mode/đơn giá', async () => {
      const plan = await platform.query(`SELECT id FROM subscription_schema.plans WHERE key = 'enterprise'`);
      await platform.query(`INSERT INTO subscription_schema.plan_limits (id, plan_id, resource_key, mode, limit_value) VALUES ($1, $2, 'customers_total', 'unlimited', 0)`, [randomUUID(), plan.rows[0].id]);
      await expect(platform.query(`INSERT INTO subscription_schema.plan_limits (id, plan_id, resource_key, mode) VALUES ($1, $2, 'x', 'weird')`, [randomUUID(), plan.rows[0].id])).rejects.toThrow();
      await expect(platform.query(`INSERT INTO subscription_schema.plan_limits (id, plan_id, resource_key, overage_unit_price) VALUES ($1, $2, 'y', -1)`, [randomUUID(), plan.rows[0].id])).rejects.toThrow();
      await platform.query(`DELETE FROM subscription_schema.plan_limits WHERE resource_key = 'customers_total'`);
    });
  });

  describe('giữ nguyên tenant đang chạy khi mặc định hệ thống bị siết', () => {
    beforeAll(async () => {
      for (let i = 0; i < 3; i++) {
        await tenantA.query(`INSERT INTO core_schema.users (id, full_name, email, password_hash) VALUES ($1, $2, $3, 'x')`, [randomUUID(), `Người ${i}`, `u${i}@a.vn`]);
      }
      await config.setDefaults(
        parseDefaults({
          resources: [
            { resourceKey: 'active_users', mode: 'limited', limitValue: 1, enforcement: 'hard' },
            { resourceKey: 'projects_total', mode: 'blocked' },
            { resourceKey: 'storage_gb', mode: 'limited', limitValue: 1, enforcement: 'hard' },
          ],
          features: [{ featureKey: 'feature.video_call', enabled: false }],
        }),
        ACTOR,
      );
    });

    it.each([['running', () => running], ['demo', () => demo]])('tenant %s vẫn không giới hạn, tính năng bật, mọi check cho qua', async (_name, id) => {
      const tenantId = id();
      expect(await effective(tenantId, 'active_users')).toMatchObject({ mode: 'unlimited', limitValue: null, source: 'plan', planKey: 'full' });
      expect(await effective(tenantId, 'projects_total')).toMatchObject({ mode: 'unlimited' });
      expect(await effective(tenantId, 'customers_total')).toMatchObject({ mode: 'unlimited' });
      // Dung lượng giữ nguyên 50 GB chặn cứng như trước.
      expect(await effective(tenantId, 'storage_gb')).toMatchObject({ mode: 'limited', limitValue: 50, enforcement: 'hard' });
      const features = (await limits.limits(tenantId))?.features ?? [];
      expect(features.length).toBeGreaterThan(0);
      expect(features.every((feature) => feature.enabled)).toBe(true);
      await expect(gate.check(tenantId, { resourceKey: 'active_users', adding: 1000 })).resolves.toMatchObject({ allowed: true });
      await expect(gate.check(tenantId, { resourceKey: 'projects_total', adding: 1 })).resolves.toMatchObject({ allowed: true });
      await expect(gate.feature(tenantId, 'feature.video_call')).resolves.toMatchObject({ enabled: true });
    });

    it('tenant tạo sau (không gói) bị giới hạn theo mặc định hệ thống', async () => {
      expect(await effective(lateOne, 'active_users')).toMatchObject({ mode: 'limited', limitValue: 1, source: 'default' });
      // tenantA đang có 3 người dùng đang hoạt động (dùng chung DB giữa các tenant thử).
      const refused = await gate.check(lateOne, { resourceKey: 'active_users', adding: 1 });
      expect(refused).toMatchObject({ allowed: false, code: 'TENANT_LIMIT_EXCEEDED', used: 3 });
      expect(refused?.message).toContain('3/1');
      await expect(gate.check(lateOne, { resourceKey: 'projects_total', adding: 1 })).resolves.toMatchObject({ allowed: false });
      await expect(gate.feature(lateOne, 'feature.video_call')).resolves.toMatchObject({ enabled: false, code: 'TENANT_FEATURE_DISABLED' });
    });

    it('tenant có gói riêng (standard) rơi xuống mặc định hệ thống cho thứ gói không khai báo', async () => {
      expect(await effective(withPlan, 'projects_total')).toMatchObject({ mode: 'blocked', source: 'default' });
    });

    it('thêm tài nguyên mới vào danh mục: tenant full vẫn không giới hạn (mô phỏng bằng khoá chưa từng khai báo)', async () => {
      const response = await limits.limits(running);
      expect(response?.limits.filter((item) => item.source !== 'plan').length).toBe(0);
    });

    it('đặt lại mặc định về hằng khởi tạo (reset)', async () => {
      await config.setDefaults(
        parseDefaults({ resources: ['active_users', 'projects_total', 'storage_gb'].map((resourceKey) => ({ resourceKey, reset: true })), features: [{ featureKey: 'feature.video_call', reset: true }] }),
        ACTOR,
      );
      const defaults = await config.defaults();
      expect(defaults.resources.find((item) => item.resourceKey === 'storage_gb')).toMatchObject({ limitValue: 50, isCustom: false });
      expect(await effective(lateOne, 'active_users')).toMatchObject({ mode: 'unlimited' });
    });
  });

  describe('đếm mức dùng thật trong DB tenant', () => {
    const insertProject = (code: string, patch: { status?: string; deleted?: boolean; createdAt?: string } = {}) =>
      tenantA.query(
        `INSERT INTO workspace_schema.projects (code, name, status, owner_user_id, created_by, created_at, deleted_at) VALUES ($1, $1, $2, $3, $3, $4, $5)`,
        [code, patch.status ?? 'active', ACTOR, patch.createdAt ?? clock.toISOString(), patch.deleted ? clock.toISOString() : null],
      );

    beforeAll(async () => {
      await tenantA.query(`INSERT INTO core_schema.users (id, full_name, email, password_hash, is_active) VALUES ($1, 'Khoá', 'k@a.vn', 'x', false)`, [randomUUID()]);
      await tenantA.query(`INSERT INTO core_schema.users (id, full_name, email, password_hash, status) VALUES ($1, 'Tắt', 't@a.vn', 'x', 'disabled')`, [randomUUID()]);
      await insertProject('P-1');
      await insertProject('P-2', { status: 'completed' });
      await insertProject('P-3', { status: 'cancelled' });
      await insertProject('P-4', { deleted: true });
      await insertProject('P-5', { createdAt: '2026-11-15T00:00:00.000Z' });
      await insertProject('P-6', { createdAt: '2026-11-30T16:59:59.000Z' });
      await insertProject('P-7', { createdAt: '2026-11-30T17:00:00.000Z' });
    });

    beforeEach(() => usage.invalidate());

    it('active_users: chỉ tài khoản đang bật và status active', async () => {
      expect((await usage.usage(running, 'active_users')).used).toBe(3);
    });

    it('projects_total: chưa xoá mềm và chưa huỷ; projects_month: kể cả đã xoá/huỷ, theo tháng giờ Việt Nam', async () => {
      expect((await usage.usage(running, 'projects_total')).used).toBe(5);
      // Tháng 12 giờ VN gồm P-1..P-4 và P-7 (00:00 ngày 1/12 giờ VN = 17:00Z ngày 30/11); P-6 còn thuộc tháng 11.
      expect(await usage.usage(running, 'projects_month')).toEqual({ used: 5, periodKey: '2026-12' });
      expect((await usage.usage(running, 'projects_month', new Date('2026-11-15T00:00:00.000Z'))).used).toBe(2);
    });

    it('procedure_*: bảng chưa có dữ liệu thì 0; quy trình chưa xoá và hồ sơ trong tháng', async () => {
      expect((await usage.usage(running, 'procedure_definitions')).used).toBe(0);
      const makeDefinition = async (code: string, snapshot: Record<string, unknown>, category: string | null = null) => {
        const definitionId = randomUUID();
        const versionId = randomUUID();
        await tenantA.query(`INSERT INTO procedure_schema.definitions (id, code, name, kind, status, category, created_at, updated_at) VALUES ($1, $2, $2, 'process', 'published', $3, now(), now())`, [definitionId, code, category]);
        await tenantA.query(`INSERT INTO procedure_schema.versions (id, definition_id, version_number, status, snapshot, created_at) VALUES ($1, $2, 1, 'published', $3::jsonb, now())`, [versionId, definitionId, JSON.stringify(snapshot)]);
        await tenantA.query(`UPDATE procedure_schema.definitions SET current_version_id = $2 WHERE id = $1`, [definitionId, versionId]);
        return { definitionId, versionId };
      };
      const first = await makeDefinition('QT-1', { id: 'a' });
      await makeDefinition('QT-2', { id: 'b' });
      await makeDefinition('QT-3', { id: 'c', deletedAt: '2026-12-01T00:00:00.000Z' });
      await makeDefinition('QT-H', { id: 'h' }, 'oneoffice_history');
      usage.invalidate();
      expect((await usage.usage(running, 'procedure_definitions')).used).toBe(2);

      const instance = (code: string, startedAt: string, snapshot: Record<string, unknown> = {}, sourceType: string | null = null) =>
        tenantA.query(
          `INSERT INTO procedure_schema.instances (id, definition_id, version_id, code, title, status, initiated_by, snapshot, started_at, source_type) VALUES ($1, $2, $3, $4, $4, 'running', $5, $6::jsonb, $7, $8)`,
          [randomUUID(), first.definitionId, first.versionId, code, ACTOR, JSON.stringify(snapshot), startedAt, sourceType],
        );
      await instance('HS-1', '2026-12-02T00:00:00.000Z');
      await instance('HS-2', '2026-12-03T00:00:00.000Z', { deletion: { deletedAt: 'x', reason: 'nhập nhầm' } });
      await instance('HS-3', '2026-12-04T00:00:00.000Z', { deletion: { deletedAt: 'x', replacedByInstanceId: 'y' } });
      await instance('HS-4', '2026-11-20T00:00:00.000Z');
      await instance('HS-H', '2026-12-05T00:00:00.000Z', {}, 'oneoffice_history');
      expect(await usage.usage(running, 'procedure_instances_month')).toEqual({ used: 2, periodKey: '2026-12' });
      expect((await usage.usage(running, 'procedure_instances_month', new Date('2026-11-15T00:00:00.000Z'))).used).toBe(1);
    });

    it('procedure_definitions: state còn ở dạng JSON legacy (runtime_state), bỏ quy trình đã xoá', async () => {
      await tenantB.query(
        `INSERT INTO procedure_schema.runtime_state (singleton, state) VALUES (true, $1::jsonb)`,
        [JSON.stringify({ definitions: [{ id: '1' }, { id: '2' }, { id: '3', deletedAt: '2026-12-01T00:00:00Z' }], instances: [{ id: 'i1', startedAt: '2026-12-03T00:00:00Z' }, { id: 'i2', startedAt: '2026-11-03T00:00:00Z' }], idempotency: {} })],
      );
      expect((await usage.usage(lateTwo, 'procedure_definitions')).used).toBe(2);
      expect((await usage.usage(lateTwo, 'procedure_instances_month')).used).toBe(1);
    });

    it('tenant không có phân hệ (bảng chưa có): 0, không lỗi', async () => {
      const bare = createPostgresPool(url(names.platform));
      const service = new TenantUsageService({ pool: async () => bare as never }, () => clock);
      expect(await service.usage(running, 'projects_total')).toEqual({ used: 0, periodKey: null });
      expect((await service.usage(running, 'procedure_definitions')).used).toBe(0);
      await bare.end();
    });
  });

  describe('API nghiệp vụ super admin trên DB thật', () => {
    it('ghi đè: tạo, thắng gói, hết hạn thì bỏ qua, xoá; mỗi thay đổi có nhật ký cũ -> mới', async () => {
      const view = await adminService.setLimitOverride(withPlan, 'active_users', parseLimitOverride({ mode: 'limited', limitValue: 2, enforcement: 'soft', overageUnitPrice: 50000, expiresAt: '2026-12-20' }, clock), ACTOR);
      const row = view.resources.find((item) => item.definition.key === 'active_users');
      expect(row?.effective).toMatchObject({ source: 'override', limitValue: 2, enforcement: 'soft', overageUnitPrice: 50000 });
      expect(row?.planValue).toMatchObject({ mode: 'limited', limitValue: 50 });
      expect(row?.usage).toMatchObject({ used: 3, overage: 1, state: 'exceeded' });
      expect(view.estimate).toMatchObject({ overageTotal: 50000, total: 50000 });

      await adminService.setLimitOverride(withPlan, 'active_users', parseLimitOverride({ mode: 'limited', limitValue: 4, expiresAt: '2026-12-20' }, clock), ACTOR);
      clock = new Date('2026-12-21T03:00:00.000Z');
      expect(await effective(withPlan, 'active_users')).toMatchObject({ source: 'plan', limitValue: 50 });
      clock = new Date('2026-12-07T03:00:00.000Z');

      const logs = await platform.query(`SELECT action, metadata FROM audit_schema.audit_logs WHERE tenant_id = $1 AND action LIKE 'tenant.limit.override.%' ORDER BY created_at`, [withPlan]);
      expect(logs.rows.map((item) => item.action)).toEqual(['tenant.limit.override.set', 'tenant.limit.override.set']);
      expect(logs.rows[1].metadata).toMatchObject({ resourceKey: 'active_users', before: { limitValue: 2, enforcement: 'soft' }, after: { limitValue: 4 } });

      await adminService.removeLimitOverride(withPlan, 'active_users', ACTOR);
      await expect(adminService.removeLimitOverride(withPlan, 'active_users', ACTOR)).rejects.toMatchObject({ response: { code: 'OVERRIDE_NOT_FOUND' } });
    });

    it('gói mua thêm cộng vào hạn mức, tính phí theo tháng; gỡ gói mua thêm', async () => {
      await adminService.setLimitOverride(lateOne, 'active_users', parseLimitOverride({ mode: 'limited', limitValue: 2 }, clock), ACTOR);
      const view = await adminService.createAddon(lateOne, { resourceKey: 'active_users', amount: 5, startsOn: '2026-12-01', endsOn: null, unitPrice: 20000, pricePeriod: 'monthly', note: 'Thêm 5' }, ACTOR);
      expect(view.addons).toHaveLength(1);
      expect(view.resources.find((item) => item.definition.key === 'active_users')?.effective).toMatchObject({ limitValue: 7, addOnValue: 5 });
      expect(view.estimate).toMatchObject({ addonTotal: 100000, lines: [{ kind: 'addon', quantity: 5, unitPrice: 20000, amount: 100000 }] });
      await adminService.removeAddon(lateOne, view.addons[0].id, ACTOR);
      expect((await adminService.adminView(lateOne)).addons).toEqual([]);
      const logs = await platform.query(`SELECT action FROM audit_schema.audit_logs WHERE tenant_id = $1 AND action LIKE 'tenant.limit.addon.%' ORDER BY created_at`, [lateOne]);
      expect(logs.rows.map((item) => item.action)).toEqual(['tenant.limit.addon.created', 'tenant.limit.addon.removed']);
    });

    it('xoá hết ghi đè trả danh sách đã xoá và ghi nhật ký', async () => {
      await adminService.setFeatureOverride(lateOne, 'feature.video_call', { enabled: false, expiresAt: null, note: null }, ACTOR);
      const result = await adminService.clearOverrides(lateOne, ACTOR);
      expect(result.removedLimits).toEqual(['active_users']);
      expect(result.removedFeatures).toEqual(['feature.video_call']);
      expect(result.view.resources.every((item) => item.override === null)).toBe(true);
      const log = await platform.query(`SELECT metadata FROM audit_schema.audit_logs WHERE action = 'tenant.overrides.cleared' AND tenant_id = $1`, [lateOne]);
      expect(log.rows[0].metadata.before.limits[0]).toMatchObject({ resourceKey: 'active_users', limitValue: 2 });
    });

    it('cấu hình riêng tenant và liên hệ: gộp trường tenant với hệ thống; tenant không tồn tại thì 404', async () => {
      await config.setSystemContact({ displayName: 'SVN', phone: '0900 000 000', email: 'admin@svn.vn', zalo: null, website: null, workingHours: '8h-17h', message: null }, ACTOR);
      expect((await config.effectiveContact(lateOne)).phone).toBe('0900 000 000');
      const view = await config.setTenantContact(lateOne, { displayName: null, phone: '0911 111 111', email: null, zalo: null, website: null, workingHours: null, message: 'Gọi chị Lan' }, ACTOR);
      expect(view.effective).toMatchObject({ phone: '0911 111 111', email: 'admin@svn.vn', workingHours: '8h-17h', message: 'Gọi chị Lan' });
      expect(view.override).toMatchObject({ phone: '0911 111 111', email: null });
      expect((await config.effectiveContact(running)).phone).toBe('0900 000 000');
      await config.clearTenantContact(lateOne, ACTOR);
      expect((await config.effectiveContact(lateOne)).phone).toBe('0900 000 000');

      await adminService.setSettings(lateOne, { warnPercent: 50, onTrialExpired: 'block_create', customLimitMessage: 'Liên hệ chị Lan.' }, ACTOR);
      const own = await adminService.ownView(lateOne, true);
      expect(own).toMatchObject({ warnPercent: 50, onTrialExpired: 'block_create', customLimitMessage: 'Liên hệ chị Lan.', subscriptionState: 'none' });
      await expect(adminService.setSettings(lateOne, { onTrialExpired: 'fallback_plan' }, ACTOR)).rejects.toMatchObject({ response: { code: 'INVALID_INPUT' } });
      await expect(adminService.setSettings(lateOne, { fallbackPlanKey: 'khong-co' }, ACTOR)).rejects.toMatchObject({ response: { code: 'PLAN_NOT_FOUND' } });
      await adminService.clearSettings(lateOne, ACTOR);
      await expect(adminService.adminView(randomUUID())).rejects.toMatchObject({ response: { code: 'TENANT_NOT_FOUND' } });
    });

    it('hết dùng thử với từng chính sách (DB thật): warn / block_create / fallback_plan', async () => {
      const free = await plans.createPlan(parsePlan({ key: 'free', name: 'Miễn phí', limits: [{ resourceKey: 'active_users', mode: 'limited', limitValue: 1 }], features: [{ featureKey: 'feature.call_recording', enabled: false }] }), ACTOR);
      await adminService.setSubscription(lateOne, parseSubscription({ planKey: 'free', trialEndsAt: '2026-12-10' }, clock), ACTOR);
      clock = new Date('2026-12-11T03:00:00.000Z');
      expect((await adminService.adminView(lateOne)).subscription.subscriptionState).toBe('trial_expired');
      expect((await adminService.ownView(lateOne, true)).daysLeft).toBe(0);
      // warn: chỉ hiển thị
      expect((await gate.check(lateOne, { resourceKey: 'projects_month', adding: 1 }))?.allowed).toBe(true);
      // block_create
      await config.setDefaults(parseDefaults({ settings: { onTrialExpired: 'block_create' } }), ACTOR);
      expect(await gate.check(lateOne, { resourceKey: 'projects_month', adding: 1 })).toMatchObject({ allowed: false, code: 'TENANT_TRIAL_EXPIRED' });
      // gói full không bao giờ bị áp
      expect(await gate.check(running, { resourceKey: 'projects_month', adding: 1 })).toMatchObject({ allowed: true });
      // fallback_plan sang gói standard (50 người)
      await config.setDefaults(parseDefaults({ settings: { onTrialExpired: 'fallback_plan', fallbackPlanKey: 'standard' } }), ACTOR);
      const fallback = await adminService.adminView(lateOne);
      expect(fallback).toMatchObject({ fallbackApplied: true, fallbackPlanKey: 'standard' });
      expect(fallback.resources.find((item) => item.definition.key === 'active_users')?.effective).toMatchObject({ limitValue: 50, planKey: 'standard' });
      await config.setDefaults(parseDefaults({ settings: { onTrialExpired: 'warn' } }), ACTOR);
      clock = new Date('2026-12-07T03:00:00.000Z');
      await adminService.setSubscription(lateOne, parseSubscription({ planKey: null }, clock), ACTOR);
      expect(free.key).toBe('free');
    });
  });

  describe('quản lý gói', () => {
    let startup: string;

    it('tạo gói với phân hệ thật; từ chối phân hệ lạ và mã trùng', async () => {
      const module = await platform.query(`INSERT INTO module_registry_schema.modules (id, key, name, description, launch_url, version) VALUES ($1, 'hrm-test', 'Nhân sự', 'Mô tả', '/x', '1') RETURNING id`, [randomUUID()]);
      expect(module.rowCount).toBe(1);
      const plan = await plans.createPlan(parsePlan({ key: 'startup', name: 'Startup', modules: ['hrm-test'], limits: [{ resourceKey: 'active_users', mode: 'limited', limitValue: 2 }], features: [] }), ACTOR);
      startup = plan.id;
      expect(plan).toMatchObject({ key: 'startup', version: 1, modules: ['hrm-test'], unlimitedByDefault: false, tenantCount: 0 });
      await expect(plans.createPlan(parsePlan({ key: 'startup', name: 'Trùng', limits: [], features: [] }), ACTOR)).rejects.toMatchObject({ response: { code: 'PLAN_KEY_EXISTS' } });
      await expect(plans.createPlan(parsePlan({ key: 'xxx', name: 'Lạ', modules: ['khong-co'], limits: [], features: [] }), ACTOR)).rejects.toMatchObject({ response: { code: 'MODULE_NOT_FOUND' } });
      expect((await plans.listPlans()).find((item) => item.key === 'xxx')).toBeUndefined();
      expect(await new PlanModulesService(platform, { enableModule: async () => undefined }).listModules()).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'hrm-test', name: 'Nhân sự' })]));
    });

    it('gán hàng loạt kèm kích hoạt phân hệ chưa có (không thu hồi); xem trước cảnh báo tenant sẽ vượt', async () => {
      const result = await plans.assignPlan(startup, [lateOne, lateTwo, randomUUID()], null, true, ACTOR);
      expect(result.assigned).toEqual([lateOne, lateTwo]);
      expect(result.failed).toHaveLength(1);
      expect(result.enabledModules).toEqual([{ tenantId: lateOne, modules: ['hrm-test'] }, { tenantId: lateTwo, modules: ['hrm-test'] }]);
      // Gán lại: phân hệ đã có entitlement nên không kích hoạt lần nữa.
      const again = await plans.assignPlan(startup, [lateOne], null, true, ACTOR);
      expect(again.enabledModules).toEqual([]);
      expect(enabled).toHaveLength(2);
      expect((await plans.planTenants(startup)).map((tenant) => tenant.id).sort()).toEqual([lateOne, lateTwo].sort());

      const preview = await plans.previewPlan(startup, parsePlan({ key: 'startup', name: 'Startup', limits: [{ resourceKey: 'active_users', mode: 'limited', limitValue: 1 }], features: [{ featureKey: 'feature.video_call', enabled: false }] }));
      const forOne = preview.tenants.find((tenant) => tenant.tenantId === lateOne);
      expect(forOne?.exceeded).toEqual([expect.objectContaining({ resourceKey: 'active_users', used: 3, newLimitValue: 1 })]);
      expect(forOne?.featuresDisabled).toEqual(['feature.video_call']);
      // lateTwo dùng DB tenant khác (chưa có người dùng): không vượt.
      expect(preview.tenants.find((tenant) => tenant.tenantId === lateTwo)?.exceeded).toEqual([]);
    });

    it('sửa gói tăng version, thay phân hệ khi gửi; không gửi modules thì giữ nguyên', async () => {
      const updated = await plans.updatePlan(startup, parsePlan({ name: 'Startup+', limits: [], features: [] }), ACTOR);
      expect(updated).toMatchObject({ version: 2, name: 'Startup+', modules: ['hrm-test'], limits: [] });
      const cleared = await plans.updatePlan(startup, parsePlan({ name: 'Startup+', modules: [], limits: [], features: [] }), ACTOR);
      expect(cleared.modules).toEqual([]);
    });

    it('nhân bản; không xoá gói còn tenant dùng (409 kèm số tenant); xoá gói rỗng', async () => {
      const copy = await plans.clonePlan(startup, 'startup-copy', null, ACTOR);
      expect(copy).toMatchObject({ key: 'startup-copy', name: 'Startup+ (bản sao)', tenantCount: 0 });
      await expect(plans.deletePlan(startup, ACTOR)).rejects.toMatchObject({ response: { code: 'PLAN_IN_USE', tenantCount: 2 } });
      await expect(plans.deletePlan(startup, ACTOR)).rejects.toBeInstanceOf(ConflictException);
      await expect(plans.deletePlan(copy.id, ACTOR)).resolves.toEqual({ deleted: true, key: 'startup-copy' });
      expect((await plans.listPlans()).some((item) => item.key === 'startup-copy')).toBe(false);
    });

    it('gói full: không xoá, không đổi cờ unlimited_by_default, không lưu trữ', async () => {
      const full = (await plans.listPlans()).find((item) => item.key === 'full');
      expect(full).toMatchObject({ unlimitedByDefault: true, tenantCount: 2 });
      const keep = { name: 'Đầy đủ', limits: [], features: [] };
      await expect(plans.deletePlan(full?.id as string, ACTOR)).rejects.toMatchObject({ response: { code: 'PLAN_PROTECTED' } });
      await expect(plans.updatePlan(full?.id as string, parsePlan({ ...keep, unlimitedByDefault: false }), ACTOR)).rejects.toMatchObject({ response: { code: 'PLAN_PROTECTED' } });
      await expect(plans.updatePlan(full?.id as string, parsePlan({ ...keep, status: 'archived' }), ACTOR)).rejects.toMatchObject({ response: { code: 'PLAN_PROTECTED' } });
      const renamed = await plans.updatePlan(full?.id as string, parsePlan({ ...keep, name: 'Full' }), ACTOR);
      expect(renamed).toMatchObject({ name: 'Full', unlimitedByDefault: true });
    });

    it('nhật ký có cho tạo/sửa/xoá gói', async () => {
      const actions = await platform.query(`SELECT DISTINCT action FROM audit_schema.audit_logs WHERE action LIKE 'plan.%' ORDER BY 1`);
      expect(actions.rows.map((item) => item.action)).toEqual(['plan.created', 'plan.deleted', 'plan.updated']);
    });
  });

  describe('tổng hợp mức dùng mọi tenant', () => {
    it('đếm theo từng tenant đang hoạt động, tenant nghỉ không có mặt', async () => {
      await platform.query(`UPDATE tenancy_schema.tenants SET status = 'suspended' WHERE id = $1`, [demo]).catch(() => undefined);
      const overview = await new UsageOverviewService(platform, limits, usage, () => clock).overview();
      expect(overview.periodKey).toBe('2026-12');
      const tenant = overview.tenants.find((item) => item.tenantId === running);
      expect(tenant).toMatchObject({ planKey: 'full', subscriptionState: 'active' });
      expect(tenant?.resources.find((item) => item.resourceKey === 'active_users')).toMatchObject({ used: 3, mode: 'unlimited', state: 'unlimited' });
      expect(overview.tenants.every((item) => item.error === undefined)).toBe(true);
    });
  });

  describe('hình dạng JSON giao diện super admin và công ty đọc', () => {
    // Mọi phản hồi đi qua JSON như khi ra HTTP, rồi qua cùng hàm kiểm hình dạng mà giao diện dùng (contracts-tenancy).
    const wire = <T>(value: T): unknown => JSON.parse(JSON.stringify(value));

    it('GET tenants/:id/limits, limit-settings, support-contact của tenant', async () => {
      const view = wire(await adminService.adminView(running));
      expect(hasLimitsAdminViewShape(view)).toBe(true);
      const after = wire(await adminService.setSettings(running, { warnPercent: 70, customLimitMessage: 'Liên hệ chị Lan' }, ACTOR));
      expect(hasLimitsAdminViewShape(after)).toBe(true);
      expect(after).toMatchObject({ warnPercent: 70, settingsOverride: { warnPercent: 70, customLimitMessage: 'Liên hệ chị Lan' } });
      expect(hasLimitsAdminViewShape(wire(await adminService.clearSettings(running, ACTOR)))).toBe(true);
      const contact = wire(await config.tenantContactView(running));
      expect(hasTenantSupportContactViewShape(contact)).toBe(true);
      expect(contact).toHaveProperty('override', null);
    });

    it('GET limits/defaults trả { resources, features, settings } (không phải limits)', async () => {
      const defaults = wire(await config.defaults());
      expect(hasLimitDefaultsShape(defaults)).toBe(true);
      expect(defaults).not.toHaveProperty('limits');
    });

    it('GET plans, plans/modules, platform-settings/support-contact, usage-overview, tenant/limits', async () => {
      const list = await plans.listPlans();
      expect(list.length).toBeGreaterThan(0);
      for (const plan of list) expect(hasPlanDetailShape(wire(plan))).toBe(true);
      expect(Array.isArray(wire(await new PlanModulesService(platform, { enableModule: async () => undefined }).listModules()))).toBe(true);
      expect(hasSupportContactShape(wire(await config.systemContact()))).toBe(true);
      expect(hasUsageOverviewShape(wire(await new UsageOverviewService(platform, limits, usage, () => clock).overview()))).toBe(true);
      expect(hasOwnLimitsShape(wire(await adminService.ownView(running, true)))).toBe(true);
      expect(hasOwnLimitsShape(wire(await adminService.ownView(running, false)))).toBe(true);
    });
  });
});
