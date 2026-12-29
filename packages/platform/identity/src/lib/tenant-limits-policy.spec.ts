import { limitState } from '@enterprise-platform/contracts-tenancy';
import { TenantLimitGate } from './tenant-limit-gate';
import {
  resolveEffectiveFeatures,
  resolveEffectiveLimits,
  resolveTenantPolicy,
  TenantLimitsService,
  type SettingsRow,
} from './tenant-limits';
import type { TenantUsageService } from './tenant-usage';

const TENANT = '0f1e2d3c-4b5a-4987-8654-3210fedcba98';
const NOW = new Date('2026-12-07T03:00:00.000Z');
const EXPIRED = '2026-12-01T00:00:00.000Z';
const settings = (patch: Partial<SettingsRow>): SettingsRow => ({ warn_percent: null, on_trial_expired: null, fallback_plan_key: null, ...patch });
const find = (rows: ReturnType<typeof resolveEffectiveLimits>, key: string) => rows.find((row) => row.resourceKey === key)!;

describe('mặc định hệ thống sửa được (ghi đè > gói > mặc định hệ thống > hằng khởi tạo)', () => {
  it('dòng mặc định hệ thống thay hằng khởi tạo, kể cả dung lượng', () => {
    const limits = resolveEffectiveLimits({
      now: NOW,
      systemLimitDefaults: [
        { resource_key: 'storage_gb', mode: 'unlimited', limit_value: 0, enforcement: 'hard', overage_unit_price: null },
        { resource_key: 'active_users', mode: 'limited', limit_value: 3, enforcement: 'soft', overage_unit_price: '100000' },
        { resource_key: 'projects_month', mode: 'blocked', limit_value: 0, enforcement: 'hard', overage_unit_price: null },
      ],
    });
    expect(find(limits, 'storage_gb')).toMatchObject({ mode: 'unlimited', limitValue: null, source: 'default' });
    expect(find(limits, 'active_users')).toMatchObject({ mode: 'limited', limitValue: 3, enforcement: 'soft', overageUnitPrice: 100000, source: 'default' });
    expect(find(limits, 'projects_month')).toMatchObject({ mode: 'blocked', limitValue: 0 });
    expect(find(limits, 'projects_total')).toMatchObject({ mode: 'unlimited' });
  });

  it('gói thắng mặc định hệ thống; ghi đè thắng gói', () => {
    const systemLimitDefaults = [{ resource_key: 'active_users', mode: 'limited' as const, limit_value: 3, enforcement: 'hard' as const, overage_unit_price: null }];
    const plan = { resource_key: 'active_users', mode: 'limited' as const, limit_value: 20, enforcement: 'hard' as const, plan_key: 'p' };
    expect(find(resolveEffectiveLimits({ now: NOW, systemLimitDefaults, planLimits: [plan] }), 'active_users')).toMatchObject({ limitValue: 20, source: 'plan' });
    const override = { resource_key: 'active_users', mode: 'unlimited' as const, limit_value: 0, enforcement: 'hard' as const, overage_unit_price: null, expires_at: null };
    expect(find(resolveEffectiveLimits({ now: NOW, systemLimitDefaults, planLimits: [plan], overrides: [override] }), 'active_users')).toMatchObject({ mode: 'unlimited', source: 'override' });
  });

  it('tính năng mặc định hệ thống tắt; gói và ghi đè thắng', () => {
    const systemFeatureDefaults = [{ feature_key: 'feature.video_call', enabled: false }];
    const pick = (input: Parameters<typeof resolveEffectiveFeatures>[0]) => resolveEffectiveFeatures(input).find((item) => item.featureKey === 'feature.video_call')!;
    expect(pick({ now: NOW, systemFeatureDefaults })).toMatchObject({ enabled: false, source: 'default' });
    expect(pick({ now: NOW, systemFeatureDefaults, planFeatures: [{ feature_key: 'feature.video_call', enabled: true, plan_key: 'p' }] })).toMatchObject({ enabled: true, source: 'plan' });
    expect(pick({ now: NOW, systemFeatureDefaults, featureOverrides: [{ feature_key: 'feature.video_call', enabled: true, expires_at: null }] })).toMatchObject({ enabled: true, source: 'override' });
  });

  it('tài nguyên mới trong danh mục tự có đủ tầng: ghi đè, gói, mặc định hệ thống đều áp được mà không cần mã riêng', () => {
    const limits = resolveEffectiveLimits({
      now: NOW,
      systemLimitDefaults: [{ resource_key: 'customers_total', mode: 'limited', limit_value: 7, enforcement: 'hard', overage_unit_price: null }],
    });
    expect(find(limits, 'customers_total')).toMatchObject({ limitValue: 7, source: 'default' });
  });
});

describe('gói unlimited_by_default (tenant đang chạy, gói full)', () => {
  const systemLimitDefaults = [
    { resource_key: 'active_users', mode: 'limited' as const, limit_value: 1, enforcement: 'hard' as const, overage_unit_price: null },
    { resource_key: 'projects_total', mode: 'blocked' as const, limit_value: 0, enforcement: 'hard' as const, overage_unit_price: null },
  ];
  const systemFeatureDefaults = [{ feature_key: 'feature.video_call', enabled: false }];
  const full = {
    now: NOW,
    planKey: 'full',
    planUnlimitedByDefault: true,
    planLimits: [{ resource_key: 'storage_gb', mode: 'limited' as const, limit_value: 50, enforcement: 'hard' as const, plan_key: 'full' }],
    systemLimitDefaults,
    systemFeatureDefaults,
  };

  it('mặc định hệ thống hạn chế đến đâu cũng không ảnh hưởng: mọi thứ không khai báo trong gói là không giới hạn / bật', () => {
    const limits = resolveEffectiveLimits(full);
    expect(find(limits, 'active_users')).toMatchObject({ mode: 'unlimited', limitValue: null, source: 'plan', planKey: 'full' });
    expect(find(limits, 'projects_total')).toMatchObject({ mode: 'unlimited' });
    expect(find(limits, 'customers_total')).toMatchObject({ mode: 'unlimited' });
    const features = resolveEffectiveFeatures(full);
    // Tính năng phải bật tường minh (ERP Connect: mở cổng công khai, có chi phí OTP; Google Drive cá nhân: tích hợp ngoài) không tự bật theo gói full.
    const explicitOnly = ['feature.connect', 'feature.google_drive', 'feature.amis_accounting', 'feature.push_hide_preview'];
    expect(features.filter((feature) => !explicitOnly.includes(feature.featureKey)).every((feature) => feature.enabled)).toBe(true);
    expect(features.find((feature) => feature.featureKey === 'feature.connect')?.enabled).toBe(false);
    expect(features.find((feature) => feature.featureKey === 'feature.google_drive')).toMatchObject({ enabled: false, source: 'default' });
    expect(features.find((feature) => feature.featureKey === 'feature.amis_accounting')).toMatchObject({ enabled: false, source: 'default' });
    expect(features.find((feature) => feature.featureKey === 'feature.push_hide_preview')).toMatchObject({ enabled: false, source: 'default' });
  });

  it('dung lượng khai báo rõ trong gói được giữ nguyên (50 GB chặn cứng như trước)', () => {
    expect(find(resolveEffectiveLimits(full), 'storage_gb')).toMatchObject({ mode: 'limited', limitValue: 50, enforcement: 'hard', source: 'plan' });
  });

  it('ghi đè riêng của tenant vẫn thắng gói full', () => {
    const limits = resolveEffectiveLimits({ ...full, overrides: [{ resource_key: 'active_users', mode: 'limited', limit_value: 2, enforcement: 'hard', overage_unit_price: null, expires_at: null }] });
    expect(find(limits, 'active_users')).toMatchObject({ limitValue: 2, source: 'override' });
  });

  it('gói thường (không cờ) rơi xuống mặc định hệ thống', () => {
    expect(find(resolveEffectiveLimits({ ...full, planUnlimitedByDefault: false }), 'active_users')).toMatchObject({ limitValue: 1, source: 'default' });
  });

  it('gói full không bao giờ bị áp hết dùng thử (không có trial_ends_at)', () => {
    for (const policy of ['warn', 'block_create', 'fallback_plan'] as const) {
      expect(
        resolveTenantPolicy({
          now: NOW,
          subscription: { planKey: 'full', trialEndsAt: null },
          system: settings({ on_trial_expired: policy, fallback_plan_key: 'free' }),
          fallbackPlanExists: true,
        }),
      ).toMatchObject({ subscriptionState: 'active', trialBlocked: false, fallbackApplied: false });
    }
  });
});

describe('resolveTenantPolicy', () => {
  const subscription = { planKey: 'startup', trialEndsAt: EXPIRED };

  it('khởi tạo: ngưỡng 80%, chỉ cảnh báo', () => {
    expect(resolveTenantPolicy({ now: NOW, subscription })).toMatchObject({ warnPercent: 80, onTrialExpired: 'warn', subscriptionState: 'trial_expired', trialBlocked: false, fallbackApplied: false });
  });

  it('thứ tự: ghi đè tenant > mặc định hệ thống > khởi tạo', () => {
    const system = settings({ warn_percent: 60, on_trial_expired: 'block_create', fallback_plan_key: 'free' });
    expect(resolveTenantPolicy({ now: NOW, subscription, system })).toMatchObject({ warnPercent: 60, onTrialExpired: 'block_create', fallbackPlanKey: 'free', trialBlocked: true });
    const tenant = settings({ warn_percent: 95, on_trial_expired: 'warn', custom_limit_message: 'Gọi 0900' });
    expect(resolveTenantPolicy({ now: NOW, subscription, system, tenant })).toMatchObject({ warnPercent: 95, onTrialExpired: 'warn', trialBlocked: false, customLimitMessage: 'Gọi 0900' });
  });

  it('chỉ áp khi dùng thử đã hết: còn hạn thì block_create và fallback_plan chưa có tác dụng', () => {
    const still = { planKey: 'startup', trialEndsAt: '2026-12-20T00:00:00.000Z' };
    expect(resolveTenantPolicy({ now: NOW, subscription: still, system: settings({ on_trial_expired: 'block_create' }) })).toMatchObject({ subscriptionState: 'trial', trialBlocked: false });
    expect(resolveTenantPolicy({ now: NOW, subscription: still, system: settings({ on_trial_expired: 'fallback_plan', fallback_plan_key: 'free' }), fallbackPlanExists: true }).fallbackApplied).toBe(false);
  });

  it('fallback_plan chỉ áp khi có khoá và gói dự phòng có thật', () => {
    const system = settings({ on_trial_expired: 'fallback_plan', fallback_plan_key: 'free' });
    expect(resolveTenantPolicy({ now: NOW, subscription, system, fallbackPlanExists: true }).fallbackApplied).toBe(true);
    expect(resolveTenantPolicy({ now: NOW, subscription, system, fallbackPlanExists: false }).fallbackApplied).toBe(false);
    expect(resolveTenantPolicy({ now: NOW, subscription, system: settings({ on_trial_expired: 'fallback_plan' }), fallbackPlanExists: true }).fallbackApplied).toBe(false);
  });

  it('ngưỡng cảnh báo là tham số của limitState', () => {
    const limit = { mode: 'limited' as const, limitValue: 100 };
    expect(limitState(70, limit)).toBe('ok');
    expect(limitState(70, limit, 60)).toBe('warning');
    expect(limitState(94, limit, 95)).toBe('ok');
    expect(limitState(95, limit, 95)).toBe('warning');
    expect(limitState(100, limit, 95)).toBe('exceeded');
  });
});

describe('ba nhánh hết dùng thử qua TenantLimitsService và cổng kiểm tra', () => {
  const PLAN = { id: 'p1', key: 'startup', name: 'Startup', status: 'active', unlimited_by_default: false };
  const FALLBACK = { id: 'p2', key: 'free', name: 'Miễn phí', status: 'active', unlimited_by_default: false };

  function service(opts: { trial: string | null; system?: SettingsRow; tenant?: SettingsRow }) {
    const query = jest.fn(async (sql: string, values?: unknown[]) => {
      if (sql.includes('FROM tenancy_schema.tenants')) return { rowCount: 1, rows: [{}] };
      if (sql.includes('FROM subscription_schema.subscriptions s')) {
        return { rowCount: 1, rows: [{ plan_id: PLAN.id, plan_key: PLAN.key, plan_name: PLAN.name, plan_status: 'active', unlimited_by_default: false, status: 'trial', trial_ends_at: opts.trial }] };
      }
      if (sql.includes('platform_limit_settings')) return { rowCount: opts.system ? 1 : 0, rows: opts.system ? [opts.system] : [] };
      if (sql.includes('tenant_limit_settings')) return { rowCount: opts.tenant ? 1 : 0, rows: opts.tenant ? [opts.tenant] : [] };
      if (sql.includes('FROM subscription_schema.plans WHERE key')) return { rowCount: 1, rows: values?.[0] === 'free' ? [FALLBACK] : [] };
      if (sql.includes('FROM subscription_schema.plan_limits')) {
        const id = values?.[0];
        return {
          rowCount: 1,
          rows: [id === FALLBACK.id ? { resource_key: 'active_users', mode: 'limited', limit_value: 2, enforcement: 'hard', plan_key: 'free' } : { resource_key: 'active_users', mode: 'limited', limit_value: 50, enforcement: 'hard', plan_key: 'startup' }],
        };
      }
      return { rowCount: 0, rows: [] };
    });
    const limits = new TenantLimitsService({ query } as never, () => NOW);
    const usage = { usage: jest.fn(async () => ({ used: 3, periodKey: null })) };
    return { limits, gate: new TenantLimitGate(limits, usage as unknown as TenantUsageService), usage };
  }

  it('warn (mặc định): không đổi gì, vẫn cho tạo theo hạn mức của gói; state = trial_expired', async () => {
    const { limits, gate } = service({ trial: EXPIRED });
    const snapshot = await limits.snapshot(TENANT);
    expect(snapshot?.policy).toMatchObject({ subscriptionState: 'trial_expired', onTrialExpired: 'warn', trialBlocked: false, fallbackApplied: false });
    await expect(gate.check(TENANT, { resourceKey: 'active_users' })).resolves.toMatchObject({ allowed: true, limit: { limitValue: 50, planKey: 'startup' } });
  });

  it('block_create: từ chối mọi lần tạo với mã TENANT_TRIAL_EXPIRED, kèm thông báo riêng của tenant', async () => {
    const { gate, usage } = service({
      trial: EXPIRED,
      system: settings({ on_trial_expired: 'block_create' }),
      tenant: settings({ custom_limit_message: 'Gọi 0900 000 000.' }),
    });
    const result = await gate.check(TENANT, { resourceKey: 'active_users', adding: 1 });
    expect(result).toMatchObject({ allowed: false, code: 'TENANT_TRIAL_EXPIRED' });
    expect(result?.message).toMatch(/hết hạn.*Gọi 0900 000 000\.$/);
    expect(usage.usage).toBeDefined();
    await expect(gate.check(TENANT, { resourceKey: 'active_users', adding: 0 })).resolves.toMatchObject({ allowed: true });
  });

  it('block_create chưa tác dụng khi dùng thử còn hạn', async () => {
    const { gate } = service({ trial: '2026-12-30T00:00:00.000Z', system: settings({ on_trial_expired: 'block_create' }) });
    await expect(gate.check(TENANT, { resourceKey: 'active_users' })).resolves.toMatchObject({ allowed: true });
  });

  it('fallback_plan: dùng hạn mức của gói dự phòng thay cho gói đang gắn', async () => {
    const { limits, gate } = service({ trial: EXPIRED, tenant: settings({ on_trial_expired: 'fallback_plan', fallback_plan_key: 'free' }) });
    const snapshot = await limits.snapshot(TENANT);
    expect(snapshot?.policy).toMatchObject({ fallbackApplied: true, fallbackPlanKey: 'free' });
    expect(snapshot?.subscription.planKey).toBe('startup');
    const result = await gate.check(TENANT, { resourceKey: 'active_users', adding: 1 });
    expect(result).toMatchObject({ allowed: false, code: 'TENANT_LIMIT_EXCEEDED', limit: { limitValue: 2, planKey: 'free', source: 'plan' } });
  });

  it('fallback_plan mà gói dự phòng không còn: rơi về gói đang gắn (như warn)', async () => {
    const { limits } = service({ trial: EXPIRED, system: settings({ on_trial_expired: 'fallback_plan', fallback_plan_key: 'ghost' }) });
    const snapshot = await limits.snapshot(TENANT);
    expect(snapshot?.policy.fallbackApplied).toBe(false);
    expect(snapshot?.planLimits[0]).toMatchObject({ plan_key: 'startup' });
  });

  it('check không đếm khi tài nguyên không giới hạn; tính năng tắt kèm thông báo riêng', async () => {
    const { gate, usage } = service({ trial: null, tenant: settings({ custom_limit_message: 'Liên hệ A.' }) });
    await expect(gate.check(TENANT, { resourceKey: 'projects_total' })).resolves.toMatchObject({ allowed: true });
    expect(usage.usage).not.toHaveBeenCalled();
    await expect(gate.check(TENANT, { resourceKey: 'nope' })).rejects.toThrow();
    await expect(gate.check(TENANT, { resourceKey: 'active_users', adding: -1 })).rejects.toThrow();
    await expect(gate.feature(TENANT, 'feature.video_call')).resolves.toMatchObject({ enabled: true });
  });
});
