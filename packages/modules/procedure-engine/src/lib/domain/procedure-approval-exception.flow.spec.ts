import type {
  ProcedureInstance,
  ProcedureInstanceStep,
  ProcedureRaciAssignment,
  ProcedureResolvedApprovalException,
} from '@enterprise-platform/contracts-procedure-engine';
import { activateStep, restoreDynamicAssignments, type ProcedureFlowContext } from './procedure-runtime-flow.js';

const NOW = '2026-12-01T08:00:00.000Z';

const resolvedR: ProcedureResolvedApprovalException = {
  id: 'exc-1',
  name: 'Ngoại lệ 1',
  role: 'R',
  subject: { subjectType: 'position', subjectId: 'tgd', subjectLabel: 'Tổng Giám đốc' },
};

function stepOf(
  order: number,
  assignments: ProcedureRaciAssignment[],
  extra: Partial<ProcedureInstanceStep> = {},
): ProcedureInstanceStep {
  return {
    id: `si-${order}`,
    definitionStepId: `d-${order}`,
    key: `B${order}`,
    order,
    name: `Bước ${order}`,
    status: 'pending',
    currentRoleStage: null,
    assignments,
    ...extra,
  };
}

function instanceOf(steps: ProcedureInstanceStep[]): ProcedureInstance {
  return {
    id: 'inst-1',
    code: 'PR-1',
    title: 'Hồ sơ',
    definitionId: 'def',
    definitionCode: 'PR',
    definitionName: 'Quy trình',
    definitionVersion: 1,
    status: 'running',
    initiatedBy: 'emp',
    startedAt: NOW,
    steps,
    path: [],
    decisions: [],
    activity: [],
  } as unknown as ProcedureInstance;
}

function context(overrides: Partial<ProcedureFlowContext> = {}): ProcedureFlowContext {
  let counter = 0;
  return { now: NOW, nextId: () => `n-${++counter}`, ...overrides };
}

const rTgd: ProcedureRaciAssignment = { id: 'a-r', role: 'R', subjectType: 'position', subjectId: 'tgd', subjectLabel: 'TGD' };
const aKeToan: ProcedureRaciAssignment = { id: 'a-a', role: 'A', subjectType: 'position', subjectId: 'ke-toan', subjectLabel: 'Kế toán' };

describe('activateStep với duyệt ngoại lệ', () => {
  it('bỏ pha khớp, giữ pha khác, gọi onStepExempted một lần và vẫn bật SLA', () => {
    const step = stepOf(1, [rTgd, aKeToan], { exceptionApproval: { enabled: true, exceptionIds: ['exc-1'], resolved: [resolvedR] } });
    const instance = instanceOf([step]);
    const onStepExempted = jest.fn();
    const onStepStarted = jest.fn();
    activateStep(instance, step, context({ onStepExempted, onStepStarted }));
    expect(step.currentRoleStage).toBe('A');
    expect(step.status).toBe('ready');
    expect(step.assignments.map((item) => item.id)).toEqual(['a-a']);
    expect(onStepExempted).toHaveBeenCalledTimes(1);
    expect(onStepStarted).toHaveBeenCalledTimes(1);
  });

  it('hết pha: tự hoàn tất, không bật SLA, hồ sơ đi tiếp hoặc hoàn tất', () => {
    const step = stepOf(1, [rTgd], { exceptionApproval: { enabled: true, exceptionIds: ['exc-1'], resolved: [resolvedR] } });
    const instance = instanceOf([step]);
    const onStepStarted = jest.fn();
    const onStepAutoCompleted = jest.fn();
    activateStep(instance, step, context({ onStepStarted, onStepAutoCompleted }));
    expect(step.status).toBe('completed');
    expect(step.completedAt).toBe(NOW);
    expect(onStepStarted).not.toHaveBeenCalled();
    expect(onStepAutoCompleted).toHaveBeenCalledTimes(1);
    expect(instance.status).toBe('completed');
  });

  it('hết pha và có bước sau: kích hoạt bước sau', () => {
    const first = stepOf(1, [rTgd], { exceptionApproval: { enabled: true, exceptionIds: ['exc-1'], resolved: [resolvedR] } });
    const second = stepOf(2, [aKeToan]);
    const instance = instanceOf([first, second]);
    activateStep(instance, first, context());
    expect(instance.currentStepId).toBe('si-2');
    expect(second.currentRoleStage).toBe('A');
  });

  it('hai bước liên tiếp cùng hết pha: đi qua cả hai', () => {
    const exception = { enabled: true, exceptionIds: ['exc-1'], resolved: [resolvedR] };
    const first = stepOf(1, [rTgd], { exceptionApproval: exception });
    const second = stepOf(2, [{ ...rTgd, id: 'a-r2' }], { exceptionApproval: exception });
    const third = stepOf(3, [aKeToan]);
    const instance = instanceOf([first, second, third]);
    activateStep(instance, first, context());
    expect(first.status).toBe('completed');
    expect(second.status).toBe('completed');
    expect(instance.currentStepId).toBe('si-3');
  });

  it('không có exceptionApproval: chạy y như trước, không gọi callback ngoại lệ', () => {
    const step = stepOf(1, [rTgd, aKeToan]);
    const instance = instanceOf([step]);
    const onStepExempted = jest.fn();
    activateStep(instance, step, context({ onStepExempted }));
    expect(step.currentRoleStage).toBe('R');
    expect(step.assignments).toHaveLength(2);
    expect(onStepExempted).not.toHaveBeenCalled();
  });

  it('kích hoạt lại sau khi phục hồi: áp lại, không nhân đôi', () => {
    const step = stepOf(1, [rTgd, aKeToan], { exceptionApproval: { enabled: true, exceptionIds: ['exc-1'], resolved: [resolvedR] } });
    const instance = instanceOf([step]);
    activateStep(instance, step, context());
    restoreDynamicAssignments(step);
    expect(step.assignments.map((item) => item.id)).toEqual(['a-r', 'a-a']);
    activateStep(instance, step, context());
    expect(step.assignments.map((item) => item.id)).toEqual(['a-a']);
    expect(step.exemptions).toHaveLength(1);
  });
});

describe('ngoại lệ và người duyệt động (initiator_manager)', () => {
  const dynamic: ProcedureRaciAssignment = {
    id: 'a-dyn',
    role: 'A',
    subjectType: 'initiator_manager',
    subjectId: '',
    managerFallback: { subjectType: 'user', subjectId: 'du-phong', subjectLabel: 'Dự phòng' },
  };
  const managers = { chain: [{ positionId: 'pos-quan-ly', positionName: 'Trưởng phòng', holderUserIds: ['quan-ly'] }] };

  it('ngoại lệ bỏ R, người duyệt động vẫn phân giải bình thường', () => {
    const step = stepOf(1, [rTgd, dynamic], { exceptionApproval: { enabled: true, exceptionIds: ['exc-1'], resolved: [resolvedR] } });
    const instance = instanceOf([step]);
    activateStep(instance, step, context({ managers }));
    expect(step.assignments.every((item) => item.role === 'A')).toBe(true);
    expect(step.assignments.some((item) => item.subjectType === 'position' && item.subjectId === 'pos-quan-ly')).toBe(true);
    expect(step.currentRoleStage).toBe('A');
  });

  it('trả về: phục hồi cả R lẫn assignment động chưa phân giải rồi áp lại', () => {
    const step = stepOf(1, [rTgd, dynamic], { exceptionApproval: { enabled: true, exceptionIds: ['exc-1'], resolved: [resolvedR] } });
    const instance = instanceOf([step]);
    activateStep(instance, step, context({ managers }));
    restoreDynamicAssignments(step);
    expect(step.assignments.map((item) => `${item.role}:${item.subjectType}`)).toEqual(['R:position', 'A:initiator_manager']);
    activateStep(instance, step, context({ managers }));
    expect(step.assignments.some((item) => item.role === 'R')).toBe(false);
    expect(step.assignments.filter((item) => item.role === 'A').length).toBeGreaterThan(0);
    expect(step.exemptions).toHaveLength(1);
  });

  it('ngoại lệ khớp chức danh quản lý đã phân giải thì bỏ pha đó', () => {
    const exceptionManager: ProcedureResolvedApprovalException = {
      id: 'exc-m',
      name: 'Ngoại lệ quản lý',
      role: 'A',
      subject: { subjectType: 'position', subjectId: 'pos-quan-ly', subjectLabel: 'Trưởng phòng' },
    };
    const step = stepOf(1, [rTgd, dynamic], {
      exceptionApproval: { enabled: true, exceptionIds: ['exc-m'], resolved: [exceptionManager] },
    });
    const instance = instanceOf([step]);
    activateStep(instance, step, context({ managers }));
    expect(step.exemptions?.map((item) => item.exceptionId)).toEqual(['exc-m']);
    // Bản người dự phòng (xử lý thay) đi kèm quản lý cũng bị bỏ: không để hồ sơ kẹt ở người xử lý thay.
    expect(step.assignments.some((item) => item.subjectId === 'du-phong')).toBe(false);
    expect(step.assignments.some((item) => item.role === 'A')).toBe(false);
  });

  it('bỏ pha quản lý và bản dự phòng: bước tự hoàn tất, hồ sơ đi tiếp thay vì kẹt', () => {
    const exceptionManager: ProcedureResolvedApprovalException = {
      id: 'exc-m',
      name: 'Ngoại lệ quản lý',
      role: 'A',
      subject: { subjectType: 'position', subjectId: 'pos-quan-ly', subjectLabel: 'Trưởng phòng' },
    };
    const first = stepOf(1, [dynamic], { exceptionApproval: { enabled: true, exceptionIds: ['exc-m'], resolved: [exceptionManager] } });
    const second = stepOf(2, [aKeToan]);
    const instance = instanceOf([first, second]);
    activateStep(instance, first, context({ managers }));
    expect(first.status).toBe('completed');
    expect(instance.currentStepId).toBe('si-2');
  });

  it('trả về rồi kích hoạt lại: bản dự phòng được phục hồi rồi bị bỏ lại cùng quản lý', () => {
    const exceptionManager: ProcedureResolvedApprovalException = {
      id: 'exc-m',
      name: 'Ngoại lệ quản lý',
      role: 'A',
      subject: { subjectType: 'position', subjectId: 'pos-quan-ly', subjectLabel: 'Trưởng phòng' },
    };
    const step = stepOf(1, [dynamic, aKeToan], { exceptionApproval: { enabled: true, exceptionIds: ['exc-m'], resolved: [exceptionManager] } });
    const instance = instanceOf([step]);
    activateStep(instance, step, context({ managers }));
    restoreDynamicAssignments(step);
    expect(step.assignments.map((item) => item.id)).toEqual(['a-dyn', 'a-a']);
    activateStep(instance, step, context({ managers }));
    expect(step.assignments.some((item) => item.subjectId === 'du-phong')).toBe(false);
    expect(step.assignments.map((item) => item.id)).toEqual(['a-a']);
  });
});
