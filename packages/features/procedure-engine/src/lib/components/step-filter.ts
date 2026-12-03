import type { ProcedureDefinition, ProcedureInstance } from '@enterprise-platform/contracts-procedure-engine';

/**
 * Lọc hồ sơ theo BƯỚC ĐANG Ở (ô "Bước" trên thanh lọc màn Hồ sơ xử lý), vd xem mọi hồ sơ đang chờ "Kế toán trưởng duyệt".
 * Gom theo tên bước (bỏ khoảng trắng thừa), nên cùng tên ở nhiều quy trình là một lựa chọn.
 */

export const ALL_STEPS = 'all';

const clean = (name: string) => name.replace(/\s+/g, ' ').trim();

/** Tên bước hồ sơ đang đứng; hồ sơ đã kết thúc (hay chưa có bước hiện tại) thì không có. */
export function currentStepName(instance: ProcedureInstance): string | undefined {
  if (instance.status !== 'running' || !instance.currentStepId) return undefined;
  const name = instance.steps.find((step) => step.id === instance.currentStepId)?.name;
  return name ? clean(name) || undefined : undefined;
}

export function matchStepFilter(instance: ProcedureInstance, stepName: string): boolean {
  return stepName === ALL_STEPS || currentStepName(instance) === stepName;
}

export interface StepFilterOption {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
}

/**
 * Lựa chọn của ô "Bước": mọi bước của các quy trình đang công bố, cộng bước hồ sơ đang đứng (kể cả bước của quy trình
 * cũ). Kèm số hồ sơ trong danh sách hiện tại đang ở bước đó; bước có hồ sơ lên trước, rồi theo tên. Mô tả là các quy
 * trình có bước này để phân biệt khi trùng tên.
 */
export function stepFilterOptions(
  instances: readonly ProcedureInstance[],
  definitions: readonly ProcedureDefinition[],
): StepFilterOption[] {
  const entries = new Map<string, { count: number; procedures: Set<string> }>();
  const entry = (name: string) => {
    let found = entries.get(name);
    if (!found) {
      found = { count: 0, procedures: new Set() };
      entries.set(name, found);
    }
    return found;
  };
  for (const definition of definitions) {
    if (definition.status !== 'published') continue;
    for (const step of definition.steps) {
      const name = clean(step.name);
      if (name) entry(name).procedures.add(definition.name);
    }
  }
  for (const instance of instances) {
    const name = currentStepName(instance);
    if (!name) continue;
    const found = entry(name);
    found.count += 1;
    found.procedures.add(instance.definitionName);
  }
  const options = [...entries.entries()]
    .sort(([leftName, left], [rightName, right]) => right.count - left.count || leftName.localeCompare(rightName, 'vi'))
    .map(([name, { count, procedures }]) => ({
      value: name,
      label: `${name} (${count})`,
      description: [...procedures].sort((a, b) => a.localeCompare(b, 'vi')).join(', '),
    }));
  return [{ value: ALL_STEPS, label: 'Bước: Tất cả' }, ...options];
}
