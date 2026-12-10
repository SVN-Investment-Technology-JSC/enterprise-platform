import type { HrmPayItemCategory } from '@enterprise-platform/contracts-hrm';
import type { ResolvedPayLine } from './pay-policy';
import { buildSalaryAllowances, insuranceBaseOf, isAllowanceLine } from './salary-table';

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
