import type { TenantOrganizationSnapshot } from '@enterprise-platform/contracts-organization';
import type {
  ProcedureApprovalException,
  ProcedureApprovalExceptionRole,
  ProcedureApprovalExceptionSubject,
  ProcedureDefinition,
  ProcedureInstanceStep,
} from '@enterprise-platform/contracts-procedure-engine';

/** Vai được phép trong ngoại lệ, kèm nhãn cho ô chọn. */
export const EXCEPTION_ROLE_OPTIONS: readonly { value: ProcedureApprovalExceptionRole; label: string }[] = [
  { value: 'R', label: 'R — Thực hiện' },
  { value: 'A', label: 'A — Phê duyệt' },
  { value: 'C', label: 'C — Kiểm soát' },
];

export interface ExceptionSubjectOption {
  readonly value: string;
  readonly label: string;
  readonly description: string;
}

/** Giá trị ô chọn người: `<loại>:<id>`. */
export function subjectKey(subject: Pick<ProcedureApprovalExceptionSubject, 'subjectType' | 'subjectId'>): string {
  return `${subject.subjectType}:${subject.subjectId}`;
}

/** Tách giá trị ô chọn thành chủ thể; trả `undefined` khi hỏng hoặc loại không hỗ trợ. */
export function parseSubjectKey(
  key: string,
  options: readonly ExceptionSubjectOption[],
): ProcedureApprovalExceptionSubject | undefined {
  const [subjectType, ...rest] = key.split(':');
  const subjectId = rest.join(':');
  if (!subjectId || (subjectType !== 'position' && subjectType !== 'user')) return undefined;
  const label = options.find((option) => option.value === key)?.label ?? subjectId;
  return { subjectType, subjectId, subjectLabel: label };
}

/**
 * Nguồn dữ liệu chọn người: chức danh và người dùng của sơ đồ tổ chức, cùng nguồn với ô "Người dự phòng" của người
 * duyệt động (`position.id` và `member.userId` đúng là id lưu trong assignment).
 */
export function buildSubjectOptions(organization: TenantOrganizationSnapshot | undefined): ExceptionSubjectOption[] {
  const unitName = new Map((organization?.units ?? []).map((unit) => [unit.id, unit.name]));
  const positions = (organization?.positions ?? []).map((position) => ({
    value: `position:${position.id}`,
    label: position.name,
    description: `Chức danh · ${unitName.get(position.unitId) ?? ''}`,
  }));
  const seen = new Set<string>();
  const users = (organization?.members ?? [])
    .filter((member) => !seen.has(member.userId) && seen.add(member.userId))
    .map((member) => ({ value: `user:${member.userId}`, label: member.displayName, description: 'Người dùng' }));
  return [...positions, ...users];
}

/** Id ổn định cho ngoại lệ mới; không đổi khi đổi tên. */
export function newExceptionId(): string {
  const cryptoApi = typeof globalThis.crypto !== 'undefined' ? globalThis.crypto : undefined;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID();
  return `exc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Đánh lại `sortOrder` theo thứ tự mảng (1, 2, 3...). */
export function reindexExceptions(items: readonly ProcedureApprovalException[]): ProcedureApprovalException[] {
  return items.map((item, index) => ({ ...item, sortOrder: index + 1 }));
}

/** Đổi chỗ một mục với mục kề nó; ngoài biên thì giữ nguyên. */
export function moveException(
  items: readonly ProcedureApprovalException[],
  index: number,
  direction: -1 | 1,
): ProcedureApprovalException[] {
  const target = index + direction;
  if (index < 0 || index >= items.length || target < 0 || target >= items.length) return [...items];
  const next = [...items];
  const [moved] = next.splice(index, 1);
  if (moved) next.splice(target, 0, moved);
  return reindexExceptions(next);
}

export interface NewExceptionInput {
  readonly name: string;
  readonly description: string;
  readonly role: ProcedureApprovalExceptionRole | '';
  readonly subjectKey: string;
}

/** Kiểm biểu mẫu thêm ngoại lệ; trả thông báo lỗi tiếng Việt hoặc `undefined` khi hợp lệ. */
export function validateNewException(
  input: NewExceptionInput,
  existing: readonly ProcedureApprovalException[],
): string | undefined {
  const name = input.name.trim();
  if (!name) return 'Nhập tên ngoại lệ.';
  if (existing.some((item) => item.name.localeCompare(name, 'vi', { sensitivity: 'accent' }) === 0)) {
    return 'Tên ngoại lệ đã tồn tại.';
  }
  if (!input.role) return 'Chọn vai của ngoại lệ.';
  if (!input.subjectKey) return 'Chọn chức danh hoặc người dùng.';
  return undefined;
}

/** Id ngoại lệ đang được ít nhất một quy trình (chưa lưu trữ) chọn ở bước bật duyệt ngoại lệ. */
export function collectUsedExceptionIds(definitions: readonly ProcedureDefinition[]): Set<string> {
  const used = new Set<string>();
  for (const definition of definitions) {
    if (definition.status === 'archived' || definition.deletedAt) continue;
    for (const step of definition.steps) {
      if (!step.exceptionApproval?.enabled) continue;
      for (const id of step.exceptionApproval.exceptionIds) used.add(id);
    }
  }
  return used;
}

/** Nhãn mô tả một ngoại lệ trong ô chọn của bước: "Tên (R · Tổng Giám đốc)". */
export function describeExceptionOption(exception: ProcedureApprovalException): string {
  return `${exception.name} (${exception.role} · ${exception.subject.subjectLabel})`;
}

export interface SelectedExceptionRow {
  readonly id: string;
  readonly label: string;
  /** Ngoại lệ không còn hoạt động (đã tắt hoặc đã xoá khỏi danh mục): hiện để người dùng bỏ chọn. */
  readonly missing: boolean;
}

/** Các ngoại lệ đã chọn của một bước, theo thứ tự đã chọn, đối chiếu với danh mục đang hoạt động. */
export function resolveSelectedExceptions(
  ids: readonly string[],
  active: readonly ProcedureApprovalException[],
): SelectedExceptionRow[] {
  return ids.map((id) => {
    const found = active.find((item) => item.id === id);
    return found
      ? { id, label: describeExceptionOption(found), missing: false }
      : { id, label: 'Ngoại lệ không còn hoạt động', missing: true };
  });
}

/** Cấu hình gửi lên server từ trạng thái hộp thoại: tắt hoặc chưa chọn gì thì để máy chủ vẫn nhận được trạng thái bật rỗng. */
export function buildExceptionApproval(
  enabled: boolean,
  ids: readonly string[],
): { enabled: true; exceptionIds: string[] } | undefined {
  return enabled ? { enabled: true, exceptionIds: [...ids] } : undefined;
}

/**
 * Dòng hiển thị cho các pha bước đã bỏ qua theo ngoại lệ, mỗi ngoại lệ một dòng:
 * "Đã duyệt theo Ngoại lệ 1". Bước không dùng ngoại lệ thì không có dòng nào.
 */
export function describeStepExemptions(step: Pick<ProcedureInstanceStep, 'exemptions'>): string[] {
  const names: string[] = [];
  for (const exemption of step.exemptions ?? []) {
    if (!names.includes(exemption.name)) names.push(exemption.name);
  }
  return names.map((name) => `Đã duyệt theo ${name}`);
}

/** Chi tiết từng pha bị bỏ: "Pha R của Tổng Giám đốc — theo Ngoại lệ 1". */
export function describeStepExemptionDetails(step: Pick<ProcedureInstanceStep, 'exemptions'>): string[] {
  return (step.exemptions ?? []).map(
    (exemption) => `Pha ${exemption.role} của ${exemption.subject.subjectLabel} — theo ${exemption.name}`,
  );
}
