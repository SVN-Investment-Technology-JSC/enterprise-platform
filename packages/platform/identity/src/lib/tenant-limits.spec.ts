import { UnauthorizedException, NotFoundException } from '@nestjs/common';
import type { Request } from 'express';
import { TenantLimitsController } from './tenant-limits.controller';
import type { TenantLimitGate } from './tenant-limit-gate';
import {
  type LimitOverrideRow,
  type PlanLimitRow,
  resolveEffectiveFeatures,
  resolveEffectiveLimits,
  resolveTenantLimits,
  subscriptionState,
  TenantLimitsService,
  trialDaysLeft,
} from './tenant-limits';

const TENANT = '0f1e2d3c-4b5a-4987-8654-3210fedcba98';
const NOW = new Date('2026-12-07T03:00:00.000Z');

function limit(rows: ReturnType<typeof resolveEffectiveLimits>, key: string) {
  const found = rows.find((row) => row.resourceKey === key);
  if (!found) throw new Error(`thiếu ${key}`);
  return found;
}

const plan = (resource_key: string, patch: Partial<PlanLimitRow> = {}): PlanLimitRow => ({
  resource_key,
  mode: 'limited',
  limit_value: 10,
  enforcement: 'hard',
  overage_unit_price: null,
  plan_key: 'startup',
  ...patch,
});

const override = (resource_key: string, patch: Partial<LimitOverrideRow> = {}): LimitOverrideRow => ({
  resource_key,
  mode: 'limited',
  limit_value: 5,
  enforcement: 'hard',
  overage_unit_price: null,
  expires_at: null,
  ...patch,
});

describe('resolveEffectiveLimits', () => {
  it('tenant chưa gắn gói: mọi tài nguyên không giới hạn, trừ dung lượng 50 GB chặn cứng', () => {
    const limits = resolveEffectiveLimits({ now: NOW });
    expect(limit(limits, 'active_users')).toMatchObject({ mode: 'unlimited', limitValue: null, source: 'default', addOnValue: 0 });
    expect(limit(limits, 'projects_total')).toMatchObject({ mode: 'unlimited', limitValue: null });
    expect(limit(limits, 'storage_gb')).toMatchObject({ mode: 'limited', limitValue: 50, enforcement: 'hard', source: 'default' });
    expect(limits.every((item) => item.expiresAt === null)).toBe(true);
  });

  it('gói giới hạn: lấy con số và cách xử lý của gói', () => {
    const limits = resolveEffectiveLimits({ now: NOW, planLimits: [plan('active_users', { limit_value: 7, enforcement: 'soft', overage_unit_price: '50000.00' })] });
    expect(limit(limits, 'active_users')).toEqual({
      resourceKey: 'active_users',
      mode: 'limited',
      limitValue: 7,
      enforcement: 'soft',
      source: 'plan',
      planKey: 'startup',
      addOnValue: 0,
      overageUnitPrice: 50000,
      expiresAt: null,
    });
  });

  it('gói không giới hạn bỏ qua con số; gói chặn đặt 0', () => {
    const limits = resolveEffectiveLimits({
      now: NOW,
      planLimits: [plan('active_users', { mode: 'unlimited', limit_value: 0 }), plan('projects_month', { mode: 'blocked', limit_value: 99 })],
    });
    expect(limit(limits, 'active_users')).toMatchObject({ mode: 'unlimited', limitValue: null, source: 'plan' });
    expect(limit(limits, 'projects_month')).toMatchObject({ mode: 'blocked', limitValue: 0, source: 'plan' });
  });

  it('dòng gói cũ chưa có cột mode được coi là limited', () => {
    const legacy = { resource_key: 'active_users', limit_value: 50, enforcement: 'hard', plan_key: 'standard' } as PlanLimitRow;
    expect(limit(resolveEffectiveLimits({ now: NOW, planLimits: [legacy] }), 'active_users')).toMatchObject({ mode: 'limited', limitValue: 50 });
  });

  it('ghi đè theo tenant thắng gói, kể cả khi gói không giới hạn', () => {
    const limits = resolveEffectiveLimits({
      now: NOW,
      planLimits: [plan('active_users', { limit_value: 100 }), plan('projects_total', { mode: 'unlimited' })],
      overrides: [override('active_users', { limit_value: 3, enforcement: 'soft', overage_unit_price: 1000 }), override('projects_total', { mode: 'blocked' })],
    });
    expect(limit(limits, 'active_users')).toMatchObject({ source: 'override', limitValue: 3, enforcement: 'soft', overageUnitPrice: 1000, planKey: 'startup' });
    expect(limit(limits, 'projects_total')).toMatchObject({ source: 'override', mode: 'blocked', limitValue: 0 });
  });

  it('ghi đè hết hạn thì bị bỏ qua và quay về gói; chưa hết hạn thì còn tác dụng', () => {
    const planLimits = [plan('active_users', { limit_value: 100 })];
    const expired = resolveEffectiveLimits({ now: NOW, planLimits, overrides: [override('active_users', { expires_at: new Date('2026-12-07T02:59:59.000Z') })] });
    expect(limit(expired, 'active_users')).toMatchObject({ source: 'plan', limitValue: 100, expiresAt: null });
    const exactly = resolveEffectiveLimits({ now: NOW, planLimits, overrides: [override('active_users', { expires_at: NOW })] });
    expect(limit(exactly, 'active_users').source).toBe('plan');
    const future = resolveEffectiveLimits({ now: NOW, planLimits, overrides: [override('active_users', { expires_at: '2026-12-31T00:00:00.000Z' })] });
    expect(limit(future, 'active_users')).toMatchObject({ source: 'override', limitValue: 5, expiresAt: '2026-12-31T00:00:00.000Z' });
  });

  it('ghi đè hết hạn không có gói thì quay về mặc định danh mục', () => {
    const limits = resolveEffectiveLimits({
      now: NOW,
      overrides: [override('storage_gb', { limit_value: 1, expires_at: '2026-01-01T00:00:00Z' }), override('active_users', { expires_at: '2026-01-01T00:00:00Z' })],
    });
    expect(limit(limits, 'storage_gb')).toMatchObject({ source: 'default', limitValue: 50 });
    expect(limit(limits, 'active_users')).toMatchObject({ source: 'default', mode: 'unlimited' });
  });

  it('gói mua thêm cộng vào chế độ limited (gói, ghi đè, mặc định dung lượng)', () => {
    const limits = resolveEffectiveLimits({
      now: NOW,
      planLimits: [plan('active_users', { limit_value: 10 })],
      overrides: [override('projects_total', { limit_value: 2 })],
      addons: [
        { resource_key: 'active_users', amount: 5 },
        { resource_key: 'projects_total', amount: 3 },
        { resource_key: 'storage_gb', amount: 100 },
      ],
    });
    expect(limit(limits, 'active_users')).toMatchObject({ limitValue: 15, addOnValue: 5 });
    expect(limit(limits, 'projects_total')).toMatchObject({ limitValue: 5, addOnValue: 3, source: 'override' });
    expect(limit(limits, 'storage_gb')).toMatchObject({ limitValue: 150, addOnValue: 100, source: 'default' });
  });

  it('gói mua thêm không có tác dụng với unlimited và blocked', () => {
    const limits = resolveEffectiveLimits({
      now: NOW,
      planLimits: [plan('procedure_definitions', { mode: 'blocked' })],
      overrides: [override('active_users', { mode: 'unlimited' })],
      addons: [
        { resource_key: 'procedure_definitions', amount: 5 },
        { resource_key: 'active_users', amount: 5 },
        { resource_key: 'projects_month', amount: 5 },
      ],
    });
    expect(limit(limits, 'procedure_definitions')).toMatchObject({ limitValue: 0, addOnValue: 0 });
    expect(limit(limits, 'active_users')).toMatchObject({ limitValue: null, addOnValue: 0 });
    expect(limit(limits, 'projects_month')).toMatchObject({ limitValue: null, addOnValue: 0 });
  });

  it('đơn giá phần vượt chỉ có nghĩa với limited + soft', () => {
    const limits = resolveEffectiveLimits({
      now: NOW,
      planLimits: [
        plan('active_users', { enforcement: 'hard', overage_unit_price: 100 }),
        plan('projects_total', { enforcement: 'soft', overage_unit_price: 200 }),
        plan('projects_month', { mode: 'unlimited', enforcement: 'soft', overage_unit_price: 300 }),
      ],
    });
    expect(limit(limits, 'active_users').overageUnitPrice).toBeNull();
    expect(limit(limits, 'projects_total').overageUnitPrice).toBe(200);
    expect(limit(limits, 'projects_month').overageUnitPrice).toBeNull();
  });

  it('giữ tài nguyên lạ mà gói đã khai báo từ trước (hình dạng cũ cho phân hệ cũ)', () => {
    const limits = resolveEffectiveLimits({ now: NOW, planLimits: [plan('sms', { limit_value: 1000 })] });
    expect(limit(limits, 'sms')).toMatchObject({ limitValue: 1000, source: 'plan' });
  });

  it('mỗi tài nguyên của danh mục đều có mặt đúng một lần, xếp theo tên', () => {
    const keys = resolveEffectiveLimits({ now: NOW }).map((item) => item.resourceKey);
    expect(keys).toEqual([...keys].sort());
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual(expect.arrayContaining(['active_users', 'storage_gb', 'call_participants_max']));
  });
});

describe('resolveEffectiveFeatures', () => {
  it('mặc định bật khi không có ghi đè và không có gói', () => {
    const features = resolveEffectiveFeatures({ now: NOW });
    expect(features.length).toBeGreaterThan(0);
    // Tính năng phải bật tường minh (defaultEnabled: false: ERP Connect, Google Drive cá nhân) mặc định TẮT; mọi tính năng còn lại bật sẵn.
    const explicitOnly = ['feature.connect', 'feature.google_drive', 'feature.amis_accounting', 'feature.push_hide_preview'];
    expect(features.filter((item) => !explicitOnly.includes(item.featureKey)).every((item) => item.enabled && item.source === 'default')).toBe(true);
    expect(features.find((item) => item.featureKey === 'feature.connect')).toMatchObject({ enabled: false, source: 'default' });
    expect(features.find((item) => item.featureKey === 'feature.google_drive')).toMatchObject({ enabled: false, source: 'default' });
    expect(features.find((item) => item.featureKey === 'feature.amis_accounting')).toMatchObject({ enabled: false, source: 'default' });
    expect(features.find((item) => item.featureKey === 'feature.push_hide_preview')).toMatchObject({ enabled: false, source: 'default' });
  });

  it('Google Drive cá nhân: gói "không giới hạn mặc định" không tự bật; bật rõ ở gói, ghi đè theo tenant hoặc mặc định hệ thống thì bật', () => {
    const find = (features: ReturnType<typeof resolveEffectiveFeatures>) => features.find((item) => item.featureKey === 'feature.google_drive');
    expect(find(resolveEffectiveFeatures({ now: NOW, planUnlimitedByDefault: true }))).toMatchObject({ enabled: false });
    expect(find(resolveEffectiveFeatures({ now: NOW, planUnlimitedByDefault: true }))?.source).toBe('default');
    expect(find(resolveEffectiveFeatures({ now: NOW, planFeatures: [{ feature_key: 'feature.google_drive', enabled: true, plan_key: 'pro' }] }))).toMatchObject({ enabled: true, source: 'plan' });
    expect(find(resolveEffectiveFeatures({ now: NOW, featureOverrides: [{ feature_key: 'feature.google_drive', enabled: true, expires_at: null }] }))).toMatchObject({ enabled: true, source: 'override' });
    expect(find(resolveEffectiveFeatures({ now: NOW, systemFeatureDefaults: [{ feature_key: 'feature.google_drive', enabled: true }] }))).toMatchObject({ enabled: true, source: 'default' });
    // Các tính năng khác vẫn theo gói "không giới hạn mặc định" như cũ.
    expect(resolveEffectiveFeatures({ now: NOW, planUnlimitedByDefault: true }).find((item) => item.featureKey === 'feature.video_call')).toMatchObject({ enabled: true });
  });

  it('ghi đè thắng gói; gói thắng mặc định', () => {
    const features = resolveEffectiveFeatures({
      now: NOW,
      planFeatures: [
        { feature_key: 'feature.video_call', enabled: false, plan_key: 'startup' },
        { feature_key: 'feature.meeting_link', enabled: false, plan_key: 'startup' },
      ],
      featureOverrides: [{ feature_key: 'feature.video_call', enabled: true, expires_at: '2026-12-31T00:00:00Z' }],
    });
    expect(features.find((item) => item.featureKey === 'feature.video_call')).toEqual({
      featureKey: 'feature.video_call',
      enabled: true,
      source: 'override',
      expiresAt: '2026-12-31T00:00:00.000Z',
    });
    expect(features.find((item) => item.featureKey === 'feature.meeting_link')).toMatchObject({ enabled: false, source: 'plan' });
    expect(features.find((item) => item.featureKey === 'feature.data_export')).toMatchObject({ enabled: true, source: 'default' });
  });

  it('ghi đè hết hạn thì bỏ qua: quay về gói rồi mặc định', () => {
    const features = resolveEffectiveFeatures({
      now: NOW,
      planFeatures: [{ feature_key: 'feature.video_call', enabled: false, plan_key: 'startup' }],
      featureOverrides: [
        { feature_key: 'feature.video_call', enabled: true, expires_at: '2026-01-01T00:00:00Z' },
        { feature_key: 'feature.meeting_link', enabled: false, expires_at: '2026-01-01T00:00:00Z' },
      ],
    });
    expect(features.find((item) => item.featureKey === 'feature.video_call')).toMatchObject({ enabled: false, source: 'plan' });
    expect(features.find((item) => item.featureKey === 'feature.meeting_link')).toMatchObject({ enabled: true, source: 'default' });
  });
});

describe('subscriptionState và trialDaysLeft', () => {
  it('chưa gắn gói và không dùng thử: none', () => {
    expect(subscriptionState({ planKey: null, trialEndsAt: null }, NOW)).toBe('none');
  });
  it('đã gắn gói, không dùng thử: active', () => {
    expect(subscriptionState({ planKey: 'startup', trialEndsAt: null }, NOW)).toBe('active');
  });
  it('dùng thử còn hạn: trial; đúng thời điểm hết hạn hoặc đã qua: trial_expired', () => {
    expect(subscriptionState({ planKey: 'startup', trialEndsAt: '2026-12-10T00:00:00.000Z' }, NOW)).toBe('trial');
    expect(subscriptionState({ planKey: 'startup', trialEndsAt: NOW.toISOString() }, NOW)).toBe('trial_expired');
    expect(subscriptionState({ planKey: 'startup', trialEndsAt: '2026-12-01T00:00:00.000Z' }, NOW)).toBe('trial_expired');
    expect(subscriptionState({ planKey: null, trialEndsAt: '2026-12-01T00:00:00.000Z' }, NOW)).toBe('trial_expired');
  });
  it('hết dùng thử chỉ đổi trạng thái hiển thị, không đổi hạn mức hiệu lực', () => {
    const planLimits = [plan('active_users', { limit_value: 9 })];
    expect(limit(resolveEffectiveLimits({ now: NOW, planLimits }), 'active_users')).toMatchObject({ limitValue: 9, mode: 'limited' });
  });
  it('số ngày còn lại làm tròn lên, tối thiểu 0, null khi không dùng thử', () => {
    expect(trialDaysLeft(null, NOW)).toBeNull();
    expect(trialDaysLeft('2026-12-07T03:00:01.000Z', NOW)).toBe(1);
    expect(trialDaysLeft('2026-12-10T03:00:00.000Z', NOW)).toBe(3);
    expect(trialDaysLeft('2026-12-01T00:00:00.000Z', NOW)).toBe(0);
  });
});

describe('resolveTenantLimits', () => {
  it('giữ nguyên các trường cũ của dung lượng và thêm limits/features mới', () => {
    const response = resolveTenantLimits(TENANT, { now: NOW });
    expect(response.tenantId).toBe(TENANT);
    expect(limit(response.limits as never, 'storage_gb')).toMatchObject({
      resourceKey: 'storage_gb',
      limitValue: 50,
      enforcement: 'hard',
      source: 'default',
      addOnValue: 0,
    });
    expect(response.features.length).toBeGreaterThan(0);
  });

  it('lấy hạn mức theo gói và cộng gói mua thêm như trước', () => {
    const response = resolveTenantLimits(TENANT, {
      now: NOW,
      planLimits: [plan('storage_gb', { limit_value: 500, plan_key: 'enterprise' }), plan('active_users', { limit_value: 500, plan_key: 'enterprise' })],
      addons: [{ resource_key: 'storage_gb', amount: 200 }],
    });
    expect(limit(response.limits as never, 'storage_gb')).toMatchObject({ limitValue: 700, source: 'plan', planKey: 'enterprise', addOnValue: 200 });
    expect(limit(response.limits as never, 'active_users')).toMatchObject({ limitValue: 500, source: 'plan', planKey: 'enterprise' });
  });
});

describe('TenantLimitsService', () => {
  const query = jest.fn();
  const service = new TenantLimitsService({ query } as never, () => NOW);
  beforeEach(() => query.mockReset());

  it('không hỏi DB với tenant id sai định dạng', async () => {
    await expect(service.limits('not-a-uuid')).resolves.toBeNull();
    expect(query).not.toHaveBeenCalled();
  });

  it('trả null khi tenant không tồn tại', async () => {
    query.mockResolvedValueOnce({ rowCount: 0, rows: [] });
    await expect(service.limits(TENANT)).resolves.toBeNull();
  });

  it('trả mặc định khi DB chưa có bảng hoặc cột hạn mức', async () => {
    query
      .mockResolvedValueOnce({ rowCount: 1, rows: [{}] })
      .mockRejectedValueOnce(Object.assign(new Error('missing'), { code: '42P01' }))
      .mockRejectedValue(Object.assign(new Error('missing'), { code: '42703' }));
    const response = await service.limits(TENANT);
    expect(limit(response?.limits as never, 'storage_gb')).toMatchObject({ limitValue: 50, source: 'default' });
  });

  it('lỗi DB khác thì ném lên, không nuốt', async () => {
    query.mockResolvedValueOnce({ rowCount: 1, rows: [{}] }).mockRejectedValue(Object.assign(new Error('boom'), { code: '57P01' }));
    await expect(service.limits(TENANT)).rejects.toThrow('boom');
  });

  it('chỉ cộng gói mua thêm đang trong khoảng ngày (giờ Việt Nam)', async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM tenancy_schema.tenants')) return { rowCount: 1, rows: [{}] };
      if (sql.includes('tenant_limit_addons')) {
        const row = (id: string, starts_on: string, ends_on: string | null, amount: number) => ({
          id, resource_key: 'active_users', amount, starts_on, ends_on, unit_price: null, price_period: null, note: null, created_at: NOW,
        });
        return {
          rowCount: 4,
          rows: [
            row('a', '2026-12-01', null, 5),
            row('b', '2026-12-08', null, 100),
            row('c', '2026-11-01', '2026-12-06', 100),
            row('d', '2026-12-07', '2026-12-07', 2),
          ],
        };
      }
      return { rowCount: 0, rows: [] };
    });
    const snapshot = await service.snapshot(TENANT);
    expect(snapshot?.addons).toEqual([{ resource_key: 'active_users', amount: 7 }]);
    expect(snapshot?.allAddons).toHaveLength(4);
    expect(snapshot?.allAddons[0]).toMatchObject({ price_period: 'monthly', unit_price: null });
    expect(snapshot?.subscription).toMatchObject({ planKey: null, status: 'none' });
  });
});

describe('TenantLimitsController', () => {
  const limits = { limits: jest.fn() };
  const gate = { check: jest.fn(), feature: jest.fn() };
  const controller = new TenantLimitsController(limits as unknown as TenantLimitsService, gate as unknown as TenantLimitGate);
  const request = (token?: string) => ({ headers: token ? { 'x-service-token': token } : {} }) as Request;
  const previous = process.env.INTERNAL_SERVICE_TOKEN;
  beforeEach(() => {
    process.env.INTERNAL_SERVICE_TOKEN = 'service-secret';
    limits.limits.mockReset();
    gate.check.mockReset();
    gate.feature.mockReset();
  });
  afterAll(() => {
    process.env.INTERNAL_SERVICE_TOKEN = previous;
  });

  it('chỉ trả lời lời gọi có service token', async () => {
    await expect(controller.tenantLimits(request('wrong'), TENANT)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(controller.check(request(), TENANT, { resourceKey: 'active_users' })).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(controller.feature(request('wrong'), TENANT, 'feature.video_call')).rejects.toBeInstanceOf(UnauthorizedException);
    expect(limits.limits).not.toHaveBeenCalled();
    expect(gate.check).not.toHaveBeenCalled();
    expect(gate.feature).not.toHaveBeenCalled();
  });

  it('không có token cấu hình thì từ chối mọi lời gọi', async () => {
    delete process.env.INTERNAL_SERVICE_TOKEN;
    await expect(controller.tenantLimits(request(), TENANT)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('báo 404 khi tenant không tồn tại', async () => {
    limits.limits.mockResolvedValue(null);
    gate.check.mockResolvedValue(null);
    gate.feature.mockResolvedValue(null);
    await expect(controller.tenantLimits(request('service-secret'), TENANT)).rejects.toBeInstanceOf(NotFoundException);
    await expect(controller.check(request('service-secret'), TENANT, { resourceKey: 'active_users' })).rejects.toBeInstanceOf(NotFoundException);
    await expect(controller.feature(request('service-secret'), TENANT, 'feature.video_call')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('chuyển thân yêu cầu cho cổng kiểm tra và trả nguyên kết quả', async () => {
    gate.check.mockResolvedValue({ allowed: true });
    gate.feature.mockResolvedValue({ enabled: true });
    await expect(controller.check(request('service-secret'), TENANT, { resourceKey: 'active_users', adding: 2 })).resolves.toEqual({ allowed: true });
    expect(gate.check).toHaveBeenCalledWith(TENANT, { resourceKey: 'active_users', adding: 2 });
    await expect(controller.feature(request('service-secret'), TENANT, 'feature.video_call')).resolves.toEqual({ enabled: true });
  });
});
