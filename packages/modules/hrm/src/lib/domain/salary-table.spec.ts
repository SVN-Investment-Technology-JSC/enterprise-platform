import type { HrmPayItemCategory } from '@enterprise-platform/contracts-hrm';
import type { ResolvedPayLine } from './pay-policy';
import {
  allocateEmployeeAllowances,
  buildSalaryAllowances,
  computeSalaryColumnValues,
  defaultSalaryColumns,
  insuranceBaseOf,
  isAllowanceLine,
  validateSalaryColumns,
} from './salary-table';

const source = (policyId = 'p-shared') => ({
  scopeType: 'COMPANY' as const,
  scopeLabel: 'Toàn công ty',
  assignmentId: 'a1',
  policyId,
  policyName: 'Chung',
  versionId: 'v1',
  versionNo: 1,
});
const line = (payItemId: string, method: ResolvedPayLine['method'], params: Record<string, unknown>, policyId?: string): ResolvedPayLine => ({
  payItemId,
  method,
  params,
  source: source(policyId),
});
const categories = new Map<string, HrmPayItemCategory>([
  ['base', 'EARNING'],
  ['phone', 'ALLOWANCE'],
  ['lunch', 'ALLOWANCE'],
  ['petrol', 'ALLOWANCE'],
  ['pct', 'ALLOWANCE'],
  ['pct2', 'ALLOWANCE'],
  ['bonus', 'EARNING'],
  ['ot', 'OVERTIME'],
  ['bhxh', 'INSURANCE'],
]);

describe('buildSalaryAllowances', () => {
  it('chỉ lấy phụ cấp và thu nhập thêm; bỏ lương hồ sơ, tăng ca, bảo hiểm', () => {
    const { allowances } = buildSalaryAllowances(
      [
        line('base', 'SALARY_PROFILE', { prorate: 'WORKED' }),
        line('phone', 'FIXED_MONTHLY', { amount: 300_000, prorate: 'NONE' }),
        line('ot', 'OT_PAY', { hourly: 'FROM_SALARY' }),
        line('bhxh', 'INSURANCE', { percent: 10.5, base: 'BASE_SALARY' }),
        line('bonus', 'FIXED_MONTHLY', { amount: 1, prorate: 'NONE' }),
      ],
      categories,
      10_000_000,
    );
    expect(allowances.map((a) => a.payItemId)).toEqual(['phone', 'bonus']);
  });

  it('số hàng tháng xác định cho cố định và tỷ lệ; theo công, giờ, KPI để null kèm đơn giá', () => {
    const { allowances, fixedTotal } = buildSalaryAllowances(
      [
        line('phone', 'FIXED_MONTHLY', { amount: 300_000, prorate: 'NONE' }),
        line('lunch', 'PER_WORKDAY', { amount: 30_000 }),
        line('pct', 'PERCENT', { percent: 5, base: 'BASE_SALARY' }),
        line('petrol', 'ATTENDANCE_RULE', { amount: 200_000, maxLateTimes: 3 }),
      ],
      categories,
      10_000_000,
    );
    const by = Object.fromEntries(allowances.map((a) => [a.payItemId, a]));
    expect(by.phone).toMatchObject({ monthlyAmount: 300_000, rate: null });
    expect(by.lunch).toMatchObject({ monthlyAmount: null, rate: 30_000 });
    expect(by.pct).toMatchObject({ monthlyAmount: 500_000, percent: 5 });
    expect(by.petrol).toMatchObject({ monthlyAmount: null, rate: 200_000 });
    expect(fixedTotal).toBe(800_000);
  });

  it('tỷ lệ trên khoản khác lấy số hàng tháng của khoản đó, vòng lặp không treo', () => {
    const { allowances } = buildSalaryAllowances(
      [
        line('phone', 'FIXED_MONTHLY', { amount: 400_000, prorate: 'NONE' }),
        line('pct', 'PERCENT', { percent: 50, base: 'phone' }),
        line('pct2', 'PERCENT', { percent: 10, base: 'pct2' }),
      ],
      categories,
      null,
    );
    const by = Object.fromEntries(allowances.map((a) => [a.payItemId, a]));
    expect(by.pct.monthlyAmount).toBe(200_000);
    expect(by.pct2.monthlyAmount).toBeNull();
  });

  it('chưa có lương hồ sơ thì tỷ lệ trên lương là null; đánh dấu phần nhập riêng', () => {
    const { allowances } = buildSalaryAllowances(
      [line('pct', 'PERCENT', { percent: 5, base: 'BASE_SALARY' }), line('phone', 'FIXED_MONTHLY', { amount: 1 }, 'p-own')],
      categories,
      null,
      new Set(['p-own']),
    );
    expect(allowances.find((a) => a.payItemId === 'pct')).toMatchObject({ monthlyAmount: null, own: false });
    expect(allowances.find((a) => a.payItemId === 'phone')?.own).toBe(true);
  });

  it('isAllowanceLine: khoản không áp dụng không vào cột', () => {
    expect(isAllowanceLine({ method: 'NONE' }, 'ALLOWANCE')).toBe(false);
    expect(isAllowanceLine({ method: 'FIXED_MONTHLY' }, 'ALLOWANCE')).toBe(true);
    expect(isAllowanceLine({ method: 'FIXED_MONTHLY' }, 'DEDUCTION')).toBe(false);
  });
});

describe('insuranceBaseOf', () => {
  it('lấy lương hồ sơ, áp trần; cố định thì lấy mức cố định; không có dòng thì null', () => {
    expect(insuranceBaseOf([line('bhxh', 'INSURANCE', { percent: 10.5, base: 'BASE_SALARY', cap: 36_000_000 })], 50_000_000)).toBe(36_000_000);
    expect(insuranceBaseOf([line('bhxh', 'INSURANCE', { percent: 10.5, base: 'BASE_SALARY', cap: null })], 12_000_000)).toBe(12_000_000);
    expect(insuranceBaseOf([line('bhxh', 'INSURANCE', { percent: 8, base: 'FIXED', baseAmount: 5_000_000 })], 12_000_000)).toBe(5_000_000);
    expect(insuranceBaseOf([line('phone', 'FIXED_MONTHLY', { amount: 1 })], 12_000_000)).toBeNull();
    expect(insuranceBaseOf([line('bhxh', 'INSURANCE', { percent: 8, base: 'BASE_SALARY' })], null)).toBeNull();
  });
});

describe('mẫu cột', () => {
  const items = new Map<string, { name: string; category: HrmPayItemCategory }>([
    ['i-phone', { name: 'Điện thoại', category: 'ALLOWANCE' }],
    ['i-lunch', { name: 'Ăn trưa', category: 'ALLOWANCE' }],
    ['i-ot', { name: 'Tăng ca', category: 'OVERTIME' }],
  ]);
  const col = (o: Record<string, unknown>) => ({ title: 'T', group: 'G', scope: 'EMPLOYEE', source: null, payItemId: null, formula: null, ...o });
  const base = col({ key: 'LUONG', kind: 'SYSTEM', source: 'BASE_SALARY' });
  const phone = col({ key: 'DIEN_THOAI', kind: 'INPUT', payItemId: 'i-phone' });

  it('mẫu mặc định: lương cơ bản, mỗi phụ cấp một cột, tổng và bảo hiểm; hợp lệ với bộ kiểm', () => {
    const cols = defaultSalaryColumns([{ id: 'i-phone', code: 'DIEN_THOAI', name: 'Điện thoại' }, { id: 'i-lunch', code: 'AN_TRUA', name: 'Ăn trưa' }]);
    expect(cols.map((c) => c.key)).toEqual(['LUONG_CO_BAN', 'DIEN_THOAI', 'AN_TRUA', 'TONG_PHU_CAP', 'TONG_THU_NHAP', 'CO_SO_BAO_HIEM', 'SO_NGUOI_PHU_THUOC']);
    expect(cols[3].formula).toBe('DIEN_THOAI + AN_TRUA');
    expect(validateSalaryColumns(cols, items)).toHaveLength(7);
    expect(defaultSalaryColumns([]).find((c) => c.key === 'TONG_PHU_CAP')?.formula).toBe('0');
  });

  it('kiểm: từ khoá sai/trùng, khoản không hợp lệ, công thức dùng cột đứng sau', () => {
    expect(() => validateSalaryColumns([col({ key: 'abc', kind: 'SYSTEM', source: 'BASE_SALARY' })], items)).toThrow(/từ khoá/);
    expect(() => validateSalaryColumns([base, base], items)).toThrow(/bị trùng/);
    expect(() => validateSalaryColumns([col({ key: 'IF', kind: 'SYSTEM', source: 'BASE_SALARY' })], items)).toThrow(/trùng tên hàm/);
    expect(() => validateSalaryColumns([col({ key: 'X', kind: 'INPUT', payItemId: 'i-ot' })], items)).toThrow(/chọn khoản phụ cấp/);
    expect(() => validateSalaryColumns([phone, col({ key: 'KHAC', kind: 'INPUT', payItemId: 'i-phone' })], items)).toThrow(/đã có ở cột khác/);
    expect(() => validateSalaryColumns([col({ key: 'T', kind: 'FORMULA', formula: 'LUONG + 1' }), base], items)).toThrow(/đứng sau/);
    expect(() => validateSalaryColumns([col({ key: 'T', kind: 'FORMULA', formula: 'LUONG +' }), base], items)).toThrow();
    expect(() => validateSalaryColumns([base, col({ key: 'T', kind: 'FORMULA', formula: 'LUONG * 2 $' })], items)).toThrow(/Ký hiệu/);
    expect(() => validateSalaryColumns([], items)).toThrow(/ít nhất một cột/);
  });

  it('cột theo tháng được lưu (chừa chỗ cho bảng lương tháng) nhưng cột theo nhân viên không dùng được nó trong công thức', () => {
    const month = col({ key: 'THUONG', kind: 'INPUT', scope: 'MONTH' });
    expect(validateSalaryColumns([base, month, col({ key: 'T', kind: 'FORMULA', scope: 'MONTH', formula: 'LUONG + THUONG' })], items)).toHaveLength(3);
    expect(() => validateSalaryColumns([base, month, col({ key: 'T', kind: 'FORMULA', formula: 'LUONG + THUONG' })], items)).toThrow(/theo tháng/);
  });

  it('tính giá trị: lương, phụ cấp cố định, công thức với SUM/IF/ROUND, ô trống tính là 0, lỗi theo từng ô', () => {
    const cols = validateSalaryColumns(
      [
        base,
        phone,
        col({ key: 'LUNCH', kind: 'INPUT', payItemId: 'i-lunch' }),
        col({ key: 'TONG', kind: 'FORMULA', formula: 'SUM(LUONG, DIEN_THOAI, LUNCH)' }),
        col({ key: 'TL', kind: 'FORMULA', formula: 'ROUND(TONG / 3, 0)' }),
        col({ key: 'CHIA', kind: 'FORMULA', formula: 'LUONG / (DIEN_THOAI - 300000)' }),
        col({ key: 'IFX', kind: 'FORMULA', formula: 'IF(LUNCH > 0, 1, 2)' }),
      ],
      items,
    );
    const allowances = [{ payItemId: 'i-phone', method: 'FIXED_MONTHLY', monthlyAmount: 300_000, rate: null, percent: null, own: false }];
    const { values, errors } = computeSalaryColumnValues(cols, { base: 10_000_000, fixedAllowanceTotal: 300_000, insuranceBase: null, dependentCount: 0, allowances });
    expect(values).toMatchObject({ LUONG: 10_000_000, DIEN_THOAI: 300_000, LUNCH: null, TONG: 10_300_000, TL: 3_433_333, CHIA: null, IFX: 2 });
    expect(errors.CHIA).toMatch(/chia cho 0/);
    expect(computeSalaryColumnValues(cols, { base: null, fixedAllowanceTotal: 0, insuranceBase: null, dependentCount: 0, allowances: [] }).values.TONG).toBe(0);
  });
});

describe('allocateEmployeeAllowances (phụ cấp riêng khi công ty chưa dùng chính sách)', () => {
  const fixed = (payItemId: string, amount: number, prorate = 'NONE') => ({ payItemId, method: 'FIXED_MONTHLY', params: { amount, prorate } });
  const days = ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05'].map((date) => ({ date, scheduledMinutes: 480 }));

  it('đủ kỳ thì bằng đúng số tiền hàng tháng; mỗi khoản một số', () => {
    const out = allocateEmployeeAllowances([{ from: '2026-01-01', to: null, lines: [fixed('a', 300_000), fixed('b', 100_000)] }], days);
    expect(Object.fromEntries(out)).toEqual({ a: 300_000, b: 100_000 });
  });
  it('bắt đầu giữa kỳ hoặc đổi số giữa kỳ: chia theo phút theo ca của từng ngày, ngày không ca không tính', () => {
    const half = allocateEmployeeAllowances([{ from: '2026-11-04', to: null, lines: [fixed('a', 400_000)] }], days);
    expect(half.get('a')).toBe(200_000);
    const change = allocateEmployeeAllowances(
      [
        { from: '2026-01-01', to: '2026-11-03', lines: [fixed('a', 400_000)] },
        { from: '2026-11-04', to: null, lines: [fixed('a', 800_000)] },
      ],
      [...days, { date: '2026-11-06', scheduledMinutes: 0 }],
    );
    expect(change.get('a')).toBe(600_000);
  });
  it('bỏ qua cách tính khác cố định theo tháng, số 0 và kỳ không có phút theo ca', () => {
    const out = allocateEmployeeAllowances(
      [{ from: '2026-01-01', to: null, lines: [{ payItemId: 'p', method: 'PER_WORKDAY', params: { amount: 30_000 } }, fixed('w', 5, 'WORKED'), fixed('z', 0)] }],
      days,
    );
    expect(out.size).toBe(0);
    expect(allocateEmployeeAllowances([{ from: '2026-01-01', to: null, lines: [fixed('a', 1)] }], []).size).toBe(0);
  });
  it('làm tròn 2 chữ số thập phân', () => {
    const out = allocateEmployeeAllowances([{ from: '2026-01-01', to: '2026-11-02', lines: [fixed('a', 1000)] }], [...days.slice(0, 3)]);
    expect(out.get('a')).toBe(333.33);
  });
});
