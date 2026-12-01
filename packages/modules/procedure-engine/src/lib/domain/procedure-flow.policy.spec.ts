import type {
  ProcedureAttributeDefinition,
  ProcedureConditionRule,
  ProcedureDefinition,
  ProcedureFormulaConditionRule,
  ProcedureGatewayDefinition,
  ProcedureStepDefinition,
} from '@enterprise-platform/contracts-procedure-engine';
import {
  collectFlowIssues,
  resolveGatewayStepReferences,
  validateGatewaysDraft,
} from './procedure-flow.policy.js';

const attribute = (
  code: string,
  type: ProcedureAttributeDefinition['type'],
  extra: Partial<ProcedureAttributeDefinition> = {},
): ProcedureAttributeDefinition => ({ id: `attr-${code}`, code, name: `Tên ${code}`, type, required: true, ...extra });

const step = (
  id: string,
  key: string,
  order: number,
  attributes: ProcedureAttributeDefinition[] = [],
): ProcedureStepDefinition => ({ id, key, order, name: `Bước ${key}`, attributes, assignments: [] });

const formula = (partial: Partial<ProcedureFormulaConditionRule>): ProcedureFormulaConditionRule => ({
  id: 'r1',
  kind: 'formula',
  operator: 'gt',
  left: '[ty_le]',
  right: '1',
  ...partial,
});

/**
 * B1 (có gia) -> rẽ nhánh -> nhánh N1 gồm B2 (có phi) -> B3 (điểm hợp).
 * Thuộc tính quy trình: ty_le (phần trăm), tuy_chon (số, không bắt buộc), ten (văn bản).
 */
function definition(rules: ProcedureConditionRule[], combinator: 'and' | 'or' = 'and'): ProcedureDefinition {
  const gateway: ProcedureGatewayDefinition = {
    id: 'g1',
    key: 'G1',
    name: 'Theo giá trị',
    type: 'exclusive',
    afterStepId: 's1',
    branches: [
      { id: 'n1', key: 'N1', label: 'Lớn', isDefault: false, condition: { combinator, rules }, stepIds: ['s2'] },
      { id: 'md', key: 'MD', label: 'Ngược lại', isDefault: true, stepIds: [] },
    ],
  };
  return {
    id: 'def',
    code: 'DEF',
    name: 'Quy trình thử',
    kind: 'process',
    status: 'draft',
    versionNumber: 1,
    steps: [
      step('s1', 'B1', 1, [attribute('gia', 'money')]),
      step('s2', 'B2', 2, [attribute('phi', 'money')]),
      step('s3', 'B3', 3),
    ],
    attributes: [
      attribute('ty_le', 'percent'),
      attribute('tuy_chon', 'number', { required: false }),
      attribute('ten', 'text'),
      attribute('co_gioi_han', 'number', { entryStepKeys: ['B3'] }),
    ],
    gateways: [gateway],
    createdAt: '2026-11-30T00:00:00.000Z',
    updatedAt: '2026-11-30T00:00:00.000Z',
  };
}

/** Chỉ các vấn đề của nhánh N1: phần còn lại của fixture không thuộc phạm vi kiểm tra ở đây. */
function issuesOf(rule: ProcedureFormulaConditionRule) {
  const report = collectFlowIssues(definition([rule]));
  return {
    errors: report.errors.filter((issue) => issue.branchId === 'n1').map((issue) => issue.message),
    warnings: report.warnings.filter((issue) => issue.branchId === 'n1').map((issue) => issue.message),
  };
}

describe('collectFlowIssues: luật công thức lúc công bố', () => {
  it('công thức hợp lệ: không lỗi', () => {
    expect(issuesOf(formula({ left: '[ty_le] * [B1.gia] + 100', right: 'max([ty_le], 2)' })).errors).toEqual([]);
    expect(issuesOf(formula({ operator: 'between', left: '[B1.gia]', right: '1', rightTo: '[ty_le] * 1000' })).errors).toEqual([]);
    expect(issuesOf(formula({ operator: 'not_empty', left: '[B1.gia] / [ty_le]', right: undefined })).errors).toEqual([]);
  });

  it('so sánh biến với biến hợp lệ', () => {
    expect(issuesOf(formula({ operator: 'lt', left: '[ty_le]', right: '[B1.gia]' })).errors).toEqual([]);
  });

  it('biến cấp quy trình không tồn tại: lỗi', () => {
    const { errors } = issuesOf(formula({ left: '[khong_co] * 2' }));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('[khong_co]');
    expect(errors[0]).toContain('không tồn tại');
  });

  it('biến cấp bước không tồn tại hoặc bước không tồn tại: lỗi', () => {
    expect(issuesOf(formula({ left: '[B1.khong_co]' })).errors[0]).toContain('không tồn tại');
    expect(issuesOf(formula({ left: '[Z9.gia]' })).errors[0]).toContain('bước “Z9” không tồn tại');
  });

  it('mã bước không phân biệt hoa thường', () => {
    expect(issuesOf(formula({ left: '[b1.gia]' })).errors).toEqual([]);
  });

  it('biến sai kiểu (không phải số): lỗi', () => {
    const { errors } = issuesOf(formula({ left: '[ten] + 1' }));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('Văn bản');
    expect(errors[0]).toContain('chỉ nhận Số, Số tiền, Phần trăm');
  });

  it('biến cấp bước ngoài phạm vi (bước nằm trong nhánh): lỗi như rule thường', () => {
    const { errors } = issuesOf(formula({ left: '[B2.phi]' }));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('không chắc chắn đã đi qua');
  });

  it('thuộc tính chỉ nhập ở bước chưa chắc đã qua: lỗi', () => {
    const { errors } = issuesOf(formula({ left: '[co_gioi_han]' }));
    expect(errors[0]).toContain('không có bước nhập nào');
  });

  it('công thức không parse được: lỗi kèm vị trí', () => {
    const { errors } = issuesOf(formula({ left: '[ty_le] + * 2' }));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('vế trái sai cú pháp');
    expect(errors[0]).toMatch(/Vị trí \d+:/);
  });

  it('báo lỗi từng vế riêng', () => {
    const { errors } = issuesOf(formula({ operator: 'between', left: '(1', right: '2 +', rightTo: '$' }));
    expect(errors).toHaveLength(3);
    expect(errors[0]).toContain('vế trái');
    expect(errors[1]).toContain('vế phải');
    expect(errors[2]).toContain('cận trên');
  });

  it('vế còn thiếu: lỗi', () => {
    expect(issuesOf(formula({ left: ' ' })).errors[0]).toContain('vế trái chưa nhập');
    expect(issuesOf(formula({ right: undefined })).errors[0]).toContain('vế phải chưa nhập');
    expect(issuesOf(formula({ operator: 'between', rightTo: undefined })).errors[0]).toContain('cận trên chưa nhập');
  });

  it('vượt 500 ký tự: lỗi kèm giới hạn', () => {
    const { errors } = issuesOf(formula({ left: `[ty_le]${' + 1'.repeat(200)}` }));
    expect(errors[0]).toContain('vượt giới hạn 500');
  });

  it('vượt độ sâu 20: lỗi', () => {
    const left = `${'('.repeat(21)}[ty_le]${')'.repeat(21)}`;
    expect(issuesOf(formula({ left })).errors[0]).toContain('lồng quá sâu');
  });

  it('phép so sánh không dành cho số: lỗi', () => {
    const { errors } = issuesOf(formula({ operator: 'in' }));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('không dùng được với công thức');
  });

  it('cảnh báo khi biến không bắt buộc, một lần cho mỗi biến', () => {
    const { errors, warnings } = issuesOf(formula({ left: '[tuy_chon] + [tuy_chon]', right: '[tuy_chon]' }));
    expect(errors).toEqual([]);
    expect(warnings.filter((message) => message.includes('không bắt buộc'))).toHaveLength(1);
  });

  it('cảnh báo khi công thức không dùng biến nào', () => {
    const { errors, warnings } = issuesOf(formula({ left: '1 + 1', right: '2' }));
    expect(errors).toEqual([]);
    expect(warnings.some((message) => message.includes('không dùng biến nào'))).toBe(true);
  });

  it('không báo chồng lấn cho nhánh công thức', () => {
    const report = collectFlowIssues(definition([formula({ left: '[ty_le]', right: '1' })]));
    expect(report.warnings.some((issue) => issue.message.includes('chồng khoảng') || issue.message.includes('che hoàn toàn'))).toBe(false);
  });

  it('nhánh trộn luật đơn giản và luật công thức: mỗi loại kiểm theo cách của nó', () => {
    const report = collectFlowIssues(
      definition([
        { id: 's', attribute: { scope: 'process', code: 'ty_le' }, operator: 'gt', value: 1 },
        formula({ id: 'f', left: '[khong_co]' }),
      ]),
    );
    const errors = report.errors.filter((issue) => issue.branchId === 'n1');
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain('[khong_co]');
  });
});

describe('validateGatewaysDraft: luật công thức', () => {
  const draft = (rule: unknown): ProcedureGatewayDefinition[] => {
    const base = definition([]).gateways ?? [];
    return base.map((gateway) => ({
      ...gateway,
      branches: gateway.branches.map((branch) =>
        branch.id === 'n1' ? { ...branch, condition: { combinator: 'and' as const, rules: [rule as ProcedureConditionRule] } } : branch,
      ),
    }));
  };

  it('cho lưu nháp công thức còn dở (vế trống, sai cú pháp)', () => {
    expect(() => validateGatewaysDraft(draft(formula({ left: '', right: undefined })))).not.toThrow();
    expect(() => validateGatewaysDraft(draft(formula({ left: '[ty_le] +' })))).not.toThrow();
  });

  it('chặn công thức quá dài hoặc không phải chuỗi', () => {
    expect(() => validateGatewaysDraft(draft(formula({ left: 'a'.repeat(501) })))).toThrow('không vượt quá 500 ký tự');
    expect(() => validateGatewaysDraft(draft({ ...formula({}), right: 5 }))).toThrow('phải là chuỗi');
  });

  it('chặn loại điều kiện lạ', () => {
    expect(() => validateGatewaysDraft(draft({ ...formula({}), kind: 'script' }))).toThrow('không hợp lệ');
  });

  it('luật đơn giản vẫn bị kiểm như cũ', () => {
    expect(() =>
      validateGatewaysDraft(draft({ id: 'x', attribute: { scope: 'process', code: ' ' }, operator: 'eq', value: 1 })),
    ).toThrow('chưa chọn thuộc tính');
  });
});

describe('resolveGatewayStepReferences: luật công thức', () => {
  it('cắt khoảng trắng, cấp id, giữ kind; luật đơn giản vẫn đổi key bước sang id', () => {
    const gateways = definition([]).gateways ?? [];
    const withRules: ProcedureGatewayDefinition[] = gateways.map((gateway) => ({
      ...gateway,
      branches: gateway.branches.map((branch) =>
        branch.id === 'n1'
          ? {
              ...branch,
              condition: {
                combinator: 'and' as const,
                rules: [
                  { id: '', kind: 'formula' as const, operator: 'gt' as const, left: '  [ty_le] * 2 ', right: ' 3 ' },
                  { id: 'x', attribute: { scope: 'step' as const, stepId: 'B1', code: 'gia' }, operator: 'gt' as const, value: 1 },
                ],
              },
            }
          : branch,
      ),
    }));
    let counter = 0;
    const resolved = resolveGatewayStepReferences(
      withRules,
      [
        { id: 's1', key: 'B1' },
        { id: 's2', key: 'B2' },
      ],
      () => `gen-${(counter += 1)}`,
    );
    const rules = resolved?.[0]?.branches[0]?.condition?.rules ?? [];
    expect(rules[0]).toEqual({ id: 'gen-1', kind: 'formula', operator: 'gt', left: '[ty_le] * 2', right: '3' });
    expect(rules[1]).toEqual({
      id: 'x',
      attribute: { scope: 'step', stepId: 's1', code: 'gia' },
      operator: 'gt',
      value: 1,
    });
  });
});
