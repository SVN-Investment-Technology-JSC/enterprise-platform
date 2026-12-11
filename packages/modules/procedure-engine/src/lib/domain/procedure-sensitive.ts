import type { ProcedureInstance } from '@enterprise-platform/contracts-procedure-engine';
import { matchesProcedureAssignment, type ProcedureActor } from './procedure-authorization.js';

/**
 * Người trực tiếp làm việc trên hồ sơ: người khởi tạo, người nộp hộ, người giữ vai khác "chỉ theo dõi" (I) ở một
 * bước, người được ủy quyền hoặc được giao đầu việc. KHÔNG tính cờ toàn tenant (`override`, `read_all`): hai cờ đó
 * chỉ cho xem/can thiệp, không cho thấy số tiền nếu thiếu `procedure.instance.read_sensitive`.
 */
export function isEngagedInInstance(instance: ProcedureInstance, actor: ProcedureActor): boolean {
  if (instance.initiatedBy === actor.userId) return true;
  if (instance.createdOnBehalfBy?.userId === actor.userId) return true;
  const assigned = instance.steps.some((step) =>
    [...step.assignments, ...(step.exceptionOriginalAssignments ?? [])].some(
      (assignment) => assignment.role !== 'I' && matchesProcedureAssignment(assignment, actor),
    ),
  );
  if (assigned) return true;
  if ((instance.delegations ?? []).some((item) => item.delegatedTo === actor.userId)) return true;
  return (instance.subtasks ?? []).some((subtask) => subtask.assigneeId === actor.userId);
}

/**
 * Che số tiền trên hồ sơ với người không có `procedure.instance.read_sensitive` (cờ tính ở guard; vắng cờ thì không
 * che, như lời gọi nội bộ hay test). Che: giá trị thuộc tính kiểu "Số tiền" và số tiền phiếu của bước Tài chính.
 * Người làm việc trực tiếp trên hồ sơ (`isEngagedInInstance`) vẫn thấy: người duyệt phải thấy số mình duyệt.
 * Không đụng bản gốc: trả bản sao khi có che, trả lại chính hồ sơ khi không.
 */
export function redactSensitiveForActor(instance: ProcedureInstance, actor: ProcedureActor): ProcedureInstance {
  if (actor.canReadSensitive !== false) return instance;
  if (isEngagedInInstance(instance, actor)) return instance;

  const values = instance.attributeValues;
  const keptValues = values
    ? Object.fromEntries(Object.entries(values).filter(([, record]) => record.value.type !== 'money'))
    : undefined;
  const steps = instance.steps.map((step) => {
    if (step.financeVoucher?.amount === undefined) return step;
    const { amount: _amount, ...financeVoucher } = step.financeVoucher;
    return { ...step, financeVoucher };
  });
  return {
    ...instance,
    ...(keptValues ? { attributeValues: keptValues } : {}),
    steps,
    sensitiveRedacted: true,
  };
}
