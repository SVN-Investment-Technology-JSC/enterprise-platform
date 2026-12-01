import {
  PROCEDURE_ATTRIBUTE_TYPE_LABELS,
  PROCEDURE_OPERATORS_BY_TYPE,
  formatFormulaVariable,
  isNumericAttributeType,
  operatorNeedsUpperBound,
  operatorNeedsValue,
  parseFormula,
  type ProcedureAttributeDefinition,
  type ProcedureAttributeRef,
  type ProcedureDefinition,
  type ProcedureFormulaConditionRule,
  type ProcedureFormulaVariable,
  type ProcedureValidationIssue,
} from '@enterprise-platform/contracts-procedure-engine';

/** Mọi thứ cần biết về chỗ đặt luật để kiểm một luật công thức lúc công bố. */
export interface FormulaRuleContext {
  readonly definition: ProcedureDefinition;
  readonly branchLabel: string;
  readonly gatewayName: string;
  readonly where: { gatewayId: string; branchId: string };
  /** Bước chắc chắn đã đi qua trước điểm rẽ nhánh (kể cả bước đặt gateway). */
  readonly allowedSteps: ReadonlySet<string>;
  readonly findAttribute: (ref: ProcedureAttributeRef) => ProcedureAttributeDefinition | undefined;
}

export interface FormulaRuleIssues {
  readonly errors: ProcedureValidationIssue[];
  readonly warnings: ProcedureValidationIssue[];
}

/**
 * Kiểm một luật công thức: phép so sánh hợp lệ, mỗi vế parse được, mọi biến tồn
 * tại, là số, và (với biến cấp bước hoặc có giới hạn bước nhập) chắc chắn đã có
 * giá trị trước điểm rẽ nhánh — đúng các luật áp cho luật đơn giản.
 */
export function collectFormulaRuleIssues(
  rule: ProcedureFormulaConditionRule,
  context: FormulaRuleContext,
): FormulaRuleIssues {
  const errors: ProcedureValidationIssue[] = [];
  const warnings: ProcedureValidationIssue[] = [];
  const { where, branchLabel, gatewayName } = context;
  const fail = (message: string) =>
    errors.push({ level: 'error', message: `Nhánh “${branchLabel}”, điều kiện công thức: ${message}`, ...where });

  if (!PROCEDURE_OPERATORS_BY_TYPE.number.includes(rule.operator)) {
    fail(`phép so sánh “${rule.operator}” không dùng được với công thức (chỉ dùng được các phép so sánh số).`);
    return { errors, warnings };
  }

  const sides: { label: string; source: string | undefined; required: boolean }[] = [
    { label: 'vế trái', source: rule.left, required: true },
    { label: 'vế phải', source: rule.right, required: operatorNeedsValue(rule.operator) },
    { label: 'cận trên', source: rule.rightTo, required: operatorNeedsUpperBound(rule.operator) },
  ];

  const variables = new Map<string, ProcedureFormulaVariable>();
  let syntaxOk = true;
  for (const side of sides) {
    if (!side.required) continue;
    if (typeof side.source !== 'string' || !side.source.trim()) {
      fail(`${side.label} chưa nhập.`);
      syntaxOk = false;
      continue;
    }
    const parsed = parseFormula(side.source);
    if (!parsed.ok) {
      fail(`${side.label} sai cú pháp. ${parsed.error.message}`);
      syntaxOk = false;
      continue;
    }
    for (const variable of parsed.variables) {
      variables.set(`${variable.stepKey?.trim().toUpperCase() ?? ''}|${variable.code}`, variable);
    }
  }

  const stepByKey = new Map(context.definition.steps.map((step) => [step.key.trim().toUpperCase(), step]));
  const warnedNotRequired = new Set<string>();
  for (const variable of variables.values()) {
    const shown = formatFormulaVariable(variable);
    let ref: ProcedureAttributeRef;
    if (variable.stepKey) {
      const owningStep = stepByKey.get(variable.stepKey.trim().toUpperCase());
      if (!owningStep) {
        fail(`biến ${shown} trỏ tới bước “${variable.stepKey}” không tồn tại.`);
        continue;
      }
      ref = { scope: 'step', stepId: owningStep.id, code: variable.code };
      if (!context.allowedSteps.has(owningStep.id)) {
        fail(
          `biến ${shown} thuộc bước “${owningStep.name}” — bước này không chắc chắn đã đi qua trước điểm rẽ nhánh.`,
        );
        continue;
      }
    } else {
      ref = { scope: 'process', code: variable.code };
    }

    const attribute = context.findAttribute(ref);
    if (!attribute) {
      fail(`biến ${shown} không tồn tại.`);
      continue;
    }
    if (!isNumericAttributeType(attribute.type)) {
      fail(
        `biến ${shown} (“${attribute.name}”) kiểu ${PROCEDURE_ATTRIBUTE_TYPE_LABELS[attribute.type]} không dùng được trong công thức; chỉ nhận Số, Số tiền, Phần trăm.`,
      );
      continue;
    }
    if (ref.scope === 'process') {
      const entryKeys = attribute.entryStepKeys ?? [];
      if (
        entryKeys.length &&
        !context.definition.steps.some((step) => entryKeys.includes(step.key) && context.allowedSteps.has(step.id))
      ) {
        fail(
          `biến ${shown} (“${attribute.name}”) không có bước nhập nào chắc chắn đã đi qua trước điểm rẽ nhánh.`,
        );
        continue;
      }
    }
    if (!attribute.required && !warnedNotRequired.has(shown)) {
      warnedNotRequired.add(shown);
      warnings.push({
        level: 'warning',
        message: `“${attribute.name}” không bắt buộc — nếu để trống, công thức không tính ra được và hồ sơ sẽ đi nhánh mặc định của “${gatewayName}”.`,
        ...where,
      });
    }
  }

  if (syntaxOk && variables.size === 0) {
    warnings.push({
      level: 'warning',
      message: `Nhánh “${branchLabel}”: điều kiện công thức không dùng biến nào nên kết quả luôn cố định.`,
      ...where,
    });
  }
  return { errors, warnings };
}
