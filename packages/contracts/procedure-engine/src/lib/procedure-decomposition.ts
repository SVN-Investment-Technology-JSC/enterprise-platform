import type { ProcedureInstance, ProcedureInstanceStep } from './procedure-engine.contracts.js';
import { PROCEDURE_STAGE_ORDER } from './procedure-engine.contracts.js';

/**
 * Bắt buộc phân rã đầu việc mẫu của thiết bị (vai E) trước khi kết thúc bước.
 *
 * Bước có đầu việc mẫu (`eTaskConfig.taskTemplate` của vai E, nạp theo thiết bị của hồ sơ) nhưng hồ sơ CHƯA TỪNG có
 * đầu việc nào cho bước đó thì không hoàn thành / duyệt được: người E phải vào "Phân rã & Giao việc" → "Lưu phân rã".
 * Đầu việc đã huỷ hết vẫn tính là đã phân rã (bỏ việc có chủ ý, có nhật ký) — chỉ chặn khi chưa từng phân rã.
 *
 * Luật nằm ở đây để server (chặn thật, `applyAction`) và giao diện (nút bị vô hiệu kèm lý do) dùng chung.
 */

/** Số đầu việc mẫu lớn nhất khai ở các vai E của bước; 0 khi bước không có mẫu. */
export function stepTemplateTaskCount(step: Pick<ProcedureInstanceStep, 'assignments'>): number {
  return step.assignments
    .filter((assignment) => assignment.role === 'E')
    .reduce((max, assignment) => Math.max(max, assignment.eTaskConfig?.taskTemplate?.length ?? 0), 0);
}

/**
 * Số đầu việc mẫu còn CHƯA phân rã mà bước đang chặn việc kết thúc; 0 khi không chặn.
 *
 * Chỉ chặn từ pha E trở đi (S, R chưa tới lượt phân rã) và chỉ khi bước chưa từng có đầu việc (kể cả đã huỷ).
 */
export function undecomposedTemplateCount(
  instance: Pick<ProcedureInstance, 'subtasks'>,
  step: Pick<ProcedureInstanceStep, 'id' | 'assignments' | 'currentRoleStage'> | undefined,
): number {
  if (!step) return 0;
  const count = stepTemplateTaskCount(step);
  if (count === 0) return 0;
  if ((instance.subtasks ?? []).some((subtask) => subtask.stepInstanceId === step.id)) return 0;
  const stages = PROCEDURE_STAGE_ORDER.filter((role) => step.assignments.some((assignment) => assignment.role === role));
  const eIndex = stages.indexOf('E');
  const stageIndex = step.currentRoleStage ? stages.indexOf(step.currentRoleStage) : -1;
  if (eIndex < 0 || stageIndex < eIndex) return 0;
  return count;
}

/** Thông báo chặn, dùng nguyên văn ở server (lỗi 409) và giao diện (ghi chú cạnh nút). */
export function undecomposedTemplateMessage(stepName: string, count: number): string {
  return (
    `Bước “${stepName}” có ${count} đầu việc mẫu của thiết bị nhưng chưa phân rã. ` +
    'Vào Phân rã & Giao việc → Lưu phân rã trước khi hoàn thành.'
  );
}
