import {
  attributeValueKey,
  conditionRuleAttributeRefs,
  describeConditionRule,
  evaluateConditionGroup,
  evaluateConditionRule,
  evaluateFormulaRule,
  findBranchOverlaps,
  formulaVariableRef,
  selectGatewayBranch,
  type ProcedureAttributeLookup,
  type ProcedureStepKeyResolver,
} from './procedure-condition.js';
import type {
  ProcedureAttributeValue,
  ProcedureFormulaConditionRule,
  ProcedureGatewayDefinition,
  ProcedureSimpleConditionRule,
} from './procedure-flow.types.js';

const money = (value: number): ProcedureAttributeValue => ({ type: 'money', value });
const num = (value: number): ProcedureAttributeValue => ({ type: 'number', value });

/** Giá trị theo khoá `process:<mã>` hoặc `step:<id bước>:<mã>`. */
const lookupOf =
  (values: Record<string, ProcedureAttributeValue>): ProcedureAttributeLookup =>
  (ref) =>
    values[attributeValueKey(ref)];

const resolveStepKey: ProcedureStepKeyResolver = (key) => ({ B1: 'step-1', B2: 'step-2' })[key.toUpperCase()];

const formula = (partial: Partial<ProcedureFormulaConditionRule>): ProcedureFormulaConditionRule => ({
  id: 'f1',
  kind: 'formula',
  operator: 'eq',
  left: '',
  ...partial,
});

const simple = (partial: Partial<ProcedureSimpleConditionRule>): ProcedureSimpleConditionRule => ({
  id: 's1',
  attribute: { scope: 'process', code: 'x' },
  operator: 'eq',
  ...partial,
});

const gatewayWith = (
  rules: Record<string, ProcedureFormulaConditionRule | ProcedureSimpleConditionRule>,
): ProcedureGatewayDefinition => ({
  id: 'g1',
  key: 'G1',
  name: 'Theo giá trị',
  type: 'exclusive',
  afterStepId: 'step-1',
  branches: [
    ...Object.entries(rules).map(([key, rule]) => ({
      id: key,
      key: key.toUpperCase(),
      label: `Nhánh ${key}`,
      isDefault: false,
      condition: { combinator: 'and' as const, rules: [rule] },
      stepIds: [],
    })),
    { id: 'mac_dinh', key: 'MD', label: 'Mặc định', isDefault: true, stepIds: [] },
  ],
});

describe('rule đơn giản (không kind): chạy y như trước', () => {
  it('khoảng nửa mở, giá trị trống, danh sách chọn', () => {
    const between = simple({ operator: 'between', value: 100, valueTo: 200 });
    expect(evaluateConditionRule(between, money(100))).toBe(true);
    expect(evaluateConditionRule(between, money(200))).toBe(false);
    expect(evaluateConditionRule(simple({ operator: 'lt', value: 10 }), undefined)).toBe(false);
    expect(evaluateConditionRule(simple({ operator: 'empty' }), undefined)).toBe(true);
    expect(evaluateConditionRule(simple({ operator: 'in', value: ['a', 'b'] }), { type: 'select', value: 'b' })).toBe(true);
  });

  it('evaluateConditionGroup không thêm computedLeft/Right cho rule đơn giản', () => {
    const group = { combinator: 'and' as const, rules: [simple({ operator: 'gt', value: 5 })] };
    const result = evaluateConditionGroup(group, lookupOf({ 'process:x': num(6) }));
    expect(result).toStrictEqual({ matched: true, rules: [{ ruleId: 's1', matched: true }] });
  });

  it('rule có kind: simple cũng chạy như đơn giản', () => {
    const rule = simple({ kind: 'simple', operator: 'gte', value: 5 });
    expect(evaluateConditionGroup({ combinator: 'and', rules: [rule] }, lookupOf({ 'process:x': num(5) })).matched).toBe(true);
  });

  it('findBranchOverlaps vẫn bắt chồng lấn giữa các rule đơn giản', () => {
    const gateway = gatewayWith({
      n1: simple({ id: 'r1', operator: 'gte', value: 100 }),
      n2: simple({ id: 'r2', operator: 'gte', value: 200 }),
    });
    expect(findBranchOverlaps(gateway)).toEqual([{ branchId: 'n2', overlapsBranchId: 'n1', shadowed: true }]);
  });
});

describe('rule công thức: so sánh', () => {
  it('biến với biến: [a] < [b]', () => {
    const rule = formula({ operator: 'lt', left: '[a]', right: '[b]' });
    expect(evaluateFormulaRule(rule, lookupOf({ 'process:a': num(5), 'process:b': num(10) })).matched).toBe(true);
    expect(evaluateFormulaRule(rule, lookupOf({ 'process:a': num(10), 'process:b': num(5) })).matched).toBe(false);
    expect(evaluateFormulaRule(rule, lookupOf({ 'process:a': num(5), 'process:b': num(5) })).matched).toBe(false);
  });

  it('công thức hai vế: [a] * 1.1 >= [b] + 100', () => {
    const rule = formula({ operator: 'gte', left: '[a] * 1.1', right: '[b] + 100' });
    const at = (a: number, b: number) => evaluateFormulaRule(rule, lookupOf({ 'process:a': money(a), 'process:b': money(b) }));
    expect(at(1000, 1000).matched).toBe(true);
    expect(at(1000, 1000)).toEqual({ matched: true, computedLeft: 1100, computedRight: 1100 });
    expect(at(900, 1000).matched).toBe(false);
  });

  it('eq, neq, gt, lte đúng sau làm tròn', () => {
    const values = lookupOf({ 'process:a': num(0.1), 'process:b': num(0.2) });
    expect(evaluateFormulaRule(formula({ operator: 'eq', left: '[a] + [b]', right: '0.3' }), values).matched).toBe(true);
    expect(evaluateFormulaRule(formula({ operator: 'neq', left: '[a] + [b]', right: '0.3' }), values).matched).toBe(false);
    expect(evaluateFormulaRule(formula({ operator: 'gt', left: '[b]', right: '[a]' }), values).matched).toBe(true);
    expect(evaluateFormulaRule(formula({ operator: 'lte', left: '[b]', right: '[a]' }), values).matched).toBe(false);
  });

  it('between với rightTo là công thức (nửa mở: gồm cận dưới, không gồm cận trên)', () => {
    const rule = formula({ operator: 'between', left: '[a]', right: '[b] * 2', rightTo: '[b] * 3' });
    const at = (a: number) => evaluateFormulaRule(rule, lookupOf({ 'process:a': num(a), 'process:b': num(10) })).matched;
    expect(at(20)).toBe(true);
    expect(at(25)).toBe(true);
    expect(at(30)).toBe(false);
    expect(at(19)).toBe(false);
    expect(evaluateFormulaRule(formula({ operator: 'between', left: '1', right: '0' }), lookupOf({})).matched).toBe(false);
  });

  it('phần trăm là số thô: 5% = 5', () => {
    const rule = formula({ operator: 'eq', left: '[p] * 2', right: '10' });
    expect(evaluateFormulaRule(rule, lookupOf({ 'process:p': { type: 'percent', value: 5 } })).matched).toBe(true);
  });

  it('biến cấp bước cần resolveStepKey; không phân giải được thì trống', () => {
    const rule = formula({ operator: 'gt', left: '[B1.gia]', right: '10' });
    const values = lookupOf({ 'step:step-1:gia': money(11) });
    expect(evaluateFormulaRule(rule, values, resolveStepKey).matched).toBe(true);
    expect(evaluateFormulaRule(rule, values).matched).toBe(false);
    expect(evaluateFormulaRule(formula({ operator: 'gt', left: '[Z9.gia]', right: '10' }), values, resolveStepKey).matched).toBe(false);
  });

  it('biến không phải số (văn bản, chọn, ngày) coi là trống', () => {
    const rule = formula({ operator: 'gt', left: '[t]', right: '1' });
    expect(evaluateFormulaRule(rule, lookupOf({ 'process:t': { type: 'text', value: '5' } })).matched).toBe(false);
    expect(evaluateFormulaRule(rule, lookupOf({ 'process:t': { type: 'boolean', value: true } })).matched).toBe(false);
  });
});

describe('rule công thức: empty / not_empty và giá trị không tính được', () => {
  it('empty / not_empty nghĩa là tính ra được hay không', () => {
    const values = (b: number) => lookupOf({ 'process:a': num(4), 'process:b': num(b) });
    const empty = formula({ operator: 'empty', left: '[a] / [b]' });
    const notEmpty = formula({ operator: 'not_empty', left: '[a] / [b]' });
    expect(evaluateFormulaRule(empty, values(0)).matched).toBe(true);
    expect(evaluateFormulaRule(notEmpty, values(0)).matched).toBe(false);
    expect(evaluateFormulaRule(empty, values(2))).toEqual({ matched: false, computedLeft: 2 });
    expect(evaluateFormulaRule(notEmpty, values(2)).matched).toBe(true);
    expect(evaluateFormulaRule(empty, lookupOf({})).matched).toBe(true);
  });

  it('biến trống hoặc chia 0: rule false, vế không tính được không có computed (vế phải vẫn ghi)', () => {
    const rule = formula({ operator: 'gt', left: '[a] / [b]', right: '1' });
    expect(evaluateFormulaRule(rule, lookupOf({ 'process:a': num(4) }))).toEqual({ matched: false, computedRight: 1 });
    expect(evaluateFormulaRule(rule, lookupOf({ 'process:a': num(4), 'process:b': num(0) }))).toEqual({ matched: false, computedRight: 1 });
  });

  it('vế phải không tính được: false nhưng vẫn ghi computedLeft', () => {
    const rule = formula({ operator: 'gt', left: '[a]', right: '[b]' });
    expect(evaluateFormulaRule(rule, lookupOf({ 'process:a': num(4) }))).toEqual({ matched: false, computedLeft: 4 });
  });

  it('công thức sai cú pháp hoặc thiếu vế phải: false', () => {
    expect(evaluateFormulaRule(formula({ operator: 'gt', left: '[a] +', right: '1' }), lookupOf({ 'process:a': num(4) })).matched).toBe(false);
    expect(evaluateFormulaRule(formula({ operator: 'gt', left: '[a]' }), lookupOf({ 'process:a': num(4) })).matched).toBe(false);
  });

  it('phép so sánh không dành cho số: false', () => {
    expect(evaluateFormulaRule(formula({ operator: 'in', left: '1', right: '1' }), lookupOf({})).matched).toBe(false);
  });
});

describe('selectGatewayBranch với rule công thức', () => {
  const gateway = (): ProcedureGatewayDefinition =>
    gatewayWith({
      n1: formula({ id: 'r1', operator: 'gt', left: '[a] * 2', right: '[B1.gia] + [c]' }),
      n2: simple({ id: 'r2', attribute: { scope: 'process', code: 'a' }, operator: 'gt', value: 0 }),
    });

  it('inputs chứa mọi biến trong công thức (không trùng); branchResults có computedLeft/Right', () => {
    const values = lookupOf({
      'process:a': num(10),
      'process:c': num(1),
      'step:step-1:gia': money(15),
    });
    const selection = selectGatewayBranch(gateway(), values, resolveStepKey);
    expect(selection?.branch.id).toBe('n1');
    expect(selection?.usedDefault).toBe(false);
    expect(selection?.inputs.map((input) => attributeValueKey(input.ref)).sort()).toEqual([
      'process:a',
      'process:c',
      'step:step-1:gia',
    ]);
    expect(selection?.inputs.find((input) => input.ref.scope === 'step')?.value).toEqual(money(15));
    expect(selection?.branchResults[0]?.rules[0]).toEqual({
      ruleId: 'r1',
      matched: true,
      computedLeft: 20,
      computedRight: 16,
    });
  });

  it('biến trống: rule false, nhánh rơi về nhánh khác hoặc mặc định', () => {
    const onlyFormula = gatewayWith({
      n1: formula({ id: 'r1', operator: 'gt', left: '[a] / [b]', right: '1' }),
    });
    const selection = selectGatewayBranch(onlyFormula, lookupOf({ 'process:a': num(4) }));
    expect(selection?.branch.id).toBe('mac_dinh');
    expect(selection?.usedDefault).toBe(true);
    expect(selection?.branchResults[0]?.matched).toBe(false);
  });

  it('chia 0: rơi về mặc định', () => {
    const onlyFormula = gatewayWith({
      n1: formula({ id: 'r1', operator: 'gt', left: '[a] / [b]', right: '1' }),
    });
    const selection = selectGatewayBranch(onlyFormula, lookupOf({ 'process:a': num(4), 'process:b': num(0) }));
    expect(selection?.usedDefault).toBe(true);
  });

  it('biến cấp bước không phân giải được thì không vào inputs và rule false', () => {
    const selection = selectGatewayBranch(gateway(), lookupOf({ 'process:a': num(10), 'process:c': num(1) }));
    expect(selection?.inputs.some((input) => input.ref.scope === 'step')).toBe(false);
    expect(selection?.branch.id).toBe('n2');
  });
});

describe('findBranchOverlaps bỏ qua rule công thức', () => {
  it('hai nhánh công thức giống hệt nhau không bị báo', () => {
    const gateway = gatewayWith({
      n1: formula({ id: 'r1', operator: 'gte', left: '[a]', right: '100' }),
      n2: formula({ id: 'r2', operator: 'gte', left: '[a]', right: '200' }),
    });
    expect(findBranchOverlaps(gateway)).toEqual([]);
  });

  it('nhánh công thức xen với nhánh đơn giản không làm báo sai', () => {
    const gateway = gatewayWith({
      n1: simple({ id: 'r1', operator: 'gte', value: 100 }),
      n2: formula({ id: 'r2', operator: 'gte', left: '[x]', right: '200' }),
    });
    expect(findBranchOverlaps(gateway)).toEqual([]);
  });

  it('nhánh trộn rule đơn giản và công thức bị bỏ qua', () => {
    const base = gatewayWith({ n1: simple({ id: 'r1', operator: 'gte', value: 100 }) });
    const mixed: ProcedureGatewayDefinition = {
      ...base,
      branches: [
        ...base.branches.filter((branch) => !branch.isDefault),
        {
          id: 'n2',
          key: 'N2',
          label: 'Trộn',
          isDefault: false,
          condition: {
            combinator: 'and',
            rules: [
              simple({ id: 'r2', operator: 'gte', value: 200 }),
              formula({ id: 'r3', operator: 'gt', left: '[a]', right: '1' }),
            ],
          },
          stepIds: [],
        },
        ...base.branches.filter((branch) => branch.isDefault),
      ],
    };
    expect(findBranchOverlaps(mixed)).toEqual([]);
  });
});

describe('describeConditionRule với rule công thức', () => {
  it('hiện công thức dễ đọc', () => {
    expect(describeConditionRule(formula({ operator: 'gte', left: '[a]*1.1', right: '[b]+100' }))).toBe(
      '[a] × 1,1 ≥ [b] + 100',
    );
    expect(describeConditionRule(formula({ operator: 'lt', left: '[a]', right: '[b]' }))).toBe('[a] < [b]');
  });

  it('dùng tên biến khi có labeler', () => {
    const labeler = (variable: { code: string }) => (variable.code === 'a' ? 'Giá báo' : undefined);
    expect(describeConditionRule(formula({ operator: 'gt', left: '[a]*2', right: '100' }), undefined, labeler)).toBe(
      '[Giá báo] × 2 > 100',
    );
  });

  it('between, empty, not_empty', () => {
    expect(describeConditionRule(formula({ operator: 'between', left: '[a]', right: '1', rightTo: '5' }))).toBe(
      '[a] ≥ 1 và < 5',
    );
    expect(describeConditionRule(formula({ operator: 'empty', left: '[a]/[b]' }))).toBe('[a] ÷ [b] không tính ra được');
    expect(describeConditionRule(formula({ operator: 'not_empty', left: '[a]/[b]' }))).toBe('[a] ÷ [b] tính ra được');
  });

  it('rule đơn giản không đổi', () => {
    expect(describeConditionRule(simple({ operator: 'gte', value: 5 }))).toBe('x ≥ 5');
  });
});

describe('conditionRuleAttributeRefs / formulaVariableRef', () => {
  it('rule đơn giản: đúng một thuộc tính', () => {
    expect(conditionRuleAttributeRefs(simple({}))).toEqual([{ scope: 'process', code: 'x' }]);
  });

  it('rule công thức: mọi biến ở cả ba vế', () => {
    const rule = formula({ operator: 'between', left: '[a]', right: '[B1.b]', rightTo: '[B2.c] + [a]' });
    expect(conditionRuleAttributeRefs(rule, resolveStepKey)).toEqual([
      { scope: 'process', code: 'a' },
      { scope: 'step', stepId: 'step-1', code: 'b' },
      { scope: 'step', stepId: 'step-2', code: 'c' },
      { scope: 'process', code: 'a' },
    ]);
  });

  it('biến cấp bước không phân giải được thì bỏ', () => {
    expect(formulaVariableRef({ stepKey: 'B1', code: 'x' })).toBeUndefined();
    expect(formulaVariableRef({ stepKey: 'b1', code: 'x' }, resolveStepKey)).toEqual({
      scope: 'step',
      stepId: 'step-1',
      code: 'x',
    });
  });
});
