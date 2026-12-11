/** Bộ đánh giá biểu thức dùng chung với giao diện (xem trước công thức): nằm ở contracts. */
import { evaluateFormula } from '@enterprise-platform/contracts-hrm';

export { evaluateFormula };
export interface PayrollComponent {
  code: string;
  type: string;
  name: string;
  formula: string;
}
export function evaluatePayroll(
  components: readonly PayrollComponent[],
  inputs: Record<string, number | string>,
) {
  if (!components.length || components.length > 100)
    throw new Error('Cần từ 1 đến 100 thành phần lương');
  const definitions = new Map<string, PayrollComponent>(),
    values = new Map<string, number>(),
    visiting = new Set<string>();
  for (const component of components) {
    if (
      !/^[A-Z][A-Z0-9_]{0,49}$/.test(component.code) ||
      definitions.has(component.code) ||
      Object.hasOwn(inputs, component.code)
    )
      throw new Error(
        `Mã thành phần trùng hoặc không hợp lệ: ${component.code}`,
      );
    definitions.set(component.code, component);
  }
  // Validate the entire dependency graph, including unselected IF branches.
  // Runtime short-circuiting must not hide a typo or a cycle in a policy.
  const checked = new Set<string>(),
    checking = new Set<string>();
  function validateDependencies(code: string) {
    if (checked.has(code)) return;
    if (checking.has(code))
      throw new Error(`Công thức tham chiếu vòng: ${code}`);
    checking.add(code);
    const formula = definitions.get(code)!.formula;
    if (typeof formula !== 'string')
      throw new Error(`Thiếu công thức: ${code}`);
    for (const match of formula.matchAll(/[A-Z][A-Z0-9_]*/g)) {
      const name = match[0];
      if (
        formula
          .slice(match.index! + name.length)
          .trimStart()
          .startsWith('(')
      )
        continue;
      if (Object.hasOwn(inputs, name)) continue;
      if (!definitions.has(name))
        throw new Error(`Biến chưa được cấu hình: ${name}`);
      validateDependencies(name);
    }
    checking.delete(code);
    checked.add(code);
  }
  for (const code of definitions.keys()) validateDependencies(code);
  function resolve(name: string): number | string {
    if (Object.hasOwn(inputs, name)) return inputs[name];
    if (values.has(name)) return values.get(name)!;
    if (visiting.has(name))
      throw new Error(`Công thức tham chiếu vòng: ${name}`);
    const component = definitions.get(name);
    if (!component) throw new Error(`Biến chưa được cấu hình: ${name}`);
    visiting.add(name);
    const value = evaluateFormula(component.formula, resolve);
    visiting.delete(name);
    values.set(name, value);
    return value;
  }
  return components.map((c) => ({ ...c, amount: Number(resolve(c.code)) }));
}
