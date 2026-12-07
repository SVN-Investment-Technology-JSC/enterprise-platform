import type {
  PlanDetail,
  TenantFeatureRow,
  TenantLimitRow,
} from '@enterprise-platform/contracts-tenancy';
import {
  addonDraftToRequest,
  blockingWarning,
  dayToExpiresAt,
  describeAddOn,
  describeLimit,
  emptyAddonDraft,
  expiresAtToDay,
  featureDisableWarning,
  featureDraftFromRow,
  featureDraftToRequest,
  formatDay,
  formatMoney,
  groupResourceRows,
  limitDraftFromRow,
  limitDraftToRequest,
  nextSort,
  planDraftFromDetail,
  planDraftToRequest,
  planKeyFromName,
  samePlanDraft,
  sortRows,
  subscriptionToRequest,
  usageRatio,
  validateAddonDraft,
  validateLimitDraft,
  validatePlanDraft,
  type LimitDraft,
} from './limits-model';

const TODAY = '2026-12-07';

function resourceRow(patch: Partial<TenantLimitRow> & { key?: string; group?: 'people' | 'workspace' } = {}): TenantLimitRow {
  const key = patch.key ?? 'active_users';
  return {
    definition: {
      key,
      label: 'Người dùng đang hoạt động',
      description: '',
      unit: 'người dùng',
      kind: 'count',
      period: 'total',
      group: patch.group ?? 'people',
      moduleKey: null,
      enforced: true,
    },
    effective: {
      resourceKey: key,
      mode: 'limited',
      limitValue: 10,
      enforcement: 'hard',
      source: 'plan',
      addOnValue: 0,
      overageUnitPrice: null,
      expiresAt: null,
    },
    usage: { resourceKey: key, used: 4, overage: 0, state: 'ok', periodKey: null },
    override: null,
    planValue: { mode: 'limited', limitValue: 10, enforcement: 'hard' },
    ...patch,
  } as TenantLimitRow;
}

const baseDraft: LimitDraft = {
  mode: 'limited',
  limitValue: '10',
  enforcement: 'hard',
  overageUnitPrice: '',
  expiresOn: '',
  note: '',
};

describe('định dạng', () => {
  it('hiển thị hạn mức theo chế độ', () => {
    expect(describeLimit({ mode: 'limited', limitValue: 1000 }, 'người dùng')).toBe('1.000 người dùng');
    expect(describeLimit({ mode: 'unlimited', limitValue: null }, 'GB')).toBe('Không giới hạn');
    expect(describeLimit({ mode: 'blocked', limitValue: 0 }, 'GB')).toBe('Chặn');
  });

  it('ghi phần mua thêm chỉ khi có và đang giới hạn', () => {
    expect(describeAddOn({ mode: 'limited', addOnValue: 5 }, 'người dùng')).toBe('gồm +5 người dùng mua thêm');
    expect(describeAddOn({ mode: 'limited', addOnValue: 0 }, 'người dùng')).toBe('');
    expect(describeAddOn({ mode: 'unlimited', addOnValue: 5 }, 'người dùng')).toBe('');
  });

  it('tiền có dấu chấm hàng nghìn và ngày dd/mm/yyyy', () => {
    expect(formatMoney(50000)).toBe('50.000 đ');
    expect(formatMoney(null)).toBe('—');
    expect(formatDay('2026-12-07')).toBe('07/12/2026');
    expect(formatDay(null)).toBe('—');
    expect(formatDay('2026-12-07T23:59:59+07:00')).toBe('07/12/2026');
  });
});

describe('ngày hết hiệu lực', () => {
  it('đổi qua lại giữa ngày và mốc cuối ngày giờ Việt Nam', () => {
    expect(dayToExpiresAt('2026-12-31')).toBe('2026-12-31T23:59:59+07:00');
    expect(expiresAtToDay('2026-12-31T23:59:59+07:00')).toBe('2026-12-31');
    expect(dayToExpiresAt('')).toBeNull();
    expect(dayToExpiresAt('2026-02-30')).toBeNull();
  });
});

describe('mức dùng', () => {
  it('tính tỉ lệ cho thanh, không giới hạn thì null', () => {
    expect(usageRatio(5, { mode: 'limited', limitValue: 10 })).toBe(0.5);
    expect(usageRatio(20, { mode: 'limited', limitValue: 10 })).toBe(1);
    expect(usageRatio(0, { mode: 'blocked', limitValue: 0 })).toBe(1);
    expect(usageRatio(3, { mode: 'unlimited', limitValue: null })).toBeNull();
  });
});

describe('hộp sửa hạn mức', () => {
  it('dựng nháp từ dòng chưa ghi đè: theo gói, mang sẵn giá trị của gói', () => {
    const draft = limitDraftFromRow(resourceRow());
    expect(draft.mode).toBe('inherit');
    expect(draft.limitValue).toBe('10');
  });

  it('dựng nháp từ ghi đè có ngày hết hạn và ghi chú', () => {
    const draft = limitDraftFromRow(
      resourceRow({
        override: {
          mode: 'limited',
          limitValue: 25,
          enforcement: 'soft',
          overageUnitPrice: 50000,
          expiresAt: '2026-12-31T23:59:59+07:00',
          note: 'Thoả thuận tháng 12',
          updatedAt: '2026-12-01T00:00:00Z',
        },
      }),
    );
    expect(draft).toMatchObject({
      mode: 'limited',
      limitValue: '25',
      enforcement: 'soft',
      overageUnitPrice: '50000',
      expiresOn: '2026-12-31',
      note: 'Thoả thuận tháng 12',
    });
  });

  it('kiểm đầu vào', () => {
    expect(validateLimitDraft({ ...baseDraft, limitValue: '' }, TODAY)).toMatch(/Nhập số lượng/);
    expect(validateLimitDraft({ ...baseDraft, limitValue: '1.5' }, TODAY)).toMatch(/số nguyên/);
    expect(validateLimitDraft({ ...baseDraft, limitValue: '-1' }, TODAY)).toMatch(/số nguyên/);
    expect(validateLimitDraft({ ...baseDraft, expiresOn: '2026-12-01' }, TODAY)).toMatch(/từ hôm nay/);
    expect(validateLimitDraft({ ...baseDraft, expiresOn: '2026-13-01' }, TODAY)).toMatch(/không hợp lệ/);
    expect(validateLimitDraft({ ...baseDraft, enforcement: 'soft', overageUnitPrice: 'abc' }, TODAY)).toMatch(/Đơn giá/);
    expect(validateLimitDraft(baseDraft, TODAY)).toBeNull();
    expect(validateLimitDraft({ ...baseDraft, mode: 'unlimited', limitValue: '' }, TODAY)).toBeNull();
    expect(validateLimitDraft({ ...baseDraft, mode: 'inherit', limitValue: '' }, TODAY)).toBeNull();
  });

  it('theo gói thì không có thân PUT (gọi DELETE)', () => {
    expect(limitDraftToRequest({ ...baseDraft, mode: 'inherit' })).toBeNull();
  });

  it('dựng thân PUT theo từng chế độ', () => {
    expect(limitDraftToRequest({ ...baseDraft, expiresOn: '2026-12-31', note: ' gia hạn ' })).toEqual({
      mode: 'limited',
      limitValue: 10,
      enforcement: 'hard',
      overageUnitPrice: null,
      expiresAt: '2026-12-31T23:59:59+07:00',
      note: 'gia hạn',
    });
    expect(limitDraftToRequest({ ...baseDraft, enforcement: 'soft', overageUnitPrice: '50000' })).toMatchObject({
      enforcement: 'soft',
      overageUnitPrice: 50000,
    });
    // Chặn cứng thì không gửi đơn giá dù ô còn giá trị cũ.
    expect(limitDraftToRequest({ ...baseDraft, overageUnitPrice: '50000' })).toMatchObject({ overageUnitPrice: null });
    expect(limitDraftToRequest({ ...baseDraft, mode: 'unlimited' })).toMatchObject({ mode: 'unlimited', limitValue: null });
    expect(limitDraftToRequest({ ...baseDraft, mode: 'blocked' })).toMatchObject({ mode: 'blocked', limitValue: 0 });
  });
});

describe('cảnh báo chặn ngay', () => {
  const row = resourceRow({ usage: { resourceKey: 'active_users', used: 8, overage: 0, state: 'ok', periodKey: null } });

  it('đặt thấp hơn mức đang dùng thì cảnh báo', () => {
    const message = blockingWarning(row, { ...baseDraft, limitValue: '5' });
    expect(message).toContain('Tenant đang dùng 8 người dùng');
    expect(message).toContain('các thao tác tạo mới sẽ bị chặn');
  });

  it('chạm đúng hạn mức cũng cảnh báo, còn dư chỗ thì không', () => {
    expect(blockingWarning(row, { ...baseDraft, limitValue: '8' })).toContain('đã chạm hạn mức');
    expect(blockingWarning(row, { ...baseDraft, limitValue: '9' })).toBeNull();
  });

  it('gói mua thêm được cộng vào trước khi so sánh', () => {
    const withAddon = resourceRow({
      usage: { resourceKey: 'active_users', used: 8, overage: 0, state: 'ok', periodKey: null },
      effective: { ...row.effective, addOnValue: 5 },
    });
    expect(blockingWarning(withAddon, { ...baseDraft, limitValue: '5' })).toBeNull();
    expect(blockingWarning(withAddon, { ...baseDraft, limitValue: '2' })).not.toBeNull();
  });

  it('không giới hạn hoặc cho vượt thì không cảnh báo, chế độ Chặn thì cảnh báo', () => {
    expect(blockingWarning(row, { ...baseDraft, mode: 'unlimited' })).toBeNull();
    expect(blockingWarning(row, { ...baseDraft, limitValue: '1', enforcement: 'soft' })).toBeNull();
    expect(blockingWarning(row, { ...baseDraft, mode: 'blocked' })).toContain('Chặn');
  });

  it('bỏ ghi đè thì tính theo giá trị của gói', () => {
    const lowPlan = resourceRow({
      usage: { resourceKey: 'active_users', used: 8, overage: 0, state: 'ok', periodKey: null },
      planValue: { mode: 'limited', limitValue: 3, enforcement: 'hard' },
    });
    expect(blockingWarning(lowPlan, { ...baseDraft, mode: 'inherit' })).toContain('vượt hạn mức mới');
  });

  it('tắt tính năng đã áp dụng thì cảnh báo', () => {
    const feature = {
      definition: { key: 'feature.video_call', label: 'Gọi video', description: '', group: 'communication', moduleKey: null, enforced: true },
      enabled: true,
      source: 'plan',
      override: null,
      planEnabled: true,
    } as TenantFeatureRow;
    expect(featureDisableWarning(feature, { mode: 'off', expiresOn: '', note: '' })).toContain('Gọi video');
    expect(featureDisableWarning(feature, { mode: 'on', expiresOn: '', note: '' })).toBeNull();
    const notEnforced = { ...feature, definition: { ...feature.definition, enforced: false } } as TenantFeatureRow;
    expect(featureDisableWarning(notEnforced, { mode: 'off', expiresOn: '', note: '' })).toBeNull();
  });
});

describe('tính năng', () => {
  const feature = {
    definition: { key: 'feature.video_call', label: 'Gọi video', description: '', group: 'communication', moduleKey: null, enforced: true },
    enabled: false,
    source: 'override',
    override: { enabled: false, expiresAt: '2026-12-31T23:59:59+07:00', note: 'Tạm khoá' },
    planEnabled: true,
  } as TenantFeatureRow;

  it('đi vòng nháp và thân yêu cầu', () => {
    const draft = featureDraftFromRow(feature);
    expect(draft).toEqual({ mode: 'off', expiresOn: '2026-12-31', note: 'Tạm khoá' });
    expect(featureDraftToRequest(draft)).toEqual({ enabled: false, expiresAt: '2026-12-31T23:59:59+07:00', note: 'Tạm khoá' });
    expect(featureDraftToRequest({ mode: 'inherit', expiresOn: '', note: '' })).toBeNull();
  });
});

describe('gói mua thêm', () => {
  it('kiểm đầu vào', () => {
    const draft = { ...emptyAddonDraft('active_users', TODAY), amount: '5' };
    expect(validateAddonDraft(draft)).toBeNull();
    expect(validateAddonDraft({ ...draft, resourceKey: '' })).toMatch(/Chọn tài nguyên/);
    expect(validateAddonDraft({ ...draft, amount: '0' })).toMatch(/lớn hơn 0/);
    expect(validateAddonDraft({ ...draft, amount: '' })).toMatch(/lớn hơn 0/);
    expect(validateAddonDraft({ ...draft, endsOn: '2026-12-01' })).toMatch(/Ngày kết thúc/);
    expect(validateAddonDraft({ ...draft, unitPrice: '12x' })).toMatch(/Đơn giá/);
  });

  it('dựng thân yêu cầu, đơn giá rỗng là tặng', () => {
    expect(addonDraftToRequest({ ...emptyAddonDraft('active_users', TODAY), amount: '5', unitPrice: '50000', note: 'Đợt 1' })).toEqual({
      resourceKey: 'active_users',
      amount: 5,
      startsOn: TODAY,
      endsOn: null,
      unitPrice: 50000,
      pricePeriod: 'monthly',
      note: 'Đợt 1',
    });
    expect(addonDraftToRequest({ ...emptyAddonDraft('active_users', TODAY), amount: '5' }).unitPrice).toBeNull();
  });
});

describe('gói dịch vụ của tenant', () => {
  it('"Không gói" gửi planKey null', () => {
    expect(subscriptionToRequest('', '')).toEqual({ planKey: null, trialEndsAt: null });
    expect(subscriptionToRequest('goi-khoi-nghiep', '2026-12-31')).toEqual({
      planKey: 'goi-khoi-nghiep',
      trialEndsAt: '2026-12-31T23:59:59+07:00',
    });
  });
});

describe('nhóm và sắp xếp', () => {
  it('gom nhóm theo group đúng thứ tự danh mục', () => {
    const rows = [
      resourceRow({ key: 'projects_total', group: 'workspace' }),
      resourceRow({ key: 'active_users', group: 'people' }),
      resourceRow({ key: 'projects_month', group: 'workspace' }),
    ];
    const groups = groupResourceRows(rows);
    expect(groups.map((group) => group.label)).toEqual(['Người dùng', 'Dự án']);
    expect(groups[1].items.map((row) => row.definition.key)).toEqual(['projects_total', 'projects_month']);
  });

  it('bấm tiêu đề: tăng, giảm, bỏ', () => {
    const asc = nextSort(undefined, 'name');
    expect(asc).toEqual({ key: 'name', direction: 'asc' });
    const desc = nextSort(asc, 'name');
    expect(desc).toEqual({ key: 'name', direction: 'desc' });
    expect(nextSort(desc, 'name')).toBeUndefined();
    expect(nextSort(desc, 'other')).toEqual({ key: 'other', direction: 'asc' });
  });

  it('sắp xếp tiếng Việt, số theo giá trị, ô trống xuống cuối', () => {
    const rows = [
      { name: 'Đồng', n: 2 },
      { name: 'Anh', n: null },
      { name: 'Bình', n: 10 },
    ];
    const byName = sortRows(rows, { key: 'name', direction: 'asc' }, (row, key) => (key === 'name' ? row.name : row.n));
    expect(byName.map((row) => row.name)).toEqual(['Anh', 'Bình', 'Đồng']);
    const byN = sortRows(rows, { key: 'n', direction: 'desc' }, (row, key) => (key === 'name' ? row.name : row.n));
    expect(byN.map((row) => row.name)).toEqual(['Bình', 'Đồng', 'Anh']);
    const byNAsc = sortRows(rows, { key: 'n', direction: 'asc' }, (row, key) => (key === 'name' ? row.name : row.n));
    expect(byNAsc.map((row) => row.name)).toEqual(['Đồng', 'Bình', 'Anh']);
    expect(sortRows(rows, undefined, () => 0)).toEqual(rows);
  });
});

describe('gói dịch vụ (trang /platform/plans)', () => {
  const plan: PlanDetail = {
    id: 'p1',
    key: 'goi-khoi-nghiep',
    name: 'Gói Khởi nghiệp',
    description: 'Dùng miễn phí',
    version: 1,
    status: 'active',
    limits: [
      { resourceKey: 'active_users', mode: 'limited', limitValue: 5, enforcement: 'soft', overageUnitPrice: 50000 },
      { resourceKey: 'storage_gb', mode: 'unlimited', limitValue: null, enforcement: 'hard', overageUnitPrice: null },
    ],
    features: [{ featureKey: 'feature.video_call', enabled: false }],
    tenantCount: 3,
    modules: ['workspace'],
    unlimitedByDefault: false,
  };

  it('mã gói bỏ dấu tiếng Việt', () => {
    expect(planKeyFromName('Gói Khởi nghiệp')).toBe('goi-khoi-nghiep');
    expect(planKeyFromName('  Đại lý  #1 ')).toBe('dai-ly-1');
  });

  it('đi vòng từ chi tiết gói qua nháp ra thân yêu cầu', () => {
    const draft = planDraftFromDetail(plan);
    expect(samePlanDraft(draft, planDraftFromDetail(plan))).toBe(true);
    const request = planDraftToRequest(draft);
    expect(request.name).toBe('Gói Khởi nghiệp');
    expect(request.limits).toEqual([
      { resourceKey: 'active_users', mode: 'limited', limitValue: 5, enforcement: 'soft', overageUnitPrice: 50000 },
      { resourceKey: 'storage_gb', mode: 'unlimited', limitValue: null, enforcement: 'hard', overageUnitPrice: null },
    ]);
    expect(request.features).toEqual([{ featureKey: 'feature.video_call', enabled: false }]);
    expect(request).not.toHaveProperty('key');
    expect(planDraftToRequest(draft, 'goi-moi')).toHaveProperty('key', 'goi-moi');
  });

  it('mục chọn "Mặc định" không đi vào thân yêu cầu', () => {
    const draft = planDraftFromDetail(plan);
    const next = {
      ...draft,
      limits: { ...draft.limits, active_users: { ...draft.limits['active_users'], mode: 'unset' as const } },
      features: { ...draft.features, 'feature.video_call': 'unset' as const },
    };
    const request = planDraftToRequest(next);
    expect(request.limits.map((item) => item.resourceKey)).toEqual(['storage_gb']);
    expect(request.features).toEqual([]);
    expect(samePlanDraft(draft, next)).toBe(false);
  });

  it('kiểm đầu vào của gói', () => {
    const draft = planDraftFromDetail(plan);
    expect(validatePlanDraft(draft)).toBeNull();
    expect(validatePlanDraft({ ...draft, name: '  ' })).toMatch(/Nhập tên gói/);
    expect(
      validatePlanDraft({ ...draft, limits: { ...draft.limits, active_users: { ...draft.limits['active_users'], limitValue: '' } } }),
    ).toMatch(/Nhập số lượng/);
  });
});
