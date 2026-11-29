import { procedureBulkInputBlocker } from './procedure-bulk-action.js';
import {
  stepTemplateTaskCount,
  undecomposedTemplateCount,
  undecomposedTemplateMessage,
} from './procedure-decomposition.js';
import type { ProcedureInstance, ProcedureInstanceStep, ProcedureRuntimeAuthorization } from './procedure-engine.contracts.js';

const step = (extra: Partial<ProcedureInstanceStep> = {}): ProcedureInstanceStep => ({
  id: 's-1',
  definitionStepId: 'ds-1',
  key: 'SC',
  order: 1,
  name: 'Sửa chữa',
  status: 'active',
  currentRoleStage: 'E',
  assignments: [
    {
      id: 'e',
      role: 'E',
      subjectType: 'user',
      subjectId: 'kt',
      eTaskSource: 'inventory_asset',
      eTaskConfig: { taskTemplate: [{ name: 'a' }, { name: 'b' }, { name: 'c' }] },
    },
    { id: 'c', role: 'C', subjectType: 'user', subjectId: 'ql' },
  ],
  ...extra,
});

const subtask = (status: 'open' | 'completed' | 'cancelled', stepInstanceId = 's-1') =>
  ({ id: `t-${status}`, stepInstanceId, status }) as never;

describe('Bắt buộc phân rã đầu việc mẫu', () => {
  it('đếm mẫu theo vai E của bước', () => {
    expect(stepTemplateTaskCount(step())).toBe(3);
    expect(stepTemplateTaskCount(step({ assignments: [{ id: 'c', role: 'C', subjectType: 'user', subjectId: 'ql' }] }))).toBe(0);
  });

  it('chặn từ pha E trở đi khi bước chưa từng có đầu việc nào, kể cả đã huỷ hết thì không chặn', () => {
    expect(undecomposedTemplateCount({}, step())).toBe(3);
    expect(undecomposedTemplateCount({}, step({ currentRoleStage: 'C' }))).toBe(3);
    expect(undecomposedTemplateCount({ subtasks: [subtask('cancelled')] }, step())).toBe(0);
    expect(undecomposedTemplateCount({ subtasks: [subtask('open')] }, step())).toBe(0);
    // Đầu việc của bước khác không tính.
    expect(undecomposedTemplateCount({ subtasks: [subtask('open', 'khac')] }, step())).toBe(3);
    // Pha trước E thì chưa chặn.
    expect(undecomposedTemplateCount({}, step({ currentRoleStage: 'R', assignments: [{ id: 'r', role: 'R', subjectType: 'user', subjectId: 'x' }, ...step().assignments] }))).toBe(0);
    expect(undecomposedTemplateCount({}, undefined)).toBe(0);
  });

  it('thông báo nguyên văn', () => {
    expect(undecomposedTemplateMessage('Sửa chữa', 3)).toBe(
      'Bước “Sửa chữa” có 3 đầu việc mẫu của thiết bị nhưng chưa phân rã. Vào Phân rã & Giao việc → Lưu phân rã trước khi hoàn thành.',
    );
  });

  it('duyệt hàng loạt cũng bị chặn, trừ quản trị override', () => {
    const instance = {
      id: 'i',
      status: 'running',
      currentStepId: 's-1',
      steps: [step()],
      subtasks: [],
    } as unknown as ProcedureInstance;
    const auth = { myRoles: ['E'], currentRoleStage: 'E', availableActions: ['complete'], canManageSubtasks: true, isOverride: false } as ProcedureRuntimeAuthorization;
    expect(procedureBulkInputBlocker(instance, auth)).toBe(undecomposedTemplateMessage('Sửa chữa', 3));
    expect(procedureBulkInputBlocker(instance, { ...auth, isOverride: true })).not.toBe(undecomposedTemplateMessage('Sửa chữa', 3));
  });
});
