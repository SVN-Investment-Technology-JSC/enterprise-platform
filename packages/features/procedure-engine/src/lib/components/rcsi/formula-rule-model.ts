import {
  PROCEDURE_OPERATORS_BY_TYPE,
  checkFormulaSyntax,
  classifyFormulaOperand,
  evaluateFormula,
  formatFormulaVariable,
  getFormulaVariables,
  isNumericAttributeType,
  operatorNeedsUpperBound,
  operatorNeedsValue,
  type ProcedureAttributeDefinition,
  type ProcedureAttributeRef,
  type ProcedureConditionOperator,
  type ProcedureFormulaConditionRule,
  type ProcedureFormulaVariable,
  type ProcedureSimpleConditionRule,
} from '@enterprise-platform/contracts-procedure-engine';

/** Logic thuần của ô công thức trong màn cấu hình rẽ nhánh — tách khỏi React để kiểm bằng Jest. */

export type OperandMode = 'value' | 'variable' | 'formula';

export const OPERAND_MODE_LABELS: Readonly<Record<OperandMode, string>> = {
  value: 'Giá trị',
  variable: 'Biến',
  formula: 'Công thức',
};

/** Phép so sánh dùng được với luật công thức: các phép so sánh số. */
export const FORMULA_RULE_OPERATORS: readonly ProcedureConditionOperator[] = PROCEDURE_OPERATORS_BY_TYPE.number;

/** Một biến chọn được trong ô công thức. */
export interface FormulaVariableChoice {
  /** Chuỗi chèn vào công thức: `[ma]` hoặc `[ma_buoc.ma]`. */
  readonly token: string;
  readonly variable: ProcedureFormulaVariable;
  readonly label: string;
  readonly description: string;
  /** Khoá của thuộc tính nguồn trong danh sách chọn thuộc tính (để đổi luật đơn giản sang công thức). */
  readonly sourceValue: string;
}

export interface FormulaSourceChoice {
  readonly value: string;
  readonly ref: ProcedureAttributeRef;
  readonly definition: ProcedureAttributeDefinition;
  readonly label: string;
  readonly description: string;
}

/**
 * Biến dùng được trong công thức: thuộc tính kiểu số/tiền/phần trăm trong số các
 * thuộc tính đã được phép làm điều kiện. Biến cấp bước cần mã bước (`key`).
 */
export function formulaVariableChoices(
  sources: readonly FormulaSourceChoice[],
  stepKeyOf: (stepId: string) => string | undefined,
): FormulaVariableChoice[] {
  const result: FormulaVariableChoice[] = [];
  for (const source of sources) {
    if (!isNumericAttributeType(source.definition.type)) continue;
    let variable: ProcedureFormulaVariable;
    if (source.ref.scope === 'process') {
      variable = { code: source.ref.code };
    } else {
      const stepKey = stepKeyOf(source.ref.stepId);
      if (!stepKey) continue;
      variable = { stepKey, code: source.ref.code };
    }
    result.push({
      token: formatFormulaVariable(variable),
      variable,
      label: source.label,
      description: source.description,
      sourceValue: source.value,
    });
  }
  return result;
}

/** Chèn `insertion` vào vị trí con trỏ (thay vùng đang chọn); trả chuỗi mới và vị trí con trỏ sau khi chèn. */
export function insertAtCursor(
  text: string,
  selectionStart: number | null | undefined,
  selectionEnd: number | null | undefined,
  insertion: string,
): { text: string; cursor: number } {
  const start = Math.min(Math.max(selectionStart ?? text.length, 0), text.length);
  const end = Math.min(Math.max(selectionEnd ?? start, start), text.length);
  return { text: `${text.slice(0, start)}${insertion}${text.slice(end)}`, cursor: start + insertion.length };
}

/** Luật đơn giản (một thuộc tính số so với một số) đổi sang luật công thức tương đương. */
export function simpleToFormulaRule(
  rule: ProcedureSimpleConditionRule,
  variable: FormulaVariableChoice | undefined,
): ProcedureFormulaConditionRule {
  const operator = FORMULA_RULE_OPERATORS.includes(rule.operator) ? rule.operator : 'gte';
  const number = (input: unknown) => (typeof input === 'number' && Number.isFinite(input) ? String(input) : '');
  return {
    id: rule.id,
    kind: 'formula',
    operator,
    left: variable?.token ?? '',
    ...(operatorNeedsValue(operator) ? { right: number(rule.value) } : {}),
    ...(operatorNeedsUpperBound(operator) ? { rightTo: number(rule.valueTo) } : {}),
  };
}

export function newFormulaRule(id: string): ProcedureFormulaConditionRule {
  return { id, kind: 'formula', operator: 'gte', left: '', right: '' };
}

/** Đổi phép so sánh, giữ lại đúng các vế phép mới cần. */
export function changeFormulaOperator(
  rule: ProcedureFormulaConditionRule,
  operator: ProcedureConditionOperator,
): ProcedureFormulaConditionRule {
  return {
    id: rule.id,
    kind: 'formula',
    operator,
    left: rule.left,
    ...(operatorNeedsValue(operator) ? { right: rule.right ?? '' } : {}),
    ...(operatorNeedsUpperBound(operator) ? { rightTo: rule.rightTo ?? '' } : {}),
  };
}

export type FormulaSide = 'left' | 'right' | 'rightTo';

export function setFormulaSide(
  rule: ProcedureFormulaConditionRule,
  side: FormulaSide,
  text: string,
): ProcedureFormulaConditionRule {
  switch (side) {
    case 'left':
      return { ...rule, left: text };
    case 'right':
      return { ...rule, right: text };
    case 'rightTo':
      return { ...rule, rightTo: text };
  }
}

/** Vế đang ở chế độ nào, suy từ chuỗi. */
export function operandModeOf(text: string | undefined): OperandMode {
  return classifyFormulaOperand(text);
}

/**
 * Đổi chế độ nhập của một vế: giữ lại nội dung nếu còn hợp với chế độ mới
 * (số thuần cho "Giá trị", đúng một biến cho "Biến"; "Công thức" nhận mọi thứ),
 * ngược lại xoá để người dùng nhập lại.
 */
export function switchOperandText(text: string, to: OperandMode): string {
  if (to === 'formula') return text;
  if (!text.trim()) return '';
  const current = classifyFormulaOperand(text);
  if (to === 'value') return current === 'value' ? text : '';
  return current === 'variable' ? text : '';
}

/**
 * Lỗi cần báo ngay khi gõ: cú pháp (kèm vị trí) hoặc biến không nằm trong danh
 * sách dùng được. Ô trống không báo lỗi (người dùng chưa gõ).
 */
export function formulaInputError(source: string, allowedTokens: ReadonlySet<string>): string | undefined {
  if (!source.trim()) return undefined;
  const error = checkFormulaSyntax(source);
  if (error) return error.message;
  for (const variable of getFormulaVariables(source)) {
    const token = formatFormulaVariable(variable);
    if (!allowedTokens.has(token)) {
      return `Biến ${token} không dùng được: chỉ chọn được biến kiểu số của quy trình hoặc của bước đứng trước điểm rẽ nhánh.`;
    }
  }
  return undefined;
}

export interface FormulaTrialResult {
  readonly status: 'ok' | 'empty' | 'error';
  readonly value?: number;
  readonly message: string;
}

const resultFormat = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 10 });

/** Giá trị mẫu người dùng gõ (chấp nhận dấu phẩy thập phân); trống hoặc không phải số thì `undefined`. */
export function parseSampleNumber(text: string | undefined): number | undefined {
  const cleaned = (text ?? '').trim().replace(',', '.');
  if (!cleaned) return undefined;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : undefined;
}

/** Thử nhanh: tính công thức với giá trị mẫu, khoá mẫu là `[ma]` / `[ma_buoc.ma]`. */
export function trialFormula(source: string, samples: Readonly<Record<string, string>>): FormulaTrialResult {
  const error = checkFormulaSyntax(source);
  if (error) return { status: 'error', message: error.message };
  const value = evaluateFormula(source, (variable) => parseSampleNumber(samples[formatFormulaVariable(variable)]));
  if (value === undefined) {
    return {
      status: 'empty',
      message: 'Chưa tính được (có biến để trống, chia cho 0 hoặc kết quả không hợp lệ).',
    };
  }
  return { status: 'ok', value, message: `Kết quả: ${resultFormat.format(value)}` };
}
