import type {
  ProcedureAttributeDefinition,
  ProcedureFormulaConditionRule,
  ProcedureSimpleConditionRule,
} from '@enterprise-platform/contracts-procedure-engine';
import {
  FORMULA_RULE_OPERATORS,
  changeFormulaOperator,
  formulaInputError,
  formulaVariableChoices,
  insertAtCursor,
  newFormulaRule,
  operandModeOf,
  parseSampleNumber,
  setFormulaSide,
  simpleToFormulaRule,
  switchOperandText,
  trialFormula,
  type FormulaSourceChoice,
} from './formula-rule-model';

const definitionOf = (code: string, type: ProcedureAttributeDefinition['type']): ProcedureAttributeDefinition => ({
  id: code,
  code,
  name: `Tên ${code}`,
  type,
  required: true,
});

const sources: FormulaSourceChoice[] = [
  { value: 'process:gia', ref: { scope: 'process', code: 'gia' }, definition: definitionOf('gia', 'money'), label: 'Giá', description: 'Thuộc tính quy trình' },
  { value: 'process:ten', ref: { scope: 'process', code: 'ten' }, definition: definitionOf('ten', 'text'), label: 'Tên', description: '' },
  { value: 'step:s1:phi', ref: { scope: 'step', stepId: 's1', code: 'phi' }, definition: definitionOf('phi', 'percent'), label: 'Phí', description: 'Bước 1' },
  { value: 'step:s9:x', ref: { scope: 'step', stepId: 's9', code: 'x' }, definition: definitionOf('x', 'number'), label: 'X', description: '' },
];

describe('formulaVariableChoices', () => {
  it('chỉ lấy thuộc tính số/tiền/phần trăm; biến cấp bước mang mã bước', () => {
    const choices = formulaVariableChoices(sources, (id) => (id === 's1' ? 'B1' : undefined));
    expect(choices.map((choice) => choice.token)).toEqual(['[gia]', '[B1.phi]']);
    expect(choices[1]).toMatchObject({ label: 'Phí', sourceValue: 'step:s1:phi', variable: { stepKey: 'B1', code: 'phi' } });
  });
});

describe('insertAtCursor', () => {
  it('chèn đúng vị trí con trỏ', () => {
    expect(insertAtCursor('1 + 2', 4, 4, '[gia]')).toEqual({ text: '1 + [gia]2', cursor: 9 });
    expect(insertAtCursor('', 0, 0, '[gia]')).toEqual({ text: '[gia]', cursor: 5 });
  });

  it('thay vùng đang chọn', () => {
    expect(insertAtCursor('1 + abc', 4, 7, '[gia]')).toEqual({ text: '1 + [gia]', cursor: 9 });
  });

  it('không có con trỏ thì chèn cuối; vị trí ngoài phạm vi được kẹp lại', () => {
    expect(insertAtCursor('a', undefined, undefined, 'b')).toEqual({ text: 'ab', cursor: 2 });
    expect(insertAtCursor('ab', 99, 99, 'c')).toEqual({ text: 'abc', cursor: 3 });
  });
});

describe('chuyển luật đơn giản sang công thức', () => {
  const rule: ProcedureSimpleConditionRule = {
    id: 'r1',
    attribute: { scope: 'process', code: 'gia' },
    operator: 'between',
    value: 100,
    valueTo: 200,
  };

  it('giữ id, phép so sánh, biến ở vế trái và giá trị ở vế phải', () => {
    const variable = formulaVariableChoices(sources, () => undefined)[0];
    expect(simpleToFormulaRule(rule, variable)).toEqual({
      id: 'r1',
      kind: 'formula',
      operator: 'between',
      left: '[gia]',
      right: '100',
      rightTo: '200',
    });
  });

  it('phép so sánh không dành cho số thì đổi về gte; empty bỏ các vế phải', () => {
    expect(simpleToFormulaRule({ ...rule, operator: 'is', value: 'a' }, undefined).operator).toBe('gte');
    expect(simpleToFormulaRule({ ...rule, operator: 'empty' }, undefined)).toEqual({
      id: 'r1',
      kind: 'formula',
      operator: 'empty',
      left: '',
    });
  });
});

describe('sửa luật công thức', () => {
  it('luật mới có phép gte và hai vế trống', () => {
    expect(newFormulaRule('n')).toEqual({ id: 'n', kind: 'formula', operator: 'gte', left: '', right: '' });
  });

  it('đổi phép so sánh giữ đúng các vế cần', () => {
    const rule: ProcedureFormulaConditionRule = { id: 'r', kind: 'formula', operator: 'gt', left: '[a]', right: '1' };
    expect(changeFormulaOperator(rule, 'between')).toEqual({ ...rule, operator: 'between', rightTo: '' });
    expect(changeFormulaOperator({ ...rule, operator: 'between', rightTo: '5' }, 'lt')).toEqual({ ...rule, operator: 'lt' });
    expect(changeFormulaOperator(rule, 'empty')).toEqual({ id: 'r', kind: 'formula', operator: 'empty', left: '[a]' });
  });

  it('setFormulaSide sửa đúng một vế', () => {
    const rule = newFormulaRule('r');
    expect(setFormulaSide(rule, 'left', '[a]').left).toBe('[a]');
    expect(setFormulaSide(rule, 'right', '2').right).toBe('2');
    expect(setFormulaSide(rule, 'rightTo', '3').rightTo).toBe('3');
  });

  it('chỉ có các phép so sánh số', () => {
    expect(FORMULA_RULE_OPERATORS).toEqual(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'empty', 'not_empty']);
  });
});

describe('chế độ nhập của một vế: Giá trị | Biến | Công thức', () => {
  it('suy chế độ từ chuỗi', () => {
    expect(operandModeOf('')).toBe('value');
    expect(operandModeOf('12.5')).toBe('value');
    expect(operandModeOf('[gia]')).toBe('variable');
    expect(operandModeOf('[gia] * 2')).toBe('formula');
  });

  it('đổi chế độ giữ nội dung còn hợp, xoá nội dung không hợp', () => {
    expect(switchOperandText('[gia] * 2', 'formula')).toBe('[gia] * 2');
    expect(switchOperandText('[gia]', 'formula')).toBe('[gia]');
    expect(switchOperandText('5', 'formula')).toBe('5');
    expect(switchOperandText('5', 'value')).toBe('5');
    expect(switchOperandText('[gia]', 'variable')).toBe('[gia]');
    expect(switchOperandText('[gia] * 2', 'variable')).toBe('');
    expect(switchOperandText('[gia] * 2', 'value')).toBe('');
    expect(switchOperandText('5', 'variable')).toBe('');
    expect(switchOperandText('', 'value')).toBe('');
  });
});

describe('formulaInputError: báo lỗi ngay khi gõ', () => {
  const allowed = new Set(['[gia]', '[B1.phi]']);

  it('ô trống hoặc công thức đúng: không lỗi', () => {
    expect(formulaInputError('', allowed)).toBeUndefined();
    expect(formulaInputError('[gia] * 2 + [B1.phi]', allowed)).toBeUndefined();
  });

  it('lỗi cú pháp tiếng Việt kèm vị trí', () => {
    expect(formulaInputError('[gia] * (2 +', allowed)).toMatch(/^Vị trí \d+: /);
    expect(formulaInputError('[gia] $ 2', allowed)).toContain('Ký tự “$”');
  });

  it('biến ngoài danh sách dùng được', () => {
    expect(formulaInputError('[ten] + 1', allowed)).toContain('[ten] không dùng được');
    expect(formulaInputError('[B2.phi]', allowed)).toContain('[B2.phi] không dùng được');
  });
});

describe('thử nhanh', () => {
  it('tính đúng kết quả với giá trị mẫu (chấp nhận dấu phẩy thập phân)', () => {
    expect(trialFormula('[gia] * 1.1 + [B1.phi]', { '[gia]': '1000', '[B1.phi]': '5' })).toEqual({
      status: 'ok',
      value: 1105,
      message: 'Kết quả: 1.105',
    });
    expect(trialFormula('[gia] / 4', { '[gia]': '10,5' }).value).toBe(2.625);
    expect(trialFormula('0.1 + 0.2', {}).value).toBe(0.3);
  });

  it('thiếu mẫu hoặc chia 0: chưa tính được', () => {
    expect(trialFormula('[gia] * 2', {}).status).toBe('empty');
    expect(trialFormula('[gia] * 2', { '[gia]': 'abc' }).status).toBe('empty');
    expect(trialFormula('1 / [gia]', { '[gia]': '0' }).status).toBe('empty');
  });

  it('công thức sai cú pháp: báo lỗi', () => {
    const result = trialFormula('1 +', {});
    expect(result.status).toBe('error');
    expect(result.message).toContain('Vị trí 4');
  });

  it('parseSampleNumber', () => {
    expect(parseSampleNumber(' 3,5 ')).toBe(3.5);
    expect(parseSampleNumber('')).toBeUndefined();
    expect(parseSampleNumber(undefined)).toBeUndefined();
    expect(parseSampleNumber('x')).toBeUndefined();
  });
});
