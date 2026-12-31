import type { ProcedureInstance } from '@enterprise-platform/contracts-procedure-engine';
import type { ProcedureActor } from './procedure-authorization.js';
import { isEngagedInInstance, redactSensitiveForActor } from './procedure-sensitive.js';

const base: ProcedureActor = {
  tenantId: 't',
  userId: 'xem',
  membershipId: 'm',
  displayName: 'Người xem',
  canDesign: false,
  canPublish: false,
  canCreateInstances: false,
  isOverride: false,
  organizationUnitIds: [],
  positionIds: [],
};

function instance(overrides: Partial<ProcedureInstance> = {}): ProcedureInstance {
  return {
    id: 'i1',
    code: 'PR-1',
    title: 'Đề nghị chi',
    definitionId: 'd',
    definitionCode: 'D',
    definitionName: 'Đề nghị chi',
    definitionVersion: 1,
    status: 'running',
    initiatedBy: 'nguoi-tao',
    startedAt: '2026-12-01T00:00:00.000Z',
    activity: [],
    attributeValues: {
      'process:so_tien': {
        value: { type: 'money', value: 5_000_000 },
        enteredBy: 'nguoi-tao',
        enteredAt: '2026-12-01T00:00:00.000Z',
      },
      'process:ly_do': {
        value: { type: 'text', value: 'Mua vật tư' },
        enteredBy: 'nguoi-tao',
        enteredAt: '2026-12-01T00:00:00.000Z',
      },
    },
    steps: [
      {
        id: 's1',
        definitionStepId: 'ds1',
        key: 'KT',
        order: 1,
        name: 'Kế toán',
        status: 'active',
        currentRoleStage: 'R',
        assignments: [
          { id: 'a1', role: 'R', subjectType: 'user', subjectId: 'ke-toan' },
          { id: 'a2', role: 'I', subjectType: 'user', subjectId: 'theo-doi' },
        ],
        financeVoucher: {
          activation: 1,
          state: 'linked',
          requestedAt: '2026-12-01T00:00:00.000Z',
          amount: 5_000_000,
        },
      },
    ],
    ...overrides,
  };
}

describe('redactSensitiveForActor', () => {
  it('thiếu read_sensitive và không tham gia: che số tiền, giữ trường khác', () => {
    const result = redactSensitiveForActor(instance(), { ...base, canReadSensitive: false, canReadAllInstances: true });
    expect(result.attributeValues).not.toHaveProperty(['process:so_tien']);
    expect(result.attributeValues?.['process:ly_do']?.value).toEqual({ type: 'text', value: 'Mua vật tư' });
    expect(result.steps[0]?.financeVoucher).not.toHaveProperty('amount');
    expect(result.steps[0]?.financeVoucher?.state).toBe('linked');
    expect(result.sensitiveRedacted).toBe(true);
  });

  it('quản trị can thiệp (override) thiếu read_sensitive vẫn bị che', () => {
    const result = redactSensitiveForActor(instance(), { ...base, canReadSensitive: false, isOverride: true });
    expect(result.sensitiveRedacted).toBe(true);
  });

  it('không che khi có quyền hoặc cờ vắng (lời gọi nội bộ, test cũ)', () => {
    const original = instance();
    expect(redactSensitiveForActor(original, { ...base, canReadSensitive: true })).toBe(original);
    expect(redactSensitiveForActor(original, base)).toBe(original);
  });

  it('người khởi tạo, người giữ vai R, người nộp hộ vẫn thấy số tiền dù thiếu quyền', () => {
    const original = instance({ createdOnBehalfBy: { userId: 'nop-ho', name: 'Nộp hộ' } });
    for (const userId of ['nguoi-tao', 'ke-toan', 'nop-ho']) {
      const actor = { ...base, userId, canReadSensitive: false };
      expect(isEngagedInInstance(original, actor)).toBe(true);
      expect(redactSensitiveForActor(original, actor)).toBe(original);
    }
  });

  it('người chỉ theo dõi (vai I) thiếu quyền thì bị che', () => {
    const actor = { ...base, userId: 'theo-doi', canReadSensitive: false };
    expect(isEngagedInInstance(instance(), actor)).toBe(false);
    expect(redactSensitiveForActor(instance(), actor).sensitiveRedacted).toBe(true);
  });

  it('không sửa bản gốc', () => {
    const original = instance();
    redactSensitiveForActor(original, { ...base, canReadSensitive: false });
    expect(original.attributeValues).toHaveProperty(['process:so_tien']);
    expect(original.steps[0]?.financeVoucher?.amount).toBe(5_000_000);
  });
});

describe('redactSensitiveForActor: giá vốn, lợi nhuận, biên của hồ sơ do Bán hàng mở (crm.quote.cost.read)', () => {
  const at = '2026-12-01T00:00:00.000Z';
  const quoteInstance = (overrides: Partial<ProcedureInstance> = {}): ProcedureInstance =>
    instance({
      sourceType: 'crm_quote',
      attributeValues: {
        'process:tong_gia_tri': { value: { type: 'money', value: 11_000_000 }, enteredBy: 'he-thong', enteredAt: at },
        'process:bien_loi_nhuan': { value: { type: 'number', value: 8.25 }, enteredBy: 'he-thong', enteredAt: at },
        'process:thieu_gia_von': { value: { type: 'boolean', value: true }, enteredBy: 'he-thong', enteredAt: at },
        'process:chiet_khau_binh_quan': { value: { type: 'number', value: 12.5 }, enteredBy: 'he-thong', enteredAt: at },
      },
      sourceSummary: {
        title: 'Báo giá BG1 v1',
        items: [
          { label: 'Khách hàng', value: 'Công ty ABC' },
          { label: 'Tổng tiền', value: '11.000.000 đ' },
          { label: 'Giá vốn ước tính', value: '9.500.000 đ', restricted: 'cost' },
          { label: 'Biên lợi nhuận ước tính', value: '5%', restricted: 'cost' },
          { label: 'Lý do cần duyệt', value: 'Chiết khấu vượt hạn mức.' },
          { label: 'Lý do cần duyệt', value: 'Biên lợi nhuận dưới mức tối thiểu (5% < 10%).', restricted: 'cost' },
          { label: 'PAKD - Doanh thu', value: '10.000.000 đ' },
          { label: 'PAKD - Lợi nhuận', value: '500.000 đ', restricted: 'cost' },
        ],
        url: '/modules/crm#quotes/q1',
      },
      ...overrides,
    });
  const labels = (result: ProcedureInstance) => result.sourceSummary?.items.map((item) => item.label);

  it('thiếu quyền xem giá vốn: bỏ thuộc tính biên, thiếu giá vốn và các dòng giá vốn, lợi nhuận, lý do về biên; giữ phần còn lại', () => {
    const result = redactSensitiveForActor(quoteInstance(), { ...base, canReadCost: false });
    expect(Object.keys(result.attributeValues ?? {}).sort()).toEqual(['process:chiet_khau_binh_quan', 'process:tong_gia_tri']);
    expect(labels(result)).toEqual(['Khách hàng', 'Tổng tiền', 'Lý do cần duyệt', 'PAKD - Doanh thu']);
    expect(result.sourceSummary?.url).toBe('/modules/crm#quotes/q1');
    expect(JSON.stringify(result)).not.toMatch(/9\.500\.000|8\.25|dưới mức tối thiểu/);
  });

  it('che cả người khởi tạo, người đang giữ bước duyệt (khác số tiền chung: giá vốn là quyền riêng)', () => {
    const original = quoteInstance();
    for (const userId of ['nguoi-tao', 'ke-toan']) {
      const result = redactSensitiveForActor(original, { ...base, userId, canReadCost: false, canReadSensitive: true });
      expect(result.attributeValues).not.toHaveProperty(['process:bien_loi_nhuan']);
      expect(labels(result)).not.toContain('Giá vốn ước tính');
    }
  });

  it('có quyền hoặc cờ vắng (lời gọi nội bộ, test cũ): trả lại chính hồ sơ', () => {
    const original = quoteInstance();
    expect(redactSensitiveForActor(original, { ...base, canReadCost: true })).toBe(original);
    expect(redactSensitiveForActor(original, base)).toBe(original);
  });

  it('hồ sơ cũ (chưa có dấu restricted): nhận biết dòng giá vốn theo nhãn, lý do theo nội dung', () => {
    const legacy = quoteInstance({
      sourceSummary: {
        items: [
          { label: 'Tổng tiền', value: '11.000.000 đ' },
          { label: 'Giá vốn ước tính', value: '9.500.000 đ' },
          { label: 'Biên lợi nhuận ước tính', value: '5%' },
          { label: 'Lý do cần duyệt', value: 'Biên lợi nhuận dưới mức tối thiểu (5% < 10%).' },
          { label: 'Lý do cần duyệt', value: 'Có ghi đè giá hoặc chiết khấu.' },
          { label: 'PAKD - Tổng chi phí', value: '9.800.000 đ' },
        ],
      },
    });
    expect(labels(redactSensitiveForActor(legacy, { ...base, canReadCost: false }))).toEqual(['Tổng tiền', 'Lý do cần duyệt']);
  });

  it('hồ sơ không do Bán hàng mở: không đụng (thuộc tính cùng mã do người dùng tự đặt vẫn giữ)', () => {
    const manual = instance({
      sourceType: 'manual',
      attributeValues: { 'process:bien_loi_nhuan': { value: { type: 'number', value: 3 }, enteredBy: 'a', enteredAt: at } },
    });
    expect(redactSensitiveForActor(manual, { ...base, canReadCost: false })).toBe(manual);
  });

  it('hai lớp che cộng dồn: thiếu cả quyền xem số tiền lẫn giá vốn; không sửa bản gốc', () => {
    const original = quoteInstance();
    const result = redactSensitiveForActor(original, { ...base, userId: 'theo-doi', canReadCost: false, canReadSensitive: false });
    expect(Object.keys(result.attributeValues ?? {})).toEqual(['process:chiet_khau_binh_quan']);
    expect(original.attributeValues).toHaveProperty(['process:bien_loi_nhuan']);
    expect(original.sourceSummary?.items).toHaveLength(8);
  });
});

describe('che giá vốn trên hồ sơ duyệt phương án kinh doanh', () => {
  const codes = ['loi_nhuan', 'ty_suat_pakd', 'pakd_dat_toi_thieu', 'tong_chi_phi_pakd', 'chi_phi_doi_ngoai', 'ty_le_doi_ngoai'];
  const attributeValues = Object.fromEntries(
    [...codes, 'doanh_thu'].map((code) => [
      `process:${code}`,
      { value: { type: 'number' as const, value: 1 }, enteredBy: 'nguoi-tao', enteredAt: '2026-12-01T00:00:00.000Z' },
    ]),
  );
  const plan = instance({ sourceType: 'crm_business_plan', attributeValues });

  it('người không xem được giá vốn không thấy lợi nhuận, tỷ suất, chi phí; doanh thu vẫn thấy', () => {
    const result = redactSensitiveForActor(plan, { ...base, canReadCost: false });
    expect(Object.keys(result.attributeValues ?? {})).toEqual(['process:doanh_thu']);
  });

  it('người xem được giá vốn, hoặc hồ sơ không do Kinh doanh mở, giữ nguyên', () => {
    expect(redactSensitiveForActor(plan, { ...base, canReadCost: true })).toBe(plan);
    const own = instance({ attributeValues });
    expect(redactSensitiveForActor(own, { ...base, canReadCost: false })).toBe(own);
  });
});
