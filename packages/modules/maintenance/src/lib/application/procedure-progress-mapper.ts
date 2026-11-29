import type {
  MaintenanceOccurrence,
  OccurrenceChecklistItem,
  OccurrenceChecklistStatus,
  OccurrenceProcedureProgress,
  OccurrenceProcedureStep,
  OccurrenceProcedureSummary,
} from '@enterprise-platform/contracts-maintenance';
import { isProcedureStatus } from '../domain/procedure-tracking.js';
import type { ProcedureProjectionUpdate } from './maintenance-store.port.js';
import type { ProcedureProgressSnapshot } from './procedure-progress.port.js';

type StepStatus = OccurrenceProcedureStep['status'];

/** Trạng thái bước của Quy trình về tập chuẩn của Bảo trì; giá trị lạ thành 'pending'. */
export function normalizeStepStatus(value: unknown): StepStatus {
  switch (value) {
    case 'ready':
    case 'completed':
    case 'rejected':
    case 'cancelled':
    case 'skipped':
      return value;
    case 'active':
    case 'in_progress':
      return 'in_progress';
    default:
      // 'pending', 'returned' (bị trả lại, chờ làm lại) và giá trị lạ.
      return 'pending';
  }
}

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;
const count = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : undefined;

/** Trạng thái đầu việc con về tập chuẩn; thiếu hoặc lạ thì suy từ `done`. */
export function normalizeTaskStatus(value: unknown, done: boolean): OccurrenceChecklistStatus {
  if (value === 'open' || value === 'in_progress' || value === 'completed' || value === 'cancelled') return value;
  return done ? 'completed' : 'open';
}

/** Phiếu gắn hồ sơ nhưng chưa có bản chiếu nào: dựng tóm tắt tối thiểu từ các cột sẵn có. */
function fallbackSummary(occurrence: MaintenanceOccurrence, now: Date): OccurrenceProcedureSummary {
  return {
    attempt: 1,
    instanceId: occurrence.procedureInstanceId ?? '',
    instanceCode: occurrence.procedureInstanceCode ?? '',
    status: occurrence.status === 'completed' ? 'completed' : 'running',
    updatedAt: now.toISOString(),
  };
}

/** Tiến độ khi không đọc được Quy trình: bản chiếu đã lưu, không bước nào. */
export function projectionProgress(occurrence: MaintenanceOccurrence, now: Date): OccurrenceProcedureProgress {
  const summary = occurrence.procedure ?? fallbackSummary(occurrence, now);
  return {
    summary,
    steps: [],
    checklist: [],
    rejection: summary.rejectionReason ? { reason: summary.rejectionReason } : undefined,
    source: 'projection',
    fetchedAt: now.toISOString(),
  };
}

export interface MappedProgress {
  readonly progress: OccurrenceProcedureProgress;
  /** Cập nhật bản chiếu nếu khác bản đã lưu; `undefined` khi không có gì đổi. */
  readonly projection?: ProcedureProjectionUpdate;
}

/** Ánh xạ tiến độ đọc trực tiếp từ Quy trình sang kiểu của Bảo trì. */
export function mapProcedureProgress(
  raw: ProcedureProgressSnapshot,
  occurrence: MaintenanceOccurrence,
  now: Date,
): MappedProgress {
  const stored = occurrence.procedure ?? fallbackSummary(occurrence, now);

  const steps: OccurrenceProcedureStep[] = (raw.steps ?? [])
    .filter((step) => text(step.id) && text(step.name))
    .map((step, index) => ({
      id: String(step.id),
      name: String(step.name),
      order: count(step.order) ?? index + 1,
      status: normalizeStepStatus(step.status),
      roleTitle: text(step.roleTitle),
      assigneeLabel: text(step.assigneeLabel),
      completedAt: text(step.completedAt),
      completedByName: text(step.completedByName),
      slaDueAt: text(step.slaDueAt),
    }))
    .sort((left, right) => left.order - right.order);

  const checklist: OccurrenceChecklistItem[] = (raw.subtasks ?? [])
    .filter((item) => text(item.id) && text(item.title))
    .map((item): OccurrenceChecklistItem => {
      const status = normalizeTaskStatus(item.status, item.done === true);
      const weight = typeof item.weight === 'number' && Number.isFinite(item.weight) && item.weight >= 0 ? item.weight : undefined;
      return {
        id: String(item.id),
        title: String(item.title),
        done: status === 'completed' || (status !== 'cancelled' && item.done === true),
        doneAt: text(item.doneAt),
        doneByName: text(item.doneByName),
        status,
        assigneeId: text(item.assigneeId),
        assigneeName: text(item.assigneeName),
        weight,
        dueAt: text(item.dueAt),
        stepName: text(item.stepName),
        assignedByName: text(item.assignedByName),
        evidenceCount: count(item.evidenceCount),
      };
    });
  // Việc đã huỷ vẫn hiện (để thấy lịch sử) nhưng không tính vào x/y.
  const counted = checklist.filter((item) => item.status !== 'cancelled');
  const plannedCount = count(raw.plannedTasks?.count);
  const plannedStep = text(raw.plannedTasks?.stepName);
  const plannedTasks = plannedCount && plannedCount > 0 ? { stepName: plannedStep ?? 'Thực hiện', count: plannedCount } : undefined;

  const status = isProcedureStatus(raw.status) ? raw.status : stored.status;
  const currentStep = steps.find((step) => step.id === raw.currentStepId);
  const stepName = text(raw.currentStepName) ?? (status === 'running' ? currentStep?.name : undefined) ?? stored.currentStepName;
  // Đang chạy thì nhãn người xử lý là của bước hiện tại; hồ sơ đã kết thúc không còn ai được giao.
  const assigneeLabel =
    status === 'running' ? (text(raw.currentAssigneeName) ?? currentStep?.assigneeLabel) : undefined;
  const stepsDone = count(raw.progress?.completed) ?? (steps.length > 0 ? steps.filter((s) => s.status === 'completed').length : undefined);
  const stepsTotal = count(raw.progress?.total) ?? (steps.length > 0 ? steps.length : undefined);
  const checklistTotal = raw.subtasks ? counted.length : undefined;
  const checklistDone = raw.subtasks ? counted.filter((item) => item.done).length : undefined;
  const reason = status === 'rejected' || status === 'cancelled' ? text(raw.rejection?.reason) ?? stored.rejectionReason : undefined;

  const summary: OccurrenceProcedureSummary = {
    ...stored,
    status,
    instanceCode: text(raw.instanceCode) ?? stored.instanceCode,
    currentStepName: stepName,
    currentAssigneeLabel: assigneeLabel,
    stepsDone: stepsDone ?? stored.stepsDone,
    stepsTotal: stepsTotal ?? stored.stepsTotal,
    checklistDone: checklistDone ?? stored.checklistDone,
    checklistTotal: checklistTotal ?? stored.checklistTotal,
    rejectionReason: reason,
    updatedAt: now.toISOString(),
  };

  const rejection =
    reason && raw.rejection
      ? { reason, byName: text(raw.rejection.byName), at: text(raw.rejection.at), stepName: text(raw.rejection.stepName) }
      : reason
        ? { reason }
        : undefined;

  const changed =
    summary.status !== stored.status ||
    summary.currentStepName !== stored.currentStepName ||
    summary.currentAssigneeLabel !== stored.currentAssigneeLabel ||
    summary.stepsDone !== stored.stepsDone ||
    summary.stepsTotal !== stored.stepsTotal ||
    summary.checklistDone !== stored.checklistDone ||
    summary.checklistTotal !== stored.checklistTotal ||
    summary.rejectionReason !== stored.rejectionReason;

  return {
    progress: {
      summary,
      steps,
      stepsEstimated: raw.progress?.isEstimate === true ? true : undefined,
      checklist,
      plannedTasks,
      rejection,
      source: 'live',
      fetchedAt: now.toISOString(),
    },
    projection: changed
      ? {
          status,
          stepName: summary.currentStepName ?? null,
          assigneeLabel: summary.currentAssigneeLabel ?? null,
          stepsDone: summary.stepsDone ?? null,
          stepsTotal: summary.stepsTotal ?? null,
          checklistDone: summary.checklistDone ?? null,
          checklistTotal: summary.checklistTotal ?? null,
          rejectionReason: summary.rejectionReason ?? null,
        }
      : undefined,
  };
}
