import type { EffectiveLimit } from '@enterprise-platform/contracts-tenancy';
import { estimateBilling, evaluateLimitCheck, withCustomMessage } from './tenant-limit-check';
import type { AddonDetailRow } from './tenant-limits';

const limit = (patch: Partial<EffectiveLimit> = {}): EffectiveLimit => ({
  resourceKey: 'active_users',
  mode: 'limited',
  limitValue: 10,
  enforcement: 'hard',
  source: 'plan',
  addOnValue: 0,
  overageUnitPrice: null,
  expiresAt: null,
  ...patch,
});

describe('evaluateLimitCheck', () => {
  it('không giới hạn: luôn cho', () => {
    expect(evaluateLimitCheck(limit({ mode: 'unlimited', limitValue: null }), 9999, 5)).toMatchObject({ allowed: true, overageAfter: 0 });
  });

  it('chặn cứng khi used + adding vượt hạn mức; vừa khít thì cho', () => {
    expect(evaluateLimitCheck(limit(), 9, 1)).toMatchObject({ allowed: true, overageAfter: 0, used: 9, adding: 1 });
    const refused = evaluateLimitCheck(limit(), 10, 1);
    expect(refused).toMatchObject({ allowed: false, code: 'TENANT_LIMIT_EXCEEDED', overageAfter: 1 });
    expect(refused.message).toContain('10/10');
  });

  it('thêm nhiều đơn vị một lúc: tính cả adding', () => {
    expect(evaluateLimitCheck(limit(), 8, 3)).toMatchObject({ allowed: false, overageAfter: 1 });
    expect(evaluateLimitCheck(limit(), 8, 2)).toMatchObject({ allowed: true });
  });

  it('chế độ mềm: vẫn cho và ghi nhận phần vượt', () => {
    expect(evaluateLimitCheck(limit({ enforcement: 'soft' }), 12, 1)).toMatchObject({ allowed: true, overageAfter: 3 });
    expect(evaluateLimitCheck(limit({ enforcement: 'soft' }), 3, 1)).toMatchObject({ allowed: true, overageAfter: 0 });
  });

  it('chặn (0): từ chối mọi lần thêm, kể cả chế độ mềm; adding = 0 thì cho', () => {
    const blocked = limit({ mode: 'blocked', limitValue: 0, enforcement: 'soft' });
    const refused = evaluateLimitCheck(blocked, 0, 1);
    expect(refused).toMatchObject({ allowed: false, code: 'TENANT_LIMIT_EXCEEDED' });
    expect(refused.message).toContain('không bao gồm');
    expect(evaluateLimitCheck(blocked, 0, 0)).toMatchObject({ allowed: true });
  });

  it('hạn mức giới hạn bằng 0: chặn cứng ngay lần đầu', () => {
    expect(evaluateLimitCheck(limit({ limitValue: 0 }), 0, 1)).toMatchObject({ allowed: false });
  });

  it('hết dùng thử + block_create: chặn cả tài nguyên không giới hạn bằng mã TENANT_TRIAL_EXPIRED', () => {
    const refused = evaluateLimitCheck(limit({ mode: 'unlimited', limitValue: null }), 0, 1, { trialBlocked: true });
    expect(refused).toMatchObject({ allowed: false, code: 'TENANT_TRIAL_EXPIRED' });
    expect(refused.message).toContain('hết hạn');
    expect(evaluateLimitCheck(limit({ mode: 'unlimited', limitValue: null }), 0, 0, { trialBlocked: true })).toMatchObject({ allowed: true });
  });

  it('nối thông báo riêng của tenant vào thông báo chặn', () => {
    const refused = evaluateLimitCheck(limit(), 10, 1, { customMessage: '  Liên hệ chị Lan 0900.  ' });
    expect(refused.message?.endsWith(' Liên hệ chị Lan 0900.')).toBe(true);
    expect(withCustomMessage('A', null)).toBe('A');
    expect(withCustomMessage('A', '   ')).toBe('A');
  });
});

describe('estimateBilling', () => {
  const now = new Date('2026-12-07T03:00:00.000Z');
  const addon = (patch: Partial<AddonDetailRow>): AddonDetailRow => ({
    id: 'a',
    resource_key: 'active_users',
    amount: 5,
    starts_on: '2026-11-01',
    ends_on: null,
    unit_price: 50000,
    price_period: 'monthly',
    note: null,
    created_at: '2026-11-01T00:00:00.000Z',
    ...patch,
  });
  const used = new Map<string, number>();

  it('gói mua thêm theo tháng tính khi còn hiệu lực trong tháng; hết hạn trước tháng thì không', () => {
    const estimate = estimateBilling({
      now,
      limits: [],
      usedByResource: used,
      addons: [addon({}), addon({ id: 'b', ends_on: '2026-11-30' }), addon({ id: 'c', starts_on: '2027-01-01' }), addon({ id: 'd', ends_on: '2026-12-01', amount: 2 })],
    });
    expect(estimate).toMatchObject({ periodKey: '2026-12', currency: 'VND', addonTotal: 350000, overageTotal: 0, total: 350000 });
    expect(estimate.lines.map((line) => line.quantity)).toEqual([5, 2]);
  });

  it('gói mua thêm một lần chỉ tính ở tháng bắt đầu; tặng (không đơn giá) thì bỏ qua', () => {
    const lines = (starts_on: string) =>
      estimateBilling({ now, limits: [], usedByResource: used, addons: [addon({ price_period: 'once', starts_on, unit_price: 1000, amount: 3 })] }).total;
    expect(lines('2026-12-05')).toBe(3000);
    expect(lines('2026-11-30')).toBe(0);
    expect(estimateBilling({ now, limits: [], usedByResource: used, addons: [addon({ unit_price: null })] }).total).toBe(0);
  });

  it('phần vượt chế độ mềm có đơn giá thì tính tiền; cứng hoặc không đơn giá thì không', () => {
    const base: EffectiveLimit = { resourceKey: 'projects_total', mode: 'limited', limitValue: 5, enforcement: 'soft', source: 'plan', addOnValue: 0, overageUnitPrice: 200000, expiresAt: null };
    const estimate = estimateBilling({
      now,
      addons: [],
      usedByResource: new Map([['projects_total', 8], ['active_users', 99], ['storage_gb', 99]]),
      limits: [
        base,
        { ...base, resourceKey: 'active_users', enforcement: 'hard', overageUnitPrice: null },
        { ...base, resourceKey: 'storage_gb', overageUnitPrice: null },
      ],
    });
    expect(estimate.overageTotal).toBe(600000);
    expect(estimate.lines).toEqual([{ kind: 'overage', resourceKey: 'projects_total', quantity: 3, unitPrice: 200000, amount: 600000, note: null }]);
  });

  it('chưa vượt thì không có dòng phí', () => {
    const limitRow: EffectiveLimit = { resourceKey: 'projects_total', mode: 'limited', limitValue: 5, enforcement: 'soft', source: 'plan', addOnValue: 0, overageUnitPrice: 100, expiresAt: null };
    expect(estimateBilling({ now, addons: [], limits: [limitRow], usedByResource: new Map([['projects_total', 5]]) }).lines).toEqual([]);
  });
});
