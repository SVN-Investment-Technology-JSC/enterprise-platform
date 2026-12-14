import {
  HRM_PAY_FORMULA_FUNCTIONS,
  HRM_PAY_FORMULA_GROUPS,
  HRM_PAY_FORMULA_VARIABLES,
  checkPayFormula,
  describePayFormula,
  payFormulaNames,
  previewPayFormula,
} from './pay-formula.js';

describe('danh mục biến công thức lương', () => {
  it('mỗi biến có nhóm hợp lệ, tên viết hoa và không trùng', () => {
    const names = HRM_PAY_FORMULA_VARIABLES.map((v) => v.name);
    expect(new Set(names).size).toBe(names.length);
    for (const variable of HRM_PAY_FORMULA_VARIABLES) {
      expect(variable.name).toMatch(/^[A-Z][A-Z0-9_]*$/);
      expect(HRM_PAY_FORMULA_GROUPS).toContain(variable.group);
    }
    expect(names).toEqual(expect.arrayContaining(['LATE_TIMES', 'LATE_EARLY_EXCESS_TIMES', 'UNPAID_LEAVE_DAYS', 'WORKDAY_UNITS', 'BASE_SALARY']));
  });

  it('mẫu chèn của hàm đều là công thức đặt được đối số', () => {
    for (const fn of HRM_PAY_FORMULA_FUNCTIONS) expect(fn.insert.startsWith(`${fn.name}(`)).toBe(true);
  });
});

describe('kiểm tra và xem thử công thức', () => {
  it('lấy tên biến, bỏ tên hàm, không trùng', () => {
    expect(payFormulaNames('MAX(0, BASE_SALARY / 26 * WORKDAY_UNITS - BASE_SALARY * 0.1)')).toEqual(['BASE_SALARY', 'WORKDAY_UNITS']);
  });

  it('chấp nhận công thức đúng, báo lỗi tiếng Việt cho biến lạ, cú pháp sai, rỗng', () => {
    expect(checkPayFormula('BASE_SALARY / STANDARD_WORKDAYS * WORKDAY_UNITS')).toBeNull();
    expect(checkPayFormula('IF(LATE_TIMES > 3, 100000, 0)')).toBeNull();
    expect(checkPayFormula('A_LA * 2')).toContain('Chưa có biến "A_LA"');
    expect(checkPayFormula('A_LA * 2', ['A_LA'])).toBeNull();
    expect(checkPayFormula('')).toBe('Nhập công thức.');
    expect(checkPayFormula('BASE_SALARY +')).toBeTruthy();
    expect(checkPayFormula('BASE_SALARY ** 2')).toBeTruthy();
    expect(checkPayFormula('LATE_TIMES; 1')).toBeTruthy();
  });

  it('chia cho một biểu thức có thể bằng 0 vẫn hợp lệ khi kiểm; xem thử báo lỗi nếu số mẫu làm mẫu bằng 0', () => {
    expect(checkPayFormula('BASE_SALARY / (WORKDAY_UNITS - STANDARD_WORKDAYS)')).toBeNull();
    expect(previewPayFormula('BASE_SALARY / (WORKDAY_UNITS - STANDARD_WORKDAYS)', { BASE_SALARY: 100, WORKDAY_UNITS: 5, STANDARD_WORKDAYS: 5 })).toEqual({
      ok: false,
      error: 'Công thức chia cho 0',
    });
  });

  it('xem thử tính đúng với số mẫu, biến thiếu số coi là 0, làm tròn như bảng lương', () => {
    expect(previewPayFormula('BASE_SALARY / STANDARD_WORKDAYS * WORKDAY_UNITS - 50000 * LATE_EARLY_EXCESS_TIMES', { BASE_SALARY: 10_400_000, STANDARD_WORKDAYS: 26, WORKDAY_UNITS: 24, LATE_EARLY_EXCESS_TIMES: 2 })).toEqual({
      ok: true,
      value: 9_500_000,
    });
    expect(previewPayFormula('LATE_TIMES + 1', {})).toEqual({ ok: true, value: 1 });
    expect(previewPayFormula('BASE_SALARY * 0.1', { BASE_SALARY: 333.337 })).toEqual({ ok: true, value: 33.33 });
    expect(previewPayFormula('NOPE', {})).toMatchObject({ ok: false });
  });
});

describe('đọc công thức bằng tiếng Việt', () => {
  it('thay tên biến bằng nhãn, nhân chia thành × ÷, giữ tên hàm, gọi khoản khác bằng tên', () => {
    expect(describePayFormula('BASE_SALARY/STANDARD_WORKDAYS*WORKDAY_UNITS')).toBe('[Mức lương hồ sơ] ÷ [Công chuẩn của kỳ] × [Công hưởng lương]');
    expect(describePayFormula('MAX(0, PC_XANG * 2)', (code) => (code === 'PC_XANG' ? 'Phụ cấp xăng' : undefined))).toBe('MAX(0, [Phụ cấp xăng] × 2)');
  });
});
