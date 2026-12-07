import type { PlanDetail, PlatformLimitDefaults, TenantFeatureRow, TenantLimitRow } from '@enterprise-platform/contracts-tenancy';
import {
  applyPlanTemplate,
  duplicatePlanDraft,
  emptyPlanDraft,
  featureOverrideDiffers,
  limitOverrideDiffers,
  listTenantOverrides,
  modulesToEnable,
  PLAN_TEMPLATES,
  planDraftFromDetail,
  planDraftToRequest,
  planImpact,
  planImpactChange,
  subscriptionToRequest,
  validatePlanDraft,
  validatePlanKey,
} from './limits-model';
import {
  describeTrialExpired,
  parseWarnPercent,
  sameSettingsDraft,
  settingsDraftFrom,
  settingsDraftToRequest,
  systemDefaultsDraftFrom,
  systemDefaultsDraftToRequest,
  validateSettingsDraft,
} from './tenant-settings-model';

function row(patch: Partial<TenantLimitRow> = {}): TenantLimitRow {
  return {
    definition: { key: 'active_users', label: 'Người dùng', description: '', unit: 'người dùng', kind: 'count', period: 'total', group: 'people', moduleKey: null, enforced: true },
    effective: { resourceKey: 'active_users', mode: 'limited', limitValue: 10, enforcement: 'hard', source: 'plan', addOnValue: 0, overageUnitPrice: null, expiresAt: null },
    usage: { resourceKey: 'active_users', used: 8, overage: 0, state: 'ok', periodKey: null },
    override: null,
    planValue: { mode: 'limited', limitValue: 10, enforcement: 'hard' },
    ...patch,
  } as TenantLimitRow;
}

describe('mã gói', () => {
  it('kiểm định dạng và trùng', () => {
    expect(validatePlanKey('goi-khoi-nghiep', [])).toBeNull();
    expect(validatePlanKey('', [])).toMatch(/Nhập mã gói/);
    expect(validatePlanKey('Gói A', [])).toMatch(/chữ thường/);
    expect(validatePlanKey('a', [])).toMatch(/chữ thường/);
    expect(validatePlanKey('goi-a', ['goi-a'])).toMatch(/đã được dùng/);
    // Chính gói đang sửa không tính là trùng.
    expect(validatePlanKey('goi-a', ['goi-a'], 'goi-a')).toBeNull();
  });

  it('validatePlanDraft báo lỗi mã gói', () => {
    const draft = { ...emptyPlanDraft(), name: 'Gói A', key: 'goi-a' };
    expect(validatePlanDraft(draft, ['goi-a'])).toMatch(/đã được dùng/);
    expect(validatePlanDraft(draft, [])).toBeNull();
  });
});

describe('mẫu gói và nhân bản', () => {
  it('có đủ bốn mẫu, mẫu Khởi nghiệp là khung nhỏ và tắt ghi cuộc gọi', () => {
    expect(PLAN_TEMPLATES.map((item) => item.id)).toEqual(['startup', 'standard', 'enterprise', 'full']);
    const startup = PLAN_TEMPLATES[0].draft;
    expect(startup.limits['active_users']).toMatchObject({ mode: 'limited', limitValue: '5' });
    expect(startup.features['feature.call_recording']).toBe('off');
  });

  it('áp mẫu giữ tên người dùng đã nhập, chỉ điền tên khi trống', () => {
    const typed = applyPlanTemplate({ ...emptyPlanDraft(), name: 'Gói của tôi' }, PLAN_TEMPLATES[1]);
    expect(typed.name).toBe('Gói của tôi');
    expect(typed.limits['active_users']).toMatchObject({ limitValue: '30' });
    expect(applyPlanTemplate(emptyPlanDraft(), PLAN_TEMPLATES[1]).name).toBe('Gói Tiêu chuẩn');
  });

  it('mẫu Đầy đủ không giới hạn mọi tài nguyên và chọn mọi phân hệ', () => {
    const full = applyPlanTemplate(emptyPlanDraft(), PLAN_TEMPLATES[3], ['workspace', 'crm']);
    expect(full.modules).toEqual(['workspace', 'crm']);
    expect(Object.values(full.limits).every((item) => item.mode === 'unlimited')).toBe(true);
    expect(Object.keys(full.limits)).toContain('storage_gb');
  });

  it('nhân bản đổi tên, bỏ mã, giữ hạn mức và phân hệ', () => {
    const plan: PlanDetail = {
      id: 'p', key: 'goi-a', name: 'Gói A', description: null, version: 3, status: 'archived', tenantCount: 4,
      unlimitedByDefault: false,
      modules: ['workspace'],
      limits: [{ resourceKey: 'active_users', mode: 'limited', limitValue: 7, enforcement: 'hard', overageUnitPrice: null }],
      features: [],
    };
    const copy = duplicatePlanDraft(plan);
    expect(copy).toMatchObject({ key: '', name: 'Gói A (bản sao)', status: 'active', modules: ['workspace'] });
    expect(planDraftFromDetail(plan).key).toBe('goi-a');
    expect(planDraftToRequest(copy, 'goi-a-ban-sao')).toMatchObject({ key: 'goi-a-ban-sao', modules: ['workspace'] });
  });
});

describe('ảnh hưởng khi sửa gói', () => {
  const tenants = [{ id: 't1', name: 'Savina', resources: [row()], features: [] as TenantFeatureRow[] }];
  const base = { ...emptyPlanDraft(), name: 'x', key: 'xx' };

  it('hạn mức mới thấp hơn mức đang dùng thì liệt kê tenant', () => {
    const draft = { ...base, limits: { active_users: { mode: 'limited' as const, limitValue: '5', enforcement: 'hard' as const, overageUnitPrice: '' } } };
    const lines = planImpact(draft, tenants);
    expect(lines).toHaveLength(1);
    expect(lines[0].tenantName).toBe('Savina');
    expect(lines[0].text).toContain('vượt hạn mức mới 5');
  });

  it('còn dư chỗ, cho vượt, không giới hạn hoặc tenant đã ghi đè riêng thì bỏ qua', () => {
    const limitedOk = { ...base, limits: { active_users: { mode: 'limited' as const, limitValue: '20', enforcement: 'hard' as const, overageUnitPrice: '' } } };
    expect(planImpact(limitedOk, tenants)).toEqual([]);
    const soft = { ...base, limits: { active_users: { mode: 'limited' as const, limitValue: '1', enforcement: 'soft' as const, overageUnitPrice: '' } } };
    expect(planImpact(soft, tenants)).toEqual([]);
    const unlimited = { ...base, limits: { active_users: { mode: 'unlimited' as const, limitValue: '', enforcement: 'hard' as const, overageUnitPrice: '' } } };
    expect(planImpact(unlimited, tenants)).toEqual([]);
    const overridden = [{ ...tenants[0], resources: [row({ override: { mode: 'unlimited', limitValue: null, enforcement: 'hard', overageUnitPrice: null, expiresAt: null, note: null, updatedAt: '' } })] }];
    const tight = { ...base, limits: { active_users: { mode: 'limited' as const, limitValue: '1', enforcement: 'hard' as const, overageUnitPrice: '' } } };
    expect(planImpact(tight, overridden)).toEqual([]);
  });

  it('chỉ tính phần do thay đổi gây ra, bỏ mục đã chạm hạn mức từ trước', () => {
    const tight = { ...base, limits: { active_users: { mode: 'limited' as const, limitValue: '8', enforcement: 'hard' as const, overageUnitPrice: '' } } };
    const tighter = { ...base, limits: { active_users: { mode: 'limited' as const, limitValue: '5', enforcement: 'hard' as const, overageUnitPrice: '' } } };
    expect(planImpact(tight, tenants)).toHaveLength(1);
    expect(planImpactChange(tight, tight, tenants)).toEqual([]);
    expect(planImpactChange(tight, tighter, tenants)).toHaveLength(0);
    const roomy = { ...base, limits: { active_users: { mode: 'limited' as const, limitValue: '20', enforcement: 'hard' as const, overageUnitPrice: '' } } };
    expect(planImpactChange(roomy, tighter, tenants)).toHaveLength(1);
  });

  it('tắt tính năng đang bật thì liệt kê', () => {
    const feature = {
      definition: { key: 'feature.video_call', label: 'Gọi video', description: '', group: 'communication', moduleKey: null, enforced: true },
      enabled: true, source: 'plan', override: null, planEnabled: true,
    } as TenantFeatureRow;
    const draft = { ...base, features: { 'feature.video_call': 'off' as const } };
    expect(planImpact(draft, [{ id: 't1', name: 'Savina', resources: [], features: [feature] }])[0].text).toContain('Gọi video');
  });
});

describe('ghi đè khác gói và đặt lại', () => {
  const same = row({ override: { mode: 'limited', limitValue: 10, enforcement: 'hard', overageUnitPrice: null, expiresAt: null, note: null, updatedAt: '' } });
  const diff = row({ override: { mode: 'limited', limitValue: 25, enforcement: 'hard', overageUnitPrice: null, expiresAt: null, note: null, updatedAt: '' } });

  it('nhận biết ghi đè khác giá trị của gói', () => {
    expect(limitOverrideDiffers(row())).toBe(false);
    expect(limitOverrideDiffers(same)).toBe(false);
    expect(limitOverrideDiffers(diff)).toBe(true);
    expect(featureOverrideDiffers({ override: { enabled: false, expiresAt: null, note: null }, planEnabled: true } as TenantFeatureRow)).toBe(true);
    expect(featureOverrideDiffers({ override: { enabled: true, expiresAt: null, note: null }, planEnabled: null } as TenantFeatureRow)).toBe(false);
  });

  it('liệt kê ghi đè sẽ mất khi đặt lại theo gói', () => {
    const items = listTenantOverrides([row(), diff], [
      { definition: { key: 'feature.video_call', label: 'Gọi video' }, override: { enabled: false, expiresAt: null, note: null }, planEnabled: true } as TenantFeatureRow,
    ]);
    expect(items.map((item) => item.kind)).toEqual(['limit', 'feature']);
    expect(items[0].text).toContain('25 người dùng');
    expect(items[0].text).toContain('gói đặt 10 người dùng');
  });
});

describe('gán gói kèm phân hệ', () => {
  it('chỉ gửi enableModules khi chọn gói và tích chọn', () => {
    expect(subscriptionToRequest('a', '', false)).not.toHaveProperty('enableModules');
    expect(subscriptionToRequest('a', '', true)).toHaveProperty('enableModules', true);
    expect(subscriptionToRequest('', '', true)).not.toHaveProperty('enableModules');
  });

  it('chỉ liệt kê phân hệ tenant chưa có, không có việc thu hồi', () => {
    expect(modulesToEnable(['crm', 'workspace', 'hrm'], new Set(['workspace']))).toEqual(['crm', 'hrm']);
  });
});

describe('cài đặt gói theo tenant', () => {
  it('ngưỡng cảnh báo 1 đến 100', () => {
    expect(parseWarnPercent('80')).toBe(80);
    expect(parseWarnPercent('0')).toBeNull();
    expect(parseWarnPercent('101')).toBeNull();
    expect(parseWarnPercent('7,5')).toBeNull();
  });

  it('gói dự phòng bắt buộc khi chọn chuyển gói, để trống là theo hệ thống', () => {
    const draft = settingsDraftFrom(null);
    expect(draft.onTrialExpired).toBe('inherit');
    expect(settingsDraftToRequest(draft)).toEqual({ warnPercent: null, onTrialExpired: null, fallbackPlanKey: null, customLimitMessage: null });
    expect(validateSettingsDraft({ ...draft, onTrialExpired: 'fallback_plan' })).toMatch(/gói dự phòng/);
    expect(settingsDraftToRequest({ ...draft, onTrialExpired: 'fallback_plan', fallbackPlanKey: 'goi-a', warnPercent: '90', customLimitMessage: ' Liên hệ ' })).toEqual({
      warnPercent: 90, onTrialExpired: 'fallback_plan', fallbackPlanKey: 'goi-a', customLimitMessage: 'Liên hệ',
    });
    expect(validateSettingsDraft({ ...draft, warnPercent: '150' })).toMatch(/1 đến 100/);
    expect(sameSettingsDraft(draft, { ...draft, customLimitMessage: '  ' })).toBe(true);
  });

  it('mô tả hành vi hết dùng thử', () => {
    expect(describeTrialExpired('warn', null, (key) => key)).toBe('Chỉ cảnh báo');
    expect(describeTrialExpired('fallback_plan', 'a', () => 'Gói A')).toBe('Chuyển sang gói dự phòng: Gói A');
  });

  it('mặc định hệ thống đi vòng giữa nháp và thân yêu cầu', () => {
    const defaults: PlatformLimitDefaults = {
      resources: [
        { resourceKey: 'storage_gb', mode: 'limited', limitValue: 50, enforcement: 'hard', overageUnitPrice: null, isCustom: true, updatedAt: '2026-12-01T00:00:00.000Z' },
        { resourceKey: 'active_users', mode: 'unlimited', limitValue: null, enforcement: 'hard', overageUnitPrice: null, isCustom: false, updatedAt: null },
        { resourceKey: 'projects_total', mode: 'limited', limitValue: 9, enforcement: 'hard', overageUnitPrice: null, isCustom: true, updatedAt: '2026-12-01T00:00:00.000Z' },
      ],
      features: [
        { featureKey: 'feature.video_call', enabled: true, isCustom: true, updatedAt: '2026-12-01T00:00:00.000Z' },
        { featureKey: 'feature.data_export', enabled: true, isCustom: false, updatedAt: null },
      ],
      settings: { warnPercent: 80, onTrialExpired: 'warn', fallbackPlanKey: null, isCustom: false, updatedAt: null },
    };
    const draft = systemDefaultsDraftFrom(defaults);
    // Chỉ dòng tuỳ chỉnh (isCustom) vào nháp.
    expect(Object.keys(draft.plan.limits).sort()).toEqual(['projects_total', 'storage_gb']);
    expect(Object.keys(draft.plan.features)).toEqual(['feature.video_call']);
    // Bỏ trống một dòng đang tuỳ chỉnh thì gửi reset; dòng không tuỳ chỉnh và để trống thì không gửi.
    const cleared = { ...draft, plan: { ...draft.plan, limits: { storage_gb: draft.plan.limits['storage_gb'] } } };
    const request = systemDefaultsDraftToRequest(cleared, defaults);
    expect(request.settings).toEqual({ warnPercent: 80, onTrialExpired: 'warn', fallbackPlanKey: null });
    expect(request.resources).toEqual([
      { resourceKey: 'storage_gb', mode: 'limited', limitValue: 50, enforcement: 'hard', overageUnitPrice: null },
      { resourceKey: 'projects_total', reset: true },
    ]);
    expect(request.features).toEqual([{ featureKey: 'feature.video_call', enabled: true }]);
  });
});
