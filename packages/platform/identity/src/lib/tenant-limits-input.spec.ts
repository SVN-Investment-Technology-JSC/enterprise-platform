import { BadRequestException } from '@nestjs/common';
import {
  parseAddon,
  parseAssign,
  parseClonePlan,
  parseDefaults,
  parseFeatureOverride,
  parseLimitOverride,
  parsePlan,
  parseSubscription,
  parseSupportContact,
  parseTenantSettings,
  requireFeatureKey,
  requireResourceKey,
} from './tenant-limits-input';

const NOW = new Date('2026-12-07T03:00:00.000Z');
const bad = (run: () => unknown, message?: RegExp) => {
  expect(run).toThrow(BadRequestException);
  if (message) expect(run).toThrow(message);
};

describe('khoá danh mục', () => {
  it('chỉ nhận khoá có trong danh mục', () => {
    expect(requireResourceKey('active_users')).toBe('active_users');
    expect(requireFeatureKey('feature.video_call')).toBe('feature.video_call');
    bad(() => requireResourceKey('hack'), /danh mục/);
    bad(() => requireResourceKey(undefined));
    bad(() => requireFeatureKey('feature.hack'));
  });
});

describe('parseLimitOverride', () => {
  it('limited bắt buộc số nguyên >= 0', () => {
    expect(parseLimitOverride({ mode: 'limited', limitValue: 0 }, NOW)).toMatchObject({ mode: 'limited', limitValue: 0, enforcement: 'hard', overageUnitPrice: null, expiresAt: null, note: null });
    bad(() => parseLimitOverride({ mode: 'limited' }, NOW), /số nguyên/);
    bad(() => parseLimitOverride({ mode: 'limited', limitValue: -1 }, NOW));
    bad(() => parseLimitOverride({ mode: 'limited', limitValue: 1.5 }, NOW));
    bad(() => parseLimitOverride({ mode: 'limited', limitValue: '5' }, NOW));
    bad(() => parseLimitOverride({ mode: 'limited', limitValue: 3_000_000_000 }, NOW));
  });

  it('unlimited và blocked bỏ qua con số và lưu 0', () => {
    expect(parseLimitOverride({ mode: 'unlimited', limitValue: -9 }, NOW).limitValue).toBe(0);
    expect(parseLimitOverride({ mode: 'blocked' }, NOW).limitValue).toBe(0);
    bad(() => parseLimitOverride({ mode: 'weird' }, NOW));
    bad(() => parseLimitOverride(null, NOW));
    bad(() => parseLimitOverride([], NOW));
  });

  it('đơn giá >= 0, cách xử lý hard|soft, ghi chú cắt khoảng trắng', () => {
    expect(parseLimitOverride({ mode: 'limited', limitValue: 1, enforcement: 'soft', overageUnitPrice: 1234.567, note: '  ghi chú ' }, NOW)).toMatchObject({ enforcement: 'soft', overageUnitPrice: 1234.57, note: 'ghi chú' });
    bad(() => parseLimitOverride({ mode: 'limited', limitValue: 1, overageUnitPrice: -1 }, NOW));
    bad(() => parseLimitOverride({ mode: 'limited', limitValue: 1, overageUnitPrice: Number.NaN }, NOW));
    bad(() => parseLimitOverride({ mode: 'limited', limitValue: 1, enforcement: 'x' }, NOW));
    bad(() => parseLimitOverride({ mode: 'limited', limitValue: 1, note: 'x'.repeat(501) }, NOW));
  });

  it('ngày hết hạn hợp lệ và ở tương lai; YYYY-MM-DD hết ngày đó giờ Việt Nam', () => {
    expect(parseLimitOverride({ mode: 'unlimited', expiresAt: '2026-12-31' }, NOW).expiresAt).toBe('2026-12-31T16:59:59.999Z');
    expect(parseLimitOverride({ mode: 'unlimited', expiresAt: '2027-01-01T00:00:00Z' }, NOW).expiresAt).toBe('2027-01-01T00:00:00.000Z');
    expect(parseLimitOverride({ mode: 'unlimited', expiresAt: null }, NOW).expiresAt).toBeNull();
    bad(() => parseLimitOverride({ mode: 'unlimited', expiresAt: 'không phải ngày' }, NOW), /không hợp lệ/);
    bad(() => parseLimitOverride({ mode: 'unlimited', expiresAt: '2026-12-01' }, NOW), /tương lai/);
  });
});

describe('parseFeatureOverride', () => {
  it('enabled phải là boolean', () => {
    expect(parseFeatureOverride({ enabled: false, note: 'x' }, NOW)).toEqual({ enabled: false, expiresAt: null, note: 'x' });
    bad(() => parseFeatureOverride({ enabled: 'false' }, NOW));
    bad(() => parseFeatureOverride({}, NOW));
  });
});

describe('parseAddon', () => {
  it('mặc định bắt đầu hôm nay (giờ Việt Nam), tính theo tháng, không đơn giá', () => {
    expect(parseAddon({ resourceKey: 'active_users', amount: 5 }, NOW)).toEqual({
      resourceKey: 'active_users', amount: 5, startsOn: '2026-12-07', endsOn: null, unitPrice: null, pricePeriod: 'monthly', note: null,
    });
  });

  it('kiểm tra số lượng, ngày, đơn giá, kỳ giá, khoá', () => {
    bad(() => parseAddon({ resourceKey: 'active_users', amount: 0 }, NOW));
    bad(() => parseAddon({ resourceKey: 'active_users', amount: 1.2 }, NOW));
    bad(() => parseAddon({ resourceKey: 'nope', amount: 1 }, NOW));
    bad(() => parseAddon({ resourceKey: 'active_users', amount: 1, startsOn: '2026-02-30' }, NOW));
    bad(() => parseAddon({ resourceKey: 'active_users', amount: 1, startsOn: '2026-12-10', endsOn: '2026-12-09' }, NOW), /Ngày kết thúc/);
    bad(() => parseAddon({ resourceKey: 'active_users', amount: 1, unitPrice: -5 }, NOW));
    bad(() => parseAddon({ resourceKey: 'active_users', amount: 1, pricePeriod: 'yearly' }, NOW));
    expect(parseAddon({ resourceKey: 'active_users', amount: 1, pricePeriod: 'once', unitPrice: 0 }, NOW).pricePeriod).toBe('once');
  });
});

describe('parseSubscription', () => {
  it('planKey null để bỏ gói; enableModules mặc định false', () => {
    expect(parseSubscription({ planKey: null }, NOW)).toEqual({ planKey: null, trialEndsAt: null, enableModules: false });
    expect(parseSubscription({ planKey: 'startup', trialEndsAt: '2027-01-01', enableModules: true }, NOW)).toMatchObject({ planKey: 'startup', enableModules: true });
    bad(() => parseSubscription({ planKey: 'Bad Key!' }, NOW));
    bad(() => parseSubscription({ planKey: 'startup', enableModules: 'yes' }, NOW));
    bad(() => parseSubscription({ planKey: 'startup', trialEndsAt: '2020-01-01' }, NOW));
  });
});

describe('parsePlan', () => {
  const ok = { key: 'startup', name: ' Startup ', limits: [{ resourceKey: 'active_users', mode: 'limited', limitValue: 5 }, { resourceKey: 'storage_gb', mode: 'unlimited' }], features: [{ featureKey: 'feature.video_call', enabled: false }] };

  it('chuẩn hoá gói hợp lệ', () => {
    const plan = parsePlan(ok);
    expect(plan).toMatchObject({ key: 'startup', name: 'Startup', status: 'active', description: null });
    expect(plan.limits[1]).toMatchObject({ mode: 'unlimited', limitValue: 0 });
    expect(plan).not.toHaveProperty('modules');
    expect(plan).not.toHaveProperty('unlimitedByDefault');
  });

  it('phân hệ và cờ không giới hạn mặc định', () => {
    expect(parsePlan({ ...ok, modules: ['hrm', 'workspace', 'hrm'], unlimitedByDefault: true })).toMatchObject({ modules: ['hrm', 'workspace'], unlimitedByDefault: true });
    bad(() => parsePlan({ ...ok, modules: 'hrm' }));
    bad(() => parsePlan({ ...ok, modules: ['HRM!'] }));
    bad(() => parsePlan({ ...ok, unlimitedByDefault: 'x' }));
  });

  it('từ chối trùng khoá, khoá lạ, thiếu tên, mã sai', () => {
    bad(() => parsePlan({ ...ok, limits: [...ok.limits, ok.limits[0]] }), /hai lần/);
    bad(() => parsePlan({ ...ok, limits: [{ resourceKey: 'nope', mode: 'limited', limitValue: 1 }] }));
    bad(() => parsePlan({ ...ok, features: [{ featureKey: 'nope', enabled: true }] }));
    bad(() => parsePlan({ ...ok, features: [{ featureKey: 'feature.video_call', enabled: 'x' }] }));
    bad(() => parsePlan({ ...ok, name: '   ' }));
    bad(() => parsePlan({ ...ok, key: 'A' }));
    bad(() => parsePlan({ ...ok, status: 'deleted' }));
    bad(() => parsePlan({ ...ok, limits: 'x' }));
  });
});

describe('thông tin liên hệ', () => {
  it('chuỗi rỗng hoặc vắng = null; cắt khoảng trắng', () => {
    expect(parseSupportContact({ phone: '  ', email: '', displayName: ' An ' })).toEqual({
      displayName: 'An', phone: null, email: null, zalo: null, website: null, workingHours: null, message: null,
    });
  });

  it('kiểm tra điện thoại, email, website', () => {
    expect(parseSupportContact({ phone: '+84 90-123.4567', email: 'a@b.vn', website: 'https://x.vn/lien-he' })).toMatchObject({ phone: '+84 90-123.4567', email: 'a@b.vn' });
    bad(() => parseSupportContact({ phone: '09ab' }), /Số điện thoại/);
    bad(() => parseSupportContact({ phone: '123' }));
    bad(() => parseSupportContact({ phone: '1'.repeat(41) }));
    bad(() => parseSupportContact({ email: 'khong-hop-le' }), /Email/);
    bad(() => parseSupportContact({ website: 'ftp://x.vn' }), /http/);
    bad(() => parseSupportContact({ website: 'javascript:alert(1)' }));
    bad(() => parseSupportContact({ message: 'x'.repeat(1001) }));
    bad(() => parseSupportContact({ displayName: 5 }));
  });
});

describe('cấu hình theo tenant và mặc định hệ thống', () => {
  it('trường vắng = giữ nguyên, null = theo hệ thống', () => {
    expect(parseTenantSettings({})).toEqual({});
    expect(parseTenantSettings({ warnPercent: null, onTrialExpired: 'block_create', fallbackPlanKey: 'free', customLimitMessage: ' A ' })).toEqual({
      warnPercent: null, onTrialExpired: 'block_create', fallbackPlanKey: 'free', customLimitMessage: 'A',
    });
    bad(() => parseTenantSettings({ warnPercent: 0 }));
    bad(() => parseTenantSettings({ warnPercent: 101 }));
    bad(() => parseTenantSettings({ warnPercent: 50.5 }));
    bad(() => parseTenantSettings({ onTrialExpired: 'explode' }));
    bad(() => parseTenantSettings({ fallbackPlanKey: 'Bad Key' }));
    bad(() => parseTenantSettings({ customLimitMessage: 'x'.repeat(501) }));
  });

  it('mặc định hệ thống: từng phần, reset, từ chối trùng và khoá lạ', () => {
    const parsed = parseDefaults({
      resources: [{ resourceKey: 'active_users', mode: 'limited', limitValue: 3, enforcement: 'soft', overageUnitPrice: 10 }, { resourceKey: 'storage_gb', reset: true }],
      features: [{ featureKey: 'feature.video_call', enabled: false }, { featureKey: 'feature.meeting_link', reset: true }],
      settings: { warnPercent: 70, onTrialExpired: 'fallback_plan', fallbackPlanKey: null },
    });
    expect(parsed.resources[0]).toMatchObject({ reset: false, limitValue: 3 });
    expect(parsed.resources[1]).toEqual({ resourceKey: 'storage_gb', reset: true });
    expect(parsed.features[1]).toEqual({ featureKey: 'feature.meeting_link', reset: true });
    expect(parsed.settings).toEqual({ warnPercent: 70, onTrialExpired: 'fallback_plan', fallbackPlanKey: null });
    expect(parseDefaults({})).toEqual({ resources: [], features: [], settings: {} });
    bad(() => parseDefaults({ resources: [{ resourceKey: 'active_users', mode: 'limited' }] }));
    bad(() => parseDefaults({ resources: [{ resourceKey: 'x', reset: true }] }));
    bad(() => parseDefaults({ resources: [{ resourceKey: 'active_users', reset: true }, { resourceKey: 'active_users', reset: true }] }));
    bad(() => parseDefaults({ features: [{ featureKey: 'feature.video_call' }] }));
    bad(() => parseDefaults({ settings: { warnPercent: 'a' } }));
  });
});

describe('nhân bản và gán gói', () => {
  it('nhân bản cần mã mới hợp lệ', () => {
    expect(parseClonePlan({ key: 'copy', name: ' Bản sao ' })).toEqual({ key: 'copy', name: 'Bản sao' });
    expect(parseClonePlan({ key: 'copy' }).name).toBeNull();
    bad(() => parseClonePlan({}));
    bad(() => parseClonePlan({ key: 'ok', name: '' }));
  });

  it('gán hàng loạt: khử trùng lặp, giới hạn 200, bắt buộc danh sách', () => {
    expect(parseAssign({ tenantIds: ['a', 'a', 'b'], enableModules: true }, NOW)).toEqual({ tenantIds: ['a', 'b'], trialEndsAt: null, enableModules: true });
    bad(() => parseAssign({ tenantIds: [] }, NOW));
    bad(() => parseAssign({}, NOW));
    bad(() => parseAssign({ tenantIds: [1] }, NOW));
    bad(() => parseAssign({ tenantIds: Array.from({ length: 201 }, (_, i) => `t${i}`) }, NOW));
  });
});
