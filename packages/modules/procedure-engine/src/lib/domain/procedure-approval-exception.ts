/**
 * Duyệt ngoại lệ: bỏ qua pha (R/A/C) của một người hoặc chức danh cụ thể ở những bước admin đã tick ngoại lệ.
 *
 * Toàn bộ là hàm thuần trên dữ liệu bước; không đọc DB, không biết thông báo. Máy chạy tính pha bằng
 * `runtimeStages(step.assignments)`, nên chỉ cần chuyển assignment khớp ra khỏi `assignments` là pha đó biến mất
 * ở MỌI nơi đọc pha (authorization, phân rã, actionable, giao diện) mà không phải sửa từng nơi.
 *
 * Khớp chính xác theo vai + loại chủ thể + id chủ thể. Khớp theo "người đang giữ chức danh" để lần sau.
 */
import {
  PROCEDURE_STAGE_ORDER,
  type ProcedureApprovalException,
  type ProcedureApprovalExceptionCatalog,
  type ProcedureDefinition,
  type ProcedureInstanceStep,
  type ProcedureRaciAssignment,
  type ProcedureRaciRole,
  type ProcedureResolvedApprovalException,
  type ProcedureStepDefinition,
  type ProcedureStepExceptionApproval,
  type ProcedureStepExemption,
  type ProcedureValidationIssue,
} from '@enterprise-platform/contracts-procedure-engine';

/** Số ngoại lệ tối đa một bước được chọn. */
export const MAX_STEP_EXCEPTIONS = 50;

type StageSource = Pick<ProcedureRaciAssignment, 'role'>;

function stagesOf(assignments: readonly StageSource[]): ProcedureRaciRole[] {
  return PROCEDURE_STAGE_ORDER.filter((role) => assignments.some((assignment) => assignment.role === role));
}

export interface ApprovalExceptionMatch {
  readonly assignment: ProcedureRaciAssignment;
  readonly exception: ProcedureResolvedApprovalException;
}

/**
 * Các cặp (assignment, ngoại lệ) khớp đúng vai + loại + id. Mỗi assignment chỉ khớp một ngoại lệ (ngoại lệ đầu
 * tiên theo thứ tự chọn), để một pha không bị ghi hai lần.
 */
export function matchApprovalExceptions(
  assignments: readonly ProcedureRaciAssignment[],
  exceptions: readonly ProcedureResolvedApprovalException[],
): ApprovalExceptionMatch[] {
  const matches: ApprovalExceptionMatch[] = [];
  for (const assignment of assignments) {
    const exception = exceptions.find(
      (candidate) =>
        candidate.role === assignment.role &&
        candidate.subject.subjectType === assignment.subjectType &&
        candidate.subject.subjectId === assignment.subjectId,
    );
    if (exception) matches.push({ assignment, exception });
  }
  return matches;
}

/**
 * Bước có việc làm thật nằm ngoài luồng duyệt (tích hợp module khác, mở quy trình nối tiếp): không được tự hoàn
 * tất chỉ vì hết pha, nên ngoại lệ không bao giờ bỏ HẾT pha của bước loại này.
 */
function cannotAutoComplete(step: Pick<ProcedureInstanceStep, 'integration' | 'linkedDefinitionId'>): boolean {
  return Boolean(step.integration) || Boolean(step.linkedDefinitionId);
}

/** Chữ ghi vào nhật ký: "Bỏ qua pha R của <người> theo <Ngoại lệ>". */
export function describeExemption(exemption: ProcedureStepExemption): string {
  return `Bỏ qua pha ${exemption.role} của ${exemption.subject.subjectLabel} theo ${exemption.name}`;
}

/**
 * Đưa bước về assignment gốc trước khi áp ngoại lệ (nếu đã áp). An toàn khi gọi nhiều lần.
 *
 * Gọi TRƯỚC `restoreDynamicAssignments`: bản gốc ở đây là bản đã phân giải người duyệt động, còn bản chưa phân
 * giải do `dynamicAssignments` giữ.
 */
export function restoreExemptedAssignments(step: ProcedureInstanceStep): void {
  if (step.exceptionOriginalAssignments) {
    step.assignments = structuredClone(step.exceptionOriginalAssignments);
  }
  step.exceptionOriginalAssignments = undefined;
  step.exemptions = undefined;
}

/**
 * Áp ngoại lệ lên một bước vừa được kích hoạt. Trả về danh sách pha đã bỏ (rỗng = không có gì thay đổi).
 *
 * Chạy sau khi người duyệt động đã phân giải (chức danh quản lý đã cụ thể nên khớp được theo id). Bản gốc được
 * cất ở `exceptionOriginalAssignments` để bước bị trả về thì phục hồi rồi áp lại theo cấu hình lúc đó.
 */
export function applyApprovalExceptions(step: ProcedureInstanceStep): ProcedureStepExemption[] {
  restoreExemptedAssignments(step);
  const config = step.exceptionApproval;
  if (!config?.enabled || !config.resolved?.length) return [];

  const matches = matchApprovalExceptions(step.assignments, config.resolved);
  if (!matches.length) return [];

  const exempted = new Set(matches.map((match) => match.assignment.id));
  // Người duyệt động (quản lý trực tiếp) đi kèm bản "người dự phòng/xử lý thay" cùng vai ("một người là đủ"). Bỏ pha của
  // quản lý mà để bản dự phòng ở lại thì pha vẫn chờ người dự phòng: hồ sơ kẹt dù người được ngoại lệ đã "qua".
  for (const assignment of step.assignments) {
    if (assignment.fallbackOfAssignmentId && exempted.has(assignment.fallbackOfAssignmentId)) exempted.add(assignment.id);
  }
  const kept = step.assignments.filter((assignment) => !exempted.has(assignment.id));
  if (stagesOf(kept).length === 0 && cannotAutoComplete(step)) return [];

  step.exceptionOriginalAssignments = structuredClone(step.assignments);
  step.assignments = kept;
  const exemptions = matches.map(
    ({ assignment, exception }): ProcedureStepExemption => ({
      exceptionId: exception.id,
      name: exception.name,
      assignmentId: assignment.id,
      role: exception.role,
      subject: { ...exception.subject },
    }),
  );
  step.exemptions = exemptions;
  return exemptions;
}

// ------------------------------------------------------------------ Định nghĩa: chuẩn hoá, kiểm, chụp

/**
 * Chuẩn hoá cấu hình ngoại lệ client gửi lên một bước. Tắt hoặc vắng = bỏ hẳn trường (vắng mặt = tắt).
 * `resolved` không bao giờ nhận từ client: chỉ server chụp lúc công bố.
 */
export function normalizeStepExceptionApproval(value: unknown): ProcedureStepExceptionApproval | undefined {
  const raw = value as { enabled?: unknown; exceptionIds?: unknown } | null | undefined;
  if (!raw || raw.enabled !== true) return undefined;
  const ids: string[] = [];
  if (Array.isArray(raw.exceptionIds)) {
    for (const entry of raw.exceptionIds) {
      if (typeof entry !== 'string') continue;
      const id = entry.trim();
      if (id && !ids.includes(id)) ids.push(id);
      if (ids.length >= MAX_STEP_EXCEPTIONS) break;
    }
  }
  return { enabled: true, exceptionIds: ids };
}

/** Mảnh để rải vào bước định nghĩa: có trường khi bật, không có gì khi tắt (vắng mặt = tắt). */
export function exceptionApprovalField(value: unknown): { exceptionApproval?: ProcedureStepExceptionApproval } {
  const normalized = normalizeStepExceptionApproval(value);
  return normalized ? { exceptionApproval: normalized } : {};
}

function activeException(
  catalog: ProcedureApprovalExceptionCatalog | undefined,
  id: string,
): ProcedureApprovalException | undefined {
  return catalog?.items.find((item) => item.id === id);
}

function toResolved(exception: ProcedureApprovalException): ProcedureResolvedApprovalException {
  return {
    id: exception.id,
    name: exception.name,
    role: exception.role,
    subject: { ...exception.subject },
  };
}

/**
 * Lỗi và cảnh báo về duyệt ngoại lệ của một định nghĩa, tính trên danh mục hiện tại.
 *
 * Lỗi (chặn công bố): bước bật mà chưa chọn ngoại lệ; ngoại lệ không còn trong danh mục hoặc đã tắt.
 * Cảnh báo (vẫn công bố được): ngoại lệ không khớp assignment nào; ngoại lệ làm bước hết pha.
 */
export function collectApprovalExceptionIssues(
  definition: Pick<ProcedureDefinition, 'steps'>,
  catalog: ProcedureApprovalExceptionCatalog | undefined,
): { errors: ProcedureValidationIssue[]; warnings: ProcedureValidationIssue[] } {
  const errors: ProcedureValidationIssue[] = [];
  const warnings: ProcedureValidationIssue[] = [];

  for (const step of definition.steps) {
    const config = step.exceptionApproval;
    if (!config?.enabled) continue;

    if (config.exceptionIds.length === 0) {
      errors.push({
        level: 'error',
        message: `Bước “${step.name}” bật duyệt ngoại lệ nhưng chưa chọn ngoại lệ nào.`,
        stepId: step.id,
      });
      continue;
    }

    const usable: ProcedureResolvedApprovalException[] = [];
    for (const id of config.exceptionIds) {
      const exception = activeException(catalog, id);
      if (!exception) {
        errors.push({
          level: 'error',
          message: `Bước “${step.name}” dùng một ngoại lệ không còn trong danh mục; hãy bỏ chọn hoặc chọn lại.`,
          stepId: step.id,
        });
        continue;
      }
      if (!exception.isActive) {
        errors.push({
          level: 'error',
          message: `Bước “${step.name}” dùng ngoại lệ “${exception.name}” đã tắt; hãy bỏ chọn hoặc bật lại ngoại lệ.`,
          stepId: step.id,
        });
        continue;
      }
      const resolved = toResolved(exception);
      usable.push(resolved);
      if (matchApprovalExceptions(step.assignments, [resolved]).length === 0) {
        warnings.push({
          level: 'warning',
          message: `Bước “${step.name}”: ngoại lệ “${exception.name}” không khớp phân công nào của bước nên sẽ không có tác dụng.`,
          stepId: step.id,
        });
      }
    }

    if (usable.length === 0) continue;
    const matches = matchApprovalExceptions(step.assignments, usable);
    if (matches.length === 0) continue;
    const exempted = new Set(matches.map((match) => match.assignment.id));
    const remaining = step.assignments.filter((assignment) => !exempted.has(assignment.id));
    if (stagesOf(remaining).length > 0) continue;
    const blocked = Boolean(step.integration) || Boolean(step.linkedDefinitionId);
    warnings.push({
      level: 'warning',
      message: blocked
        ? `Bước “${step.name}”: ngoại lệ sẽ bỏ hết pha nhưng bước có tích hợp hoặc quy trình nối tiếp nên ngoại lệ không được áp.`
        : `Bước “${step.name}”: ngoại lệ sẽ bỏ hết pha của bước, bước được coi là đã duyệt ngay khi tới.`,
      stepId: step.id,
    });
  }
  return { errors, warnings };
}

/**
 * Chụp bản ngoại lệ (tên, vai, người) vào các bước bật, lúc công bố, cùng khuôn với `materialName`: sửa danh mục
 * về sau không đổi bản đã công bố. Ngoại lệ không còn hoặc đã tắt bị bỏ khỏi bản chụp (lúc này đã qua kiểm lỗi).
 */
export function snapshotApprovalExceptions(
  steps: readonly ProcedureStepDefinition[],
  catalog: ProcedureApprovalExceptionCatalog | undefined,
): void {
  for (const step of steps) {
    const config = step.exceptionApproval;
    if (!config?.enabled) continue;
    const resolved: ProcedureResolvedApprovalException[] = [];
    for (const id of config.exceptionIds) {
      const exception = activeException(catalog, id);
      if (exception?.isActive) resolved.push(toResolved(exception));
    }
    step.exceptionApproval = { enabled: true, exceptionIds: [...config.exceptionIds], resolved };
  }
}

export interface ApprovalExceptionUsage {
  readonly exceptionId: string;
  readonly exceptionName: string;
  readonly definitionNames: string[];
}

/**
 * Ngoại lệ đang được quy trình dùng mà danh mục mới sắp xoá hoặc tắt. Quy trình đã xoá mềm hoặc lưu trữ không tính.
 *
 * Khi có `current` (danh mục đang lưu), chỉ chặn ngoại lệ ĐANG BẬT trong `current` mà `next` bỏ hoặc tắt. Tham chiếu
 * hỏng sẵn có (mã không có trong danh mục, hoặc đã tắt từ trước) do kiểm tra lúc công bố bắt, không được chặn việc sửa
 * những ngoại lệ khác.
 */
export function findBlockedApprovalExceptionChanges(
  definitions: readonly ProcedureDefinition[],
  next: ProcedureApprovalExceptionCatalog,
  current?: ProcedureApprovalExceptionCatalog,
): ApprovalExceptionUsage[] {
  const nextById = new Map(next.items.map((item) => [item.id, item]));
  const currentById = current ? new Map(current.items.map((item) => [item.id, item])) : undefined;
  const usage = new Map<string, { name: string; definitions: Set<string> }>();
  for (const definition of definitions) {
    if (definition.deletedAt || definition.status === 'archived') continue;
    for (const step of definition.steps) {
      const config = step.exceptionApproval;
      if (!config?.enabled) continue;
      for (const id of config.exceptionIds) {
        const kept = nextById.get(id);
        if (kept?.isActive) continue;
        if (currentById && !currentById.get(id)?.isActive) continue;
        const entry = usage.get(id) ?? {
          name: kept?.name ?? currentById?.get(id)?.name ?? config.resolved?.find((item) => item.id === id)?.name ?? id,
          definitions: new Set<string>(),
        };
        entry.definitions.add(definition.name);
        usage.set(id, entry);
      }
    }
  }
  return [...usage.entries()].map(([exceptionId, entry]) => ({
    exceptionId,
    exceptionName: entry.name,
    definitionNames: [...entry.definitions],
  }));
}
