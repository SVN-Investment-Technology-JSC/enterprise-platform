import {
  conditionRuleAttributeRefs,
  type ProcedureAttributeRef,
  type ProcedureConditionRule,
  type ProcedureDefinition,
  type ProcedureStepKeyResolver,
} from '@enterprise-platform/contracts-procedure-engine';

/** Đổi mã bước (không phân biệt hoa thường) sang id bước của định nghĩa — cho biến công thức `[ma_buoc.ma]`. */
export function definitionStepKeyResolver(definition: Pick<ProcedureDefinition, 'steps'>): ProcedureStepKeyResolver {
  const idByKey = new Map(definition.steps.map((step) => [step.key.trim().toUpperCase(), step.id]));
  return (stepKey) => idByKey.get(stepKey.trim().toUpperCase());
}

/**
 * Mọi thuộc tính một điều kiện đang dùng: thuộc tính của luật đơn giản, hoặc các
 * biến nằm trong công thức. Dùng để cảnh báo trước khi xoá thuộc tính.
 */
export function gatewayRuleAttributeRefs(
  definition: Pick<ProcedureDefinition, 'steps'>,
  rule: ProcedureConditionRule,
): ProcedureAttributeRef[] {
  return conditionRuleAttributeRefs(rule, definitionStepKeyResolver(definition));
}
