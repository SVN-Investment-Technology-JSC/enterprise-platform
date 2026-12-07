import type { TenantOwnLimitsView } from '@enterprise-platform/contracts-tenancy';
import {
  alertSummary,
  formatAmount,
  isFeatureVisible,
  isResourceVisible,
  planAlerts,
  planBannerItems,
  TRIAL_EXPIRED_NOTICE,
  resourceTone,
  sortRows,
  toResourceRow,
  toResourceRows,
  trialDaysLeft,
  trialText,
  usagePercent,
  visibleFeatures,
} from './plan-limits-model';

type Res = TenantOwnLimitsView['resources'][number];

function res(partial: Partial<Res> & Pick<Res, 'resourceKey'>): Res {
  return {
    label: partial.resourceKey,
    unit: 'người dùng',
    period: 'total',
    mode: 'limited',
    limitValue: 10,
    used: 0,
    state: 'ok',
    enforcement: 'hard',
    ...partial,
  };
}

describe('usagePercent và resourceTone', () => {
  it('tính phần trăm, kẹp 0..100, làm tròn', () => {
    expect(usagePercent({ mode: 'limited', limitValue: 10, used: 3 })).toBe(30);
    expect(usagePercent({ mode: 'limited', limitValue: 3, used: 1 })).toBe(33);
    expect(usagePercent({ mode: 'limited', limitValue: 10, used: 25 })).toBe(100);
  });

  it('không giới hạn thì không có phần trăm; chặn thì 100', () => {
    expect(usagePercent({ mode: 'unlimited', limitValue: null, used: 50 })).toBeNull();
    expect(usagePercent({ mode: 'blocked', limitValue: 0, used: 0 })).toBe(100);
    expect(usagePercent({ mode: 'limited', limitValue: 0, used: 0 })).toBe(100);
  });

  it('trạng thái: xanh dưới 80%, vàng từ 80%, đỏ khi hết', () => {
    expect(resourceTone({ mode: 'limited', limitValue: 10, used: 7 })).toBe('ok');
    expect(resourceTone({ mode: 'limited', limitValue: 10, used: 8 })).toBe('warning');
    expect(resourceTone({ mode: 'limited', limitValue: 10, used: 10 })).toBe('exceeded');
    expect(resourceTone({ mode: 'limited', limitValue: 10, used: 12 })).toBe('exceeded');
    expect(resourceTone({ mode: 'unlimited', limitValue: null, used: 99 })).toBe('unlimited');
    expect(resourceTone({ mode: 'blocked', limitValue: 0, used: 0 })).toBe('exceeded');
  });
});

describe('ẩn dòng chưa áp dụng', () => {
  it('ẩn tài nguyên chưa áp dụng khi không giới hạn, hiện khi đã đặt hạn mức hoặc chặn', () => {
    expect(isResourceVisible({ resourceKey: 'customers_total', mode: 'unlimited' })).toBe(false);
    expect(isResourceVisible({ resourceKey: 'customers_total', mode: 'limited' })).toBe(true);
    expect(isResourceVisible({ resourceKey: 'ai_requests_month', mode: 'blocked' })).toBe(true);
  });

  it('tài nguyên đã áp dụng luôn hiện, kể cả không giới hạn; khoá lạ thì hiện', () => {
    expect(isResourceVisible({ resourceKey: 'active_users', mode: 'unlimited' })).toBe(true);
    expect(isResourceVisible({ resourceKey: 'khoa_la', mode: 'unlimited' })).toBe(true);
  });

  it('tính năng chưa áp dụng bị ẩn', () => {
    expect(isFeatureVisible({ featureKey: 'feature.video_call' })).toBe(true);
    expect(isFeatureVisible({ featureKey: 'feature.api_access' })).toBe(false);
    expect(
      visibleFeatures({
        features: [
          { featureKey: 'feature.video_call', label: 'Gọi', enabled: true },
          { featureKey: 'feature.api_access', label: 'API', enabled: false },
        ],
      }).map((feature) => feature.featureKey),
    ).toEqual(['feature.video_call']);
  });
});

describe('toResourceRow', () => {
  it('dòng giới hạn: chữ dùng/hạn mức và nhãn theo tháng', () => {
    const row = toResourceRow(res({ resourceKey: 'projects_month', period: 'monthly', limitValue: 20, used: 17 }));
    expect(row).toMatchObject({ monthly: true, tone: 'warning', percent: 85, usedText: '17', limitText: '20' });
  });

  it('không giới hạn: chữ "Không giới hạn", không phần trăm', () => {
    const row = toResourceRow(res({ resourceKey: 'active_users', mode: 'unlimited', limitValue: null, used: 4 }));
    expect(row).toMatchObject({ tone: 'unlimited', percent: null, limitText: 'Không giới hạn', limitValue: null });
  });

  it('chặn: hiện "Không được dùng"', () => {
    const row = toResourceRow(res({ resourceKey: 'active_users', mode: 'blocked', limitValue: 0 }));
    expect(row).toMatchObject({ tone: 'exceeded', percent: 100, limitText: 'Không được dùng' });
  });

  it('định dạng số kiểu Việt Nam', () => {
    expect(formatAmount(1234.5)).toBe('1.234,5');
  });
});

describe('cảnh báo', () => {
  const view = {
    resources: [
      res({ resourceKey: 'active_users', label: 'Người dùng', limitValue: 10, used: 9 }),
      res({ resourceKey: 'procedure_definitions', label: 'Quy trình', limitValue: 10, used: 2 }),
      res({ resourceKey: 'projects_month', label: 'Dự án mới', period: 'monthly', limitValue: 5, used: 5, unit: 'dự án' }),
      res({ resourceKey: 'customers_total', label: 'Khách hàng', mode: 'unlimited', limitValue: null, used: 100 }),
    ],
  };

  it('chỉ lấy dòng từ 80% hoặc đã hết, bỏ dòng ẩn', () => {
    expect(planAlerts(view).map((row) => row.key)).toEqual(['active_users', 'projects_month']);
  });

  it('tóm tắt: nặng khi có dòng đã hết', () => {
    const summary = alertSummary(planAlerts(view));
    expect(summary?.severe).toBe(true);
    expect(summary?.text).toContain('Đã hết hạn mức');
    expect(summary?.text).toContain('Người dùng: 9/10');
    expect(summary?.text).toContain('Dự án mới: 5/5 (tháng này)');
  });

  it('chỉ sắp hết thì không nặng; không có gì thì null; nhiều thì gộp', () => {
    const warn = alertSummary(planAlerts({ resources: [view.resources[0]] }));
    expect(warn?.severe).toBe(false);
    expect(warn?.text).toContain('Sắp hết hạn mức');
    expect(alertSummary([])).toBeNull();
    const many = Array.from({ length: 5 }, (_, i) => res({ resourceKey: `x${i}`, limitValue: 10, used: 9 }));
    expect(alertSummary(toResourceRows({ resources: many }))?.text).toContain('còn 2 mục khác');
  });
});

describe('dùng thử', () => {
  const now = new Date('2026-12-07T05:00:00Z');
  it('đếm ngày còn lại, làm tròn lên', () => {
    expect(trialDaysLeft('2026-12-17T05:00:00Z', now)).toBe(10);
    expect(trialDaysLeft('2026-12-07T06:00:00Z', now)).toBe(1);
    expect(trialText('2026-12-17T05:00:00Z', now)).toBe('Dùng thử còn 10 ngày');
  });
  it('hết hạn, không có, sai định dạng', () => {
    expect(trialDaysLeft('2026-12-01T00:00:00Z', now)).toBe(0);
    expect(trialText('2026-12-01T00:00:00Z', now)).toBe('Đã hết hạn dùng thử');
    expect(trialDaysLeft(null, now)).toBeNull();
    expect(trialText(null, now)).toBeNull();
    expect(trialDaysLeft('khong-phai-ngay', now)).toBeNull();
  });
});

describe('sortRows', () => {
  const rows = toResourceRows({
    resources: [
      res({ resourceKey: 'active_users', label: 'Người dùng', limitValue: 10, used: 5 }),
      res({ resourceKey: 'procedure_definitions', label: 'Quy trình', limitValue: 10, used: 9 }),
      res({ resourceKey: 'projects_total', label: 'Dự án', mode: 'unlimited', limitValue: null, used: 1 }),
    ],
  });
  it('theo mức dùng giảm dần: không giới hạn lên đầu (coi như vô cực)', () => {
    expect(sortRows(rows, 'percent', 'desc').map((row) => row.key)).toEqual(['projects_total', 'procedure_definitions', 'active_users']);
    expect(sortRows(rows, 'percent', 'asc').map((row) => row.key)).toEqual(['active_users', 'procedure_definitions', 'projects_total']);
  });
  it('theo tên tiếng Việt và theo số đã dùng', () => {
    expect(sortRows(rows, 'label', 'asc').map((row) => row.label)).toEqual(['Dự án', 'Người dùng', 'Quy trình']);
    expect(sortRows(rows, 'used', 'desc').map((row) => row.used)).toEqual([9, 5, 1]);
  });
});

describe('planBannerItems', () => {
  const nearLimit = [res({ resourceKey: 'active_users', label: 'Người dùng', limitValue: 10, used: 9 })];

  it('hết dùng thử: có dải nặng, kèm dải hạn mức nếu có', () => {
    const items = planBannerItems({ subscriptionState: 'trial_expired', resources: nearLimit });
    expect(items.map((item) => item.id)).toEqual(['trial_expired', 'limits']);
    expect(items[0]).toMatchObject({ severe: true, text: TRIAL_EXPIRED_NOTICE });
    expect(items[1].severe).toBe(false);
  });

  it('đang dùng thử hoặc gói chính thức và dưới 80%: không có dải nào', () => {
    expect(planBannerItems({ subscriptionState: 'trial', resources: [] })).toEqual([]);
    expect(planBannerItems({ subscriptionState: 'active', resources: [res({ resourceKey: 'active_users', used: 1 })] })).toEqual([]);
  });

  it('hết dùng thử không nói là bị chặn', () => {
    expect(TRIAL_EXPIRED_NOTICE).toContain('vẫn dùng được bình thường');
  });
});

describe('trialText ưu tiên số ngày của máy chủ', () => {
  it('dùng daysLeft khi có', () => {
    expect(trialText('2026-12-17T05:00:00Z', new Date('2026-12-07T05:00:00Z'), 3)).toBe('Dùng thử còn 3 ngày');
    expect(trialText(null, new Date(), 0)).toBe('Đã hết hạn dùng thử');
  });
});
