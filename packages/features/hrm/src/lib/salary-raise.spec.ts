import {
  linkSalaryFields,
  percentFromSalary,
  salaryFromDelta,
  salaryFromPercent,
  usableCurrentSalary,
} from './salary-raise';

const empty = { base: '', pct: '', delta: '' };

describe('salary-raise', () => {
  it('chỉ dùng mức hiện tại là số dương', () => {
    expect(usableCurrentSalary(15_000_000)).toBe(15_000_000);
    expect(usableCurrentSalary('12000000')).toBe(12_000_000);
    for (const v of [0, '', null, undefined, -5, 'abc', NaN]) expect(usableCurrentSalary(v as never)).toBeNull();
  });

  it('tăng theo % và làm tròn đến đồng', () => {
    expect(salaryFromPercent(10_000_000, '10')).toBe(11_000_000);
    expect(salaryFromPercent(10_000_000, '3.5')).toBe(10_350_000);
    expect(salaryFromPercent(12_345_678, '7.77')).toBe(13_304_937); // 13.304.936,8 làm tròn lên
    expect(salaryFromPercent(10_000_001, '0.5')).toBe(10_050_001);
    expect(salaryFromPercent(10_000_000, '1.1')).toBe(10_110_000);
  });

  it('% âm là giảm nhẹ; giảm quá 100% hoặc ô trống thì không tính', () => {
    expect(salaryFromPercent(10_000_000, '-5')).toBe(9_500_000);
    expect(salaryFromPercent(10_000_000, '-100')).toBe(0);
    expect(salaryFromPercent(10_000_000, '-120')).toBeNull();
    expect(salaryFromPercent(10_000_000, '')).toBeNull();
    expect(salaryFromPercent(10_000_000, '-')).toBeNull();
  });

  it('tính % từ mức mới, làm tròn 2 chữ số thập phân', () => {
    expect(percentFromSalary(10_000_000, '11000000')).toBe(10);
    expect(percentFromSalary(10_000_000, '10350000')).toBe(3.5);
    expect(percentFromSalary(30_000_000, '31000000')).toBe(3.33);
    expect(percentFromSalary(10_000_000, '9500000')).toBe(-5);
    expect(percentFromSalary(10_000_000, '')).toBeNull();
  });

  it('tính theo số tiền tăng thêm', () => {
    expect(salaryFromDelta(10_000_000, '500000')).toBe(10_500_000);
    expect(salaryFromDelta(10_000_000, '-500000')).toBe(9_500_000);
    expect(salaryFromDelta(10_000_000, '-20000000')).toBeNull();
  });

  it('nhập % thì mức mới và số tiền tăng tự cập nhật', () => {
    expect(linkSalaryFields(10_000_000, 'pct', '5', empty)).toEqual({ base: '10500000', pct: '5', delta: '500000' });
    expect(linkSalaryFields(10_000_000, 'pct', '2.5', empty)).toEqual({ base: '10250000', pct: '2.5', delta: '250000' });
    expect(linkSalaryFields(10_000_000, 'pct', '-10', empty)).toEqual({ base: '9000000', pct: '-10', delta: '-1000000' });
  });

  it('gõ mức mới thì % và số tiền tự cập nhật (nhập rồi sửa ngược)', () => {
    const afterPct = linkSalaryFields(10_000_000, 'pct', '5', empty);
    const afterBase = linkSalaryFields(10_000_000, 'base', '11000000', afterPct);
    expect(afterBase).toEqual({ base: '11000000', pct: '10', delta: '1000000' });
    const afterDelta = linkSalaryFields(10_000_000, 'delta', '300000', afterBase);
    expect(afterDelta).toEqual({ base: '10300000', pct: '3', delta: '300000' });
    expect(linkSalaryFields(10_000_000, 'base', '10000000', afterDelta)).toEqual({ base: '10000000', pct: '0', delta: '0' });
  });

  it('ô trống chỉ xoá chính nó, không đụng ô khác', () => {
    const filled = linkSalaryFields(10_000_000, 'pct', '5', empty);
    expect(linkSalaryFields(10_000_000, 'pct', '', filled)).toEqual({ base: '10500000', pct: '', delta: '500000' });
    expect(linkSalaryFields(10_000_000, 'base', '', filled)).toEqual({ base: '', pct: '5', delta: '500000' });
    expect(linkSalaryFields(10_000_000, 'pct', '-', filled).base).toBe('10500000');
  });

  it('giảm quá mức hiện tại: giữ ô vừa gõ, không ghi mức mới', () => {
    const filled = linkSalaryFields(10_000_000, 'pct', '5', empty);
    expect(linkSalaryFields(10_000_000, 'pct', '-150', filled)).toEqual({ base: '10500000', pct: '-150', delta: '500000' });
  });

  it('chưa có mức hiện tại (0, rỗng): các ô không liên động', () => {
    expect(linkSalaryFields(null, 'base', '12000000', empty)).toEqual({ base: '12000000', pct: '', delta: '' });
    expect(linkSalaryFields(null, 'pct', '5', empty)).toEqual({ base: '', pct: '5', delta: '' });
  });
});
