import {
  CONTRACT_PROCESS_LIMITS,
  CONTRACT_STEP_GATE_LABELS,
  CONTRACT_TYPE_LABELS,
  type ContractProcessStep,
  type CrmDocumentType,
} from '@enterprise-platform/contracts-crm';

/** Mã bước mới (server giới hạn 40 ký tự). */
export function newStepId(): string {
  return `step-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function blankStep(): ContractProcessStep {
  return {
    id: newStepId(),
    name: '',
    description: null,
    gate: 'NONE',
    requireDocument: false,
    documentTypeId: null,
    requireNote: false,
    resetOnEdit: false,
    contractTypes: [],
    assignees: [],
    active: true,
  };
}

/** Gợi ý khi chưa có bước nào: chỉ điền sẵn form, người dùng sửa rồi mới thêm. */
export function sampleStep(): ContractProcessStep {
  return {
    ...blankStep(),
    name: 'Thống nhất hợp đồng mẫu',
    description: 'Gửi hợp đồng mẫu cho khách, tổng hợp góp ý và chốt bản cuối.',
    gate: 'SUBMIT',
    requireDocument: true,
    requireNote: true,
  };
}

export function stepError(step: ContractProcessStep): string | undefined {
  const name = step.name.trim();
  if (!name) return 'Vui lòng nhập tên bước.';
  if (name.length > CONTRACT_PROCESS_LIMITS.name) return `Tên bước tối đa ${CONTRACT_PROCESS_LIMITS.name} ký tự.`;
  return undefined;
}

export function moveStep(steps: readonly ContractProcessStep[], id: string, direction: -1 | 1): readonly ContractProcessStep[] {
  const from = steps.findIndex((step) => step.id === id);
  const to = from + direction;
  if (from < 0 || to < 0 || to >= steps.length) return steps;
  const next = [...steps];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

/** Một dòng tóm tắt cấu hình của bước, hiện dưới tên bước. */
export function stepSummary(step: ContractProcessStep, documentTypes: readonly Pick<CrmDocumentType, 'id' | 'name'>[]): string {
  const type = documentTypes.find((item) => item.id === step.documentTypeId);
  return [
    CONTRACT_STEP_GATE_LABELS[step.gate],
    step.requireDocument ? (type ? `Cần tài liệu loại ${type.name}` : 'Cần tài liệu') : '',
    step.requireNote ? 'Cần ghi chú' : '',
    step.resetOnEdit ? 'Làm lại khi sửa hợp đồng' : '',
    step.contractTypes.length ? step.contractTypes.map((value) => CONTRACT_TYPE_LABELS[value]).join(', ') : 'Mọi loại hợp đồng',
    step.assignees.length ? `Người làm: ${step.assignees.map((assignee) => assignee.label).join(', ')}` : 'Người có quyền sửa hợp đồng',
  ]
    .filter(Boolean)
    .join(' · ');
}
