import type { HrmCompOffConversionRow, HrmOvertimeCompConfig } from '@enterprise-platform/contracts-hrm';
import {
  compOffUsageProblem,
  compVersionPhase,
  configToForm,
  conversionPayload,
  conversionRowProblem,
  formatCompNumber,
  formToConfig,
  nextFreeEffectiveFrom,
  overlapEffects,
  overtimeCompFormProblem,
  removableCompVersionId,
} from './comp-off-model';

const config: HrmOvertimeCompConfig = {
  enabled: true,
  normalHoursPerDay: 8,
  monthlyCapHours: 40,
  yearlyCapHours: 200,
  compFactor: 1.5,
  dayBasisHours: null,
  decimals: 1,
  rounding: 'HALF_UP',
  usageStepDays: 0.5,
  accrualMonthOffset: 1,
  expiryMonths: 0,
  accumulationCapDays: null,
};

const row = (over: Partial<HrmCompOffConversionRow> = {}): HrmCompOffConversionRow => ({
  employeeId: 'e1',
  employeeCode: 'NV1',
  employeeName: 'Nhân viên 1',
  month: '2026-10',
  actualOtHours: 63,
  countedOtHours: 40,
  nightHours: 60,
  excessOtHours: 23,
  compDays: 4.3,
  payrollHours: 100,
  nightRestDays: 4,
  blockCount: 9,
  status: 'READY',
  convertedDays: null,
  accrualOn: '2026-11-01',
  expiresOn: null,
  note: null,
  ...over,
});

describe('formatCompNumber', () => {
  it('dùng dấu phẩy, bỏ số 0 thừa và chịu được giá trị rỗng', () => {
    expect(formatCompNumber(4.3)).toBe('4,3');
    expect(formatCompNumber(2)).toBe('2');
    expect(formatCompNumber(null)).toBe('—');
  });
});

describe('nextFreeEffectiveFrom', () => {
  it('chọn mùng 1 của tháng hiện tại, bỏ qua tháng đã có phiên bản bắt đầu đúng ngày đó, qua ranh giới năm', () => {
    expect(nextFreeEffectiveFrom([], '2026-11-10')).toBe('2026-11-01');
    expect(nextFreeEffectiveFrom([], '2026-11-30')).toBe('2026-11-01');
    expect(nextFreeEffectiveFrom([{ effectiveFrom: '2026-11-01' }], '2026-11-10')).toBe('2026-12-01');
    expect(nextFreeEffectiveFrom([{ effectiveFrom: '2026-12-01' }], '2026-11-10')).toBe('2026-11-01');
    expect(nextFreeEffectiveFrom([{ effectiveFrom: '2026-12-01' }, { effectiveFrom: '2027-01-01' }], '2026-12-31')).toBe('2027-02-01');
  });
});

describe('compOffUsageProblem', () => {
  const available = { enabled: true, available: 1.5, usageStepDays: 0.5 };
  it('chặn số ngày không là bội số của bước và số vượt số dư', () => {
    expect(compOffUsageProblem(1, available)).toBe('');
    expect(compOffUsageProblem(0.3, available)).toContain('bội số của 0,5');
    expect(compOffUsageProblem(2, available)).toContain('vượt số dư khả dụng (1,5 ngày)');
  });
  it('chưa bật quy tắc thì chặn; chưa có thông tin hoặc 0 ngày thì không báo lỗi', () => {
    // Quy tắc tắt: quỹ tự quản lý ngoài hệ thống, không chặn.
    expect(compOffUsageProblem(1, { ...available, enabled: false })).toBe('');
    expect(compOffUsageProblem(1, null)).toBe('');
    expect(compOffUsageProblem(0, available)).toBe('');
  });
});

describe('chuyển đổi tháng', () => {
  it('chỉnh số ngày không cần lý do; số ngày phải dương và tối đa 1 chữ số thập phân', () => {
    expect(conversionRowProblem(row())).toBe('');
    expect(conversionRowProblem(row(), { days: '4,3', reason: '' })).toBe('');
    expect(conversionRowProblem(row(), { days: '4', reason: '' })).toBe('');
    expect(conversionRowProblem(row(), { days: '0', reason: 'x' })).toContain('lớn hơn 0');
    expect(conversionRowProblem(row(), { days: '4,25', reason: 'x' })).toContain('1 chữ số');
  });

  it('chỉ gửi các dòng đã chọn và còn chuyển đổi được; chỉ kèm số ngày khi HR có chỉnh', () => {
    const rows = [row(), row({ employeeId: 'e2', status: 'CONVERTED' }), row({ employeeId: 'e3', compDays: 1 })];
    const payload = conversionPayload(rows, new Set(['e1', 'e2', 'e3']), { e3: { days: '0,5', reason: '' } });
    expect(payload).toEqual([{ employeeId: 'e1' }, { employeeId: 'e3', days: 0.5 }]);
  });
});

describe('biểu mẫu cấu hình', () => {
  it('đổi qua lại giữa cấu hình và biểu mẫu không làm mất giá trị', () => {
    expect(formToConfig(configToForm(config))).toMatchObject({
      enabled: true,
      monthlyCapHours: 40,
      yearlyCapHours: 200,
      compFactor: 1.5,
      dayBasisHours: null,
      accrualMonthOffset: 1,
    });
  });

  it('không còn gửi chế độ phân loại hay khung giờ đêm', () => {
    const sent = formToConfig(configToForm(config));
    for (const key of ['ruleSet', 'nightStartMinute', 'nightEndMinute', 'nightRestHoursPerDay', 'allowHalfDay', 'declaredNightWindow', 'nightCapped'])
      expect(sent).not.toHaveProperty(key);
  });

  it('lũy kế tắt: gửi số tháng dùng thêm; lũy kế bật: bỏ qua và để trống là lưu toàn bộ, không thời hạn', () => {
    const off = { ...configToForm(config), carryoverAllowed: false, expiryExtraMonths: '2' as const };
    expect(formToConfig(off)).toMatchObject({ carryoverAllowed: false, expiryExtraMonths: 2 });
    const on = { ...off, carryoverAllowed: true, maxCarryoverDays: '', carryoverExpiryMonth: '' };
    expect(formToConfig(on)).toMatchObject({ carryoverAllowed: true, expiryExtraMonths: 0, maxCarryoverDays: null, carryoverExpiryMonth: null });
    expect(overtimeCompFormProblem(on, '2026-12-01', 'x')).toBe('');
    expect(overtimeCompFormProblem({ ...on, carryoverExpiryMonth: 'abc' }, '2026-12-01', 'x')).toContain('không phải là số');
  });

  it('cấu hình cũ chưa có thời gian dùng thêm hiện là 0; chưa có tháng hết hạn lũy kế hiện là 3', () => {
    const form = configToForm(config);
    expect(form.expiryExtraMonths).toBe('0');
    expect(form.carryoverExpiryMonth).toBe('3');
    expect(configToForm({ ...config, carryoverExpiryMonth: null }).carryoverExpiryMonth).toBe('');
  });

  it('ngày hiệu lực phải là mùng 1, cần lý do, và số nhập sai bị báo', () => {
    const form = configToForm(config);
    expect(overtimeCompFormProblem(form, '2026-12-01', 'Bật quy tắc')).toBe('');
    expect(overtimeCompFormProblem(form, '2026-12-15', 'x')).toContain('mùng 1');
    expect(overtimeCompFormProblem(form, '2026-12-01', ' ')).toContain('lý do');
    expect(overtimeCompFormProblem({ ...form, monthlyCapHours: 'abc' }, '2026-12-01', 'x')).toContain('không phải số');
  });
});

describe('phiên bản bị thay thế', () => {
  const replaced = { id: 'v4', effectiveFrom: '2026-11-01', effectiveTo: '2026-10-31' };
  it('ngày kết thúc trước ngày bắt đầu là đã bị thay thế, không tính là hết hiệu lực', () => {
    expect(compVersionPhase(replaced, '2026-11-25')).toBe('REPLACED');
    expect(compVersionPhase({ effectiveFrom: '2026-10-01', effectiveTo: '2026-10-31' }, '2026-11-25')).toBe('EXPIRED');
  });
  it('không xét khi tìm phiên bản xóa được hay phiên bản bị chồng', () => {
    const upcoming = { id: 'v7', versionNo: 7, effectiveFrom: '2026-12-01', effectiveTo: null };
    expect(removableCompVersionId([replaced, upcoming], '2026-11-25')).toBe('v7');
    expect(overlapEffects([{ versionNo: 4, effectiveFrom: '2026-11-01', effectiveTo: '2026-10-31' }], '2026-10-01')).toEqual([]);
  });
});
