import {
  PROCEDURE_FORMULA_MAX_DEPTH,
  PROCEDURE_FORMULA_MAX_LENGTH,
  checkFormulaSyntax,
  classifyFormulaOperand,
  describeFormula,
  evaluateFormula,
  getFormulaVariables,
  parseFormula,
  roundFormulaResult,
  type ProcedureFormulaVariable,
} from './procedure-formula.js';

const noVariables = () => undefined;
const ev = (source: string, values: Record<string, number> = {}) =>
  evaluateFormula(source, (variable: ProcedureFormulaVariable) =>
    values[variable.stepKey ? `${variable.stepKey}.${variable.code}` : variable.code],
  );

describe('procedure-formula: ưu tiên toán tử và ngoặc', () => {
  it('nhân trước cộng, ngoặc đổi thứ tự', () => {
    expect(ev('1 + 2 * 3')).toBe(7);
    expect(ev('(1 + 2) * 3')).toBe(9);
    expect(ev('10 - 4 - 3')).toBe(3);
    expect(ev('100 / 10 / 5')).toBe(2);
  });

  it('^ kết hợp phải', () => {
    expect(ev('2 ^ 3 ^ 2')).toBe(512);
    expect(ev('(2 ^ 3) ^ 2')).toBe(64);
  });

  it('quy ước: -2 ^ 2 = -(2 ^ 2) = -4 (như toán học)', () => {
    expect(ev('-2 ^ 2')).toBe(-4);
    expect(ev('(-2) ^ 2')).toBe(4);
    expect(ev('2 ^ -1')).toBe(0.5);
  });

  it('dấu trừ đơn ngôi', () => {
    expect(ev('-[a] + 5', { a: 3 })).toBe(2);
    expect(ev('3 - -2')).toBe(5);
    expect(ev('--4')).toBe(4);
  });

  it('chia dư và chia thường', () => {
    expect(ev('10 % 3')).toBe(1);
    expect(ev('10 / 4')).toBe(2.5);
    expect(ev('-7 % 3')).toBe(-1);
  });

  it('số thập phân dùng dấu chấm, chấp nhận .5', () => {
    expect(ev('1.5 + .5')).toBe(2);
  });
});

describe('procedure-formula: hàm', () => {
  it('round làm tròn nửa ra xa số 0', () => {
    expect(ev('round(2.5, 0)')).toBe(3);
    expect(ev('round(-2.5, 0)')).toBe(-3);
    expect(ev('round(1.2345, 2)')).toBe(1.23);
    expect(ev('round(1.005, 2)')).toBe(1.01);
    expect(ev('round(1234, -2)')).toBe(1200);
  });

  it('roundup ra xa số 0, rounddown về phía số 0', () => {
    expect(ev('roundup(1.201, 2)')).toBe(1.21);
    expect(ev('rounddown(1.299, 2)')).toBe(1.29);
    expect(ev('roundup(-1.201, 2)')).toBe(-1.21);
    expect(ev('rounddown(-1.299, 2)')).toBe(-1.29);
    expect(ev('roundup(1.2, 1)')).toBe(1.2);
  });

  it('abs, min, max, sqrt', () => {
    expect(ev('abs(-3)')).toBe(3);
    expect(ev('min(1, 2, 3)')).toBe(1);
    expect(ev('max(1, 2, 3)')).toBe(3);
    expect(ev('max([a], [b])', { a: 4, b: 9 })).toBe(9);
    expect(ev('sqrt(9)')).toBe(3);
  });

  it('tên hàm không phân biệt hoa thường', () => {
    expect(ev('ROUND(2.5, 0)')).toBe(3);
    expect(ev('Max(1, 2)')).toBe(2);
  });

  it('hàm lồng nhau', () => {
    expect(ev('round(sqrt(2) * 100, 0)')).toBe(141);
    expect(ev('max(abs(-5), min(3, 4))')).toBe(5);
  });
});

describe('procedure-formula: sai số dấu phẩy động', () => {
  it('0.1 + 0.2 bằng 0.3 sau làm tròn 10 chữ số', () => {
    expect(ev('0.1 + 0.2')).toBe(0.3);
    expect(ev('0.1 + 0.2') === ev('0.3')).toBe(true);
    expect(ev('1.1 * 3')).toBe(3.3);
  });

  it('roundFormulaResult: -0 thành 0 và giữ số lớn', () => {
    expect(Object.is(roundFormulaResult(-0), 0)).toBe(true);
    expect(Object.is(ev('0 * -1'), 0)).toBe(true);
    expect(ev('1000000000 * 1000')).toBe(1_000_000_000_000);
  });
});

describe('procedure-formula: kết quả trống, không ném lỗi', () => {
  it('chia cho 0 và chia dư cho 0', () => {
    expect(ev('1 / 0')).toBeUndefined();
    expect(ev('5 % 0')).toBeUndefined();
    expect(ev('[a] / ([b] - [b])', { a: 1, b: 2 })).toBeUndefined();
  });

  it('sqrt số âm', () => {
    expect(ev('sqrt(-1)')).toBeUndefined();
  });

  it('biến trống lan ra cả biểu thức', () => {
    expect(ev('[a] + 1')).toBeUndefined();
    expect(ev('max([a], 5)', {})).toBeUndefined();
    expect(evaluateFormula('[a] * 2', noVariables)).toBeUndefined();
  });

  it('kết quả vô hạn hoặc không phải số', () => {
    expect(ev('10 ^ 400')).toBeUndefined();
    expect(ev('(-8) ^ 0.5')).toBeUndefined();
    expect(ev('round(1, 0.5)')).toBeUndefined();
    expect(ev('round(1, 99)')).toBeUndefined();
  });

  it('công thức sai cú pháp cũng ra trống', () => {
    expect(ev('1 +')).toBeUndefined();
    expect(ev('')).toBeUndefined();
  });
});

describe('procedure-formula: lỗi cú pháp tiếng Việt kèm vị trí', () => {
  const fail = (source: string) => {
    const result = parseFormula(source);
    if (result.ok) throw new Error(`Công thức “${source}” lẽ ra phải sai`);
    return result.error;
  };

  it('thiếu ngoặc đóng, thừa ngoặc đóng', () => {
    const missing = fail('(1 + 2');
    expect(missing.message).toContain('Thiếu dấu đóng ngoặc');
    expect(missing.position).toBe(7);
    expect(missing.message.startsWith('Vị trí 7: ')).toBe(true);
    expect(fail('1)').message).toContain('Thừa dấu đóng ngoặc');
  });

  it('ký tự lạ', () => {
    const error = fail('1 + $');
    expect(error.message).toContain('Ký tự “$”');
    expect(error.position).toBe(5);
    expect(fail('x = 1').message).toContain('Ký tự “=”');
  });

  it('hàm lạ và tên trần không có ngoặc vuông', () => {
    const error = fail('foo(1)');
    expect(error.message).toContain('không được hỗ trợ');
    expect(error.position).toBe(1);
    expect(fail('gia_tri + 1').message).toContain('không được hỗ trợ');
  });

  it('thiếu hoặc thừa đối số', () => {
    expect(fail('round(1)').message).toContain('cần đúng 2 đối số');
    expect(fail('abs()').message).toContain('cần đúng 1 đối số');
    expect(fail('abs(1, 2)').message).toContain('cần đúng 1 đối số');
    expect(fail('min()').message).toContain('ít nhất 1');
    const trailing = fail('round(1,)');
    expect(trailing.position).toBe(9);
  });

  it('thiếu toán hạng và thiếu phép tính', () => {
    expect(fail('1 +').message).toContain('kết thúc đột ngột');
    expect(fail('* 2').message).toContain('Thiếu giá trị');
    expect(fail('1 2').message).toContain('Không mong đợi “2”');
    expect(fail('1 + +2').message).toContain('Thiếu giá trị');
  });

  it('công thức trống', () => {
    expect(fail('').message).toContain('trống');
    expect(fail('   ').message).toContain('trống');
  });

  it('vượt 500 ký tự', () => {
    const error = fail('1'.repeat(PROCEDURE_FORMULA_MAX_LENGTH + 1));
    expect(error.message).toContain(`vượt giới hạn ${PROCEDURE_FORMULA_MAX_LENGTH}`);
    expect(parseFormula('1'.repeat(PROCEDURE_FORMULA_MAX_LENGTH)).ok).toBe(true);
  });

  it('vượt độ sâu 20', () => {
    const nested = (depth: number) => `${'('.repeat(depth)}1${')'.repeat(depth)}`;
    expect(parseFormula(nested(PROCEDURE_FORMULA_MAX_DEPTH)).ok).toBe(true);
    expect(fail(nested(PROCEDURE_FORMULA_MAX_DEPTH + 1)).message).toContain('lồng quá sâu');
    const calls = `${'abs('.repeat(PROCEDURE_FORMULA_MAX_DEPTH + 1)}1${')'.repeat(PROCEDURE_FORMULA_MAX_DEPTH + 1)}`;
    expect(fail(calls).message).toContain('lồng quá sâu');
  });

  it('biến sai dạng', () => {
    expect(fail('[a b]').message).toContain('không hợp lệ');
    expect(fail('[a').message).toContain('Thiếu dấu “]”');
    expect(fail('[a.b.c]').message).toContain('không hợp lệ');
    expect(fail('[]').message).toContain('không hợp lệ');
    expect(fail('[1a]').message).toContain('không hợp lệ');
  });

  it('checkFormulaSyntax trả lỗi hoặc undefined', () => {
    expect(checkFormulaSyntax('1 + 2')).toBeUndefined();
    expect(checkFormulaSyntax('1 +')?.position).toBe(4);
  });
});

describe('procedure-formula: từ chối mọi thứ ngoài danh sách cho phép', () => {
  it.each([
    '"abc"',
    "'abc'",
    '[a].b',
    'a.b',
    'constructor(1)',
    'Math.max(1, 2)',
    'eval(1)',
    'process.exit(1)',
    '1e3',
    '1.',
    '1.2.3',
    '2abc',
    '[a] == 1',
    '[a] && 1',
    '`x`',
    '{}',
    '[a]; 1',
    'max(1, 2)()',
    'this',
  ])('từ chối %s', (source) => {
    expect(parseFormula(source).ok).toBe(false);
    expect(ev(source)).toBeUndefined();
  });
});

describe('procedure-formula: danh sách biến', () => {
  it('trích đúng, không trùng, theo thứ tự, phân biệt cấp quy trình và cấp bước', () => {
    expect(getFormulaVariables('[a] + [b.c] * [a] + max([B2.x], 1)')).toEqual([
      { code: 'a' },
      { stepKey: 'b', code: 'c' },
      { stepKey: 'B2', code: 'x' },
    ]);
  });

  it('cho phép khoảng trắng trong ngoặc vuông và mã bước có gạch ngang', () => {
    expect(getFormulaVariables('[ a ] + [B-2.gia_tri]')).toEqual([
      { code: 'a' },
      { stepKey: 'B-2', code: 'gia_tri' },
    ]);
  });

  it('công thức sai cú pháp: danh sách rỗng', () => {
    expect(getFormulaVariables('[a] +')).toEqual([]);
  });

  it('biến cấp quy trình và cấp bước cùng mã là hai biến khác nhau', () => {
    expect(ev('[x] + [B1.x]', { x: 1, 'B1.x': 10 })).toBe(11);
  });
});

describe('procedure-formula: cache parse', () => {
  it('cùng chuỗi cho cùng một kết quả đã parse', () => {
    expect(parseFormula('1 + 1')).toBe(parseFormula('1 + 1'));
  });
});

describe('procedure-formula: describeFormula', () => {
  it('viết lại gọn, ngoặc chỉ giữ chỗ cần', () => {
    expect(describeFormula('1+2*3')).toBe('1 + 2 × 3');
    expect(describeFormula('(1+2)*3')).toBe('(1 + 2) × 3');
    expect(describeFormula('1 - (2 - 3)')).toBe('1 - (2 - 3)');
    expect(describeFormula('(1 - 2) - 3')).toBe('1 - 2 - 3');
    expect(describeFormula('2^3^2')).toBe('2 ^ 3 ^ 2');
    expect(describeFormula('(2^3)^2')).toBe('(2 ^ 3) ^ 2');
    expect(describeFormula('-(1+2)')).toBe('-(1 + 2)');
    expect(describeFormula('10/4%3')).toBe('10 ÷ 4 % 3');
    expect(describeFormula('max([a],2)')).toBe('max([a], 2)');
  });

  it('số theo kiểu Việt Nam và biến theo tên', () => {
    expect(describeFormula('[a]*1.1')).toBe('[a] × 1,1');
    expect(describeFormula('[b.gia]*2', (variable) => (variable.stepKey === 'b' ? 'Giá báo' : undefined))).toBe(
      '[Giá báo] × 2',
    );
    expect(describeFormula('[a] + [x]', (variable) => (variable.code === 'a' ? 'Tên A' : undefined))).toBe(
      '[Tên A] + [x]',
    );
  });

  it('sai cú pháp trả nguyên chuỗi', () => {
    expect(describeFormula(' 1 + ')).toBe('1 +');
  });
});

describe('procedure-formula: classifyFormulaOperand', () => {
  it('phân loại Giá trị, Biến, Công thức', () => {
    expect(classifyFormulaOperand(undefined)).toBe('value');
    expect(classifyFormulaOperand('')).toBe('value');
    expect(classifyFormulaOperand('5')).toBe('value');
    expect(classifyFormulaOperand('-2.5')).toBe('value');
    expect(classifyFormulaOperand('[a]')).toBe('variable');
    expect(classifyFormulaOperand(' [a.b] ')).toBe('variable');
    expect(classifyFormulaOperand('[a] + 1')).toBe('formula');
    expect(classifyFormulaOperand('1 + 2')).toBe('formula');
    expect(classifyFormulaOperand('1 +')).toBe('formula');
  });
});
