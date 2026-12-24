import type {
  CreateProcedureDefinitionRequest,
  CreateProcedureStepInput,
  ProcedureApprovalMode,
  ProcedureDefinition,
  ProcedureInstance,
} from '@enterprise-platform/contracts-procedure-engine';
import type { ProcedureActor } from '../domain/procedure-authorization.js';
import { buildApprovalSummary, buildStepApprovers } from '../domain/procedure-approval.js';
import { buildInstanceProgress, buildInstanceStatusEntry, stepPositionKey } from '../domain/procedure-progress.js';
import { inspectDefinitionForPublish } from '../domain/procedure-definition.policy.js';
import { InMemoryProcedureStore } from '../infrastructure/in-memory-procedure-store.js';
import type { DirectManagerChain, DirectManagerResolver } from './direct-manager.port.js';
import { ProcedureEngineApplication } from './procedure-engine.application.js';
import type { ProcedureClock, ProcedureIdGenerator } from './procedure-store.port.js';

const TEST_WORKSPACE_LINK = { projectId: '0a0a0a0a-0000-4000-8000-00000000d001', projectCode: 'DA-TEST' };

class TickingClock implements ProcedureClock {
  private minute = 0;
  now(): Date {
    this.minute += 1;
    return new Date(Date.UTC(2026, 11, 1, 1, this.minute));
  }
}

class SequentialIds implements ProcedureIdGenerator {
  private value = 0;
  next(): string {
    this.value += 1;
    return `id-${this.value.toString().padStart(5, '0')}`;
  }
}

class FakeManagers implements DirectManagerResolver {
  result: DirectManagerChain = { chain: [] };
  async chain(): Promise<DirectManagerChain> {
    return this.result;
  }
}

function person(userId: string, extra: Partial<ProcedureActor> = {}): ProcedureActor {
  return {
    tenantId: 'tenant-test',
    userId,
    membershipId: userId,
    displayName: `Người ${userId}`,
    canDesign: false,
    canPublish: false,
    canCreateInstances: true,
    isOverride: false,
    organizationUnitIds: [],
    positionIds: [],
    ...extra,
  };
}

const designer = person('designer', { canDesign: true, canPublish: true });
const admin = person('admin', { isOverride: true, displayName: 'Quản trị' });
const employee = person('emp');
const first = person('a1', { displayName: 'Nguyễn A' });
const second = person('a2', { displayName: 'Trần B' });
const third = person('a3', { displayName: 'Lê C', positionIds: ['pos-head'] });
const thirdTwin = person('a4', { displayName: 'Phạm D', positionIds: ['pos-head'] });

function approvalStep(
  approvalMode: ProcedureApprovalMode | undefined,
  assignments: CreateProcedureStepInput['assignments'],
): CreateProcedureStepInput {
  return { key: 'A_DUYET', order: 2, name: 'Phê duyệt', attributes: [], assignments, ...(approvalMode ? { approvalMode } : {}) };
}

function definitionInput(approval: CreateProcedureStepInput, extra: CreateProcedureStepInput[] = []): CreateProcedureDefinitionRequest {
  return {
    code: 'DON-NHIEU-NGUOI',
    name: 'Đơn hai người duyệt',
    kind: 'process',
    category: 'hr',
    steps: [
      { key: 'S_NOP', order: 1, name: 'Nộp đơn', attributes: [], assignments: [{ role: 'S', subjectType: 'user', subjectId: employee.userId }] },
      approval,
      ...extra,
    ],
  };
}

const twoUsers: CreateProcedureStepInput['assignments'] = [
  { role: 'A', subjectType: 'user', subjectId: first.userId, subjectLabel: 'Nguyễn A' },
  { role: 'A', subjectType: 'user', subjectId: second.userId, subjectLabel: 'Trần B' },
];

async function setup(input: CreateProcedureDefinitionRequest, managers = new FakeManagers()) {
  const store = new InMemoryProcedureStore();
  const application = new ProcedureEngineApplication(
    store,
    new TickingClock(),
    new SequentialIds(),
    undefined,
    undefined,
    managers,
  );
  const draft = await application.createDefinition(designer, input);
  const definition: ProcedureDefinition = await application.publishDefinition(designer, draft.id);
  const started = await application.startInstance(employee, {
    workspaceLink: TEST_WORKSPACE_LINK,
    definitionId: definition.id,
    title: 'Đơn nghỉ phép',
    idempotencyKey: 'start-1',
  });
  const atApproval = await application.applyAction(employee, started.id, { action: 'complete', idempotencyKey: 'submit' });
  const raw = async (): Promise<ProcedureInstance> => {
    const state = await store.read('tenant-test');
    return state.instances.find((item) => item.id === started.id) as ProcedureInstance;
  };
  const authOf = async (actor: ProcedureActor) =>
    (await application.getWorkspace(actor)).instances.find((item) => item.id === started.id)?.authorization;
  return { application, store, definition, instanceId: started.id, atApproval, raw, authOf };
}

const approve = (application: ProcedureEngineApplication, actor: ProcedureActor, id: string, key: string) =>
  application.applyAction(actor, id, { action: 'approve', idempotencyKey: key });

const approversOf = (instance: ProcedureInstance) => {
  const step = instance.steps.find((item) => item.key === 'A_DUYET');
  return step ? buildStepApprovers(instance, step).map((item) => [item.label, item.status, item.actorName ?? item.resolvedByName ?? null]) : [];
};

describe('Cách duyệt khi một bước có nhiều người duyệt', () => {
  describe('mặc định (không cấu hình) = một trong số những người duyệt là đủ (hành vi cũ)', () => {
    it('người đầu tiên duyệt là bước xong; người còn lại "không cần duyệt nữa" và bấm thì báo xung đột rõ ràng', async () => {
      const { application, instanceId, raw, definition } = await setup(definitionInput(approvalStep(undefined, twoUsers)));
      expect(definition.steps.find((step) => step.key === 'A_DUYET')?.approvalMode).toBeUndefined();

      const done = await approve(application, first, instanceId, 'a1');
      expect(done.status).toBe('completed');

      const instance = await raw();
      expect(approversOf(instance)).toEqual([
        ['Nguyễn A', 'approved', 'Nguyễn A'],
        ['Trần B', 'not_required', 'Nguyễn A'],
      ]);
      await expect(approve(application, second, instanceId, 'a2')).rejects.toMatchObject({ code: 'conflict' });
    });

    it('nhiều người vai R: người đầu tiên hoàn thành là pha R xong (đúng luật cũ của máy chạy)', async () => {
      const { application, instanceId, raw } = await setup(
        definitionInput(
          approvalStep(undefined, [
            { role: 'R', subjectType: 'user', subjectId: first.userId, subjectLabel: 'Nguyễn A' },
            { role: 'R', subjectType: 'user', subjectId: second.userId, subjectLabel: 'Trần B' },
            { role: 'A', subjectType: 'user', subjectId: third.userId, subjectLabel: 'Lê C' },
          ]),
        ),
      );
      await application.applyAction(first, instanceId, { action: 'complete', idempotencyKey: 'r1' });
      const instance = await raw();
      expect(instance.steps.find((step) => step.key === 'A_DUYET')?.currentRoleStage).toBe('A');
      expect(approversOf(instance)).toEqual([
        ['Nguyễn A', 'approved', 'Nguyễn A'],
        ['Trần B', 'not_required', 'Nguyễn A'],
        ['Lê C', 'pending', null],
      ]);
    });
  });

  describe('Tất cả người duyệt phải duyệt (all)', () => {
    it('bước chỉ xong khi mọi người đã duyệt; người đã duyệt không còn thao tác, danh sách hiện ai đã duyệt / đang chờ', async () => {
      const { application, instanceId, raw, authOf, definition } = await setup(definitionInput(approvalStep('all', twoUsers)));
      expect(definition.steps.find((step) => step.key === 'A_DUYET')?.approvalMode).toBe('all');

      const partial = await approve(application, first, instanceId, 'a1');
      expect(partial.status).toBe('running');
      expect(partial.steps.find((step) => step.key === 'A_DUYET')?.status).toBe('ready');
      expect(partial.activity[0]?.summary).toContain('(1/2)');
      expect(partial.activity[0]?.summary).toContain('Trần B');

      const firstAuth = await authOf(first);
      expect(firstAuth?.availableActions).not.toContain('approve');
      expect(firstAuth?.availableActions).not.toContain('reject');
      expect(firstAuth?.currentStepPart).toBe('done');
      expect(firstAuth?.canWithdraw).toBe(true);
      expect((await authOf(second))?.availableActions).toContain('approve');

      const instance = await raw();
      expect(approversOf(instance)).toEqual([
        ['Nguyễn A', 'approved', 'Nguyễn A'],
        ['Trần B', 'pending', null],
      ]);
      const entry = buildInstanceStatusEntry(instance);
      expect(entry.currentAssigneeName).toBe('Trần B');
      // Người đã duyệt phần mình không còn trong danh sách đang chờ.
      expect(entry.currentAssignees).toEqual([{ subjectType: 'user', subjectId: second.userId, label: 'Trần B' }]);
      expect(entry.approvalSummary).toMatchObject({ approvedCount: 1, requiredCount: 2 });
      expect(buildInstanceProgress(instance).steps.find((step) => step.name === 'Phê duyệt')).toMatchObject({
        approvalMode: 'all',
        approvers: [
          { label: 'Nguyễn A', status: 'approved', actorName: 'Nguyễn A' },
          { label: 'Trần B', status: 'pending' },
        ],
      });

      // Bấm lại (khoá khác) không được tính hai lần.
      await expect(approve(application, first, instanceId, 'a1-again')).rejects.toMatchObject({
        code: 'conflict',
        message: expect.stringContaining('đang chờ những người duyệt còn lại'),
      });
      // Cùng khoá: idempotent, không lỗi, không đổi gì.
      expect((await approve(application, first, instanceId, 'a1')).status).toBe('running');

      const done = await approve(application, second, instanceId, 'a2');
      expect(done.status).toBe('completed');
      expect(approversOf(await raw())).toEqual([
        ['Nguyễn A', 'approved', 'Nguyễn A'],
        ['Trần B', 'approved', 'Trần B'],
      ]);
      expect(buildApprovalSummary(await raw())).toMatchObject({ approvedCount: 2, requiredCount: 2 });
    });

    it('lượt duyệt chưa đủ người đổi dấu vị trí (để HRM nhận step_changed và cập nhật người đang chờ)', async () => {
      const { application, instanceId, raw } = await setup(definitionInput(approvalStep('all', twoUsers)));
      const before = stepPositionKey(await raw());
      await approve(application, first, instanceId, 'a1');
      expect(stepPositionKey(await raw())).not.toBe(before);
    });

    it('hai người bấm duyệt cùng lúc: xử lý lần lượt, bước xong đúng một lần, không ai bị tính hai lần', async () => {
      const { application, instanceId, raw } = await setup(definitionInput(approvalStep('all', twoUsers), [
        { key: 'B3', order: 3, name: 'Lưu hồ sơ', attributes: [], assignments: [{ role: 'R', subjectType: 'user', subjectId: third.userId }] },
      ]));
      const results = await Promise.allSettled([
        approve(application, first, instanceId, 'c1'),
        approve(application, second, instanceId, 'c2'),
        approve(application, first, instanceId, 'c1-dup'),
      ]);
      expect(results.map((item) => item.status)).toEqual(['fulfilled', 'fulfilled', 'rejected']);
      const instance = await raw();
      const step = instance.steps.find((item) => item.key === 'A_DUYET');
      expect(step?.status).toBe('completed');
      expect(step?.stageDecisions?.filter((item) => item.decision === 'approved').map((item) => item.userId)).toEqual(['a1', 'a2']);
      expect(instance.currentStepId).toBe(instance.steps.find((item) => item.key === 'B3')?.id);
      // Bước kế chỉ được kích hoạt một lần (một mục đường đi).
      expect(instance.path?.filter((entry) => entry.stepInstanceId === instance.currentStepId)).toHaveLength(1);
    });

    it('một người từ chối là đơn kết thúc, kể cả khi người kia đã duyệt', async () => {
      const { application, instanceId, raw } = await setup(definitionInput(approvalStep('all', twoUsers)));
      await approve(application, first, instanceId, 'a1');
      const rejected = await application.applyAction(second, instanceId, {
        action: 'reject',
        comment: 'Không đồng ý',
        idempotencyKey: 'r2',
      });
      expect(rejected.status).toBe('rejected');
      expect(approversOf(await raw())).toEqual([
        ['Nguyễn A', 'approved', 'Nguyễn A'],
        ['Trần B', 'rejected', 'Trần B'],
      ]);
    });

    it('từ chối trước: người còn lại "không cần duyệt nữa"', async () => {
      const { application, instanceId, raw } = await setup(definitionInput(approvalStep('all', twoUsers)));
      await application.applyAction(first, instanceId, { action: 'reject', comment: 'Sai thông tin', idempotencyKey: 'r1' });
      expect(approversOf(await raw())).toEqual([
        ['Nguyễn A', 'rejected', 'Nguyễn A'],
        ['Trần B', 'not_required', 'Nguyễn A'],
      ]);
    });

    it('hoàn duyệt lượt duyệt chưa đủ người: suất của người đó trở lại chờ duyệt', async () => {
      const { application, instanceId, raw, authOf } = await setup(definitionInput(approvalStep('all', twoUsers)));
      await approve(application, first, instanceId, 'a1');
      await application.applyAction(first, instanceId, { action: 'withdraw', idempotencyKey: 'w1' });
      const instance = await raw();
      expect(instance.steps.find((step) => step.key === 'A_DUYET')?.currentRoleStage).toBe('A');
      expect(approversOf(instance)).toEqual([
        ['Nguyễn A', 'pending', null],
        ['Trần B', 'pending', null],
      ]);
      expect((await authOf(first))?.availableActions).toContain('approve');
    });

    it('chức danh nhiều người giữ là MỘT suất: một người giữ chức danh duyệt là đủ cho suất đó', async () => {
      const { application, instanceId, raw, authOf } = await setup(
        definitionInput(
          approvalStep('all', [
            { role: 'A', subjectType: 'user', subjectId: first.userId, subjectLabel: 'Nguyễn A' },
            { role: 'A', subjectType: 'position', subjectId: 'pos-head', subjectLabel: 'Trưởng phòng' },
          ]),
        ),
      );
      await approve(application, third, instanceId, 'p1');
      expect((await authOf(thirdTwin))?.availableActions).not.toContain('approve');
      expect(approversOf(await raw())).toEqual([
        ['Nguyễn A', 'pending', null],
        ['Trưởng phòng', 'approved', 'Lê C'],
      ]);
      expect((await approve(application, first, instanceId, 'p2')).status).toBe('completed');
    });

    it('có quản lý trực tiếp: chỉ quản lý là một suất, người dự phòng không phải duyệt', async () => {
      const managers = new FakeManagers();
      managers.result = {
        initiatorPositionId: 'pos-emp',
        chain: [{ positionId: 'pos-manager', positionName: 'Quản lý trực tiếp', holderUserIds: ['mgr'] }],
      };
      const { application, instanceId, raw } = await setup(
        definitionInput(
          approvalStep('all', [
            {
              role: 'A',
              subjectType: 'initiator_manager',
              subjectId: '',
              managerFallback: { subjectType: 'user', subjectId: second.userId, subjectLabel: 'Trần B (dự phòng)' },
            },
            { role: 'A', subjectType: 'user', subjectId: first.userId, subjectLabel: 'Nguyễn A' },
          ]),
        ),
        managers,
      );
      expect(buildApprovalSummary(await raw()).requiredCount).toBe(2);
      // Người dự phòng không được giao khi đã có quản lý: không duyệt được.
      await expect(approve(application, second, instanceId, 'fb')).rejects.toThrow();
      const manager = person('mgr', { positionIds: ['pos-manager'] });
      await approve(application, manager, instanceId, 'mg');
      expect(approversOf(await raw())).toEqual([
        ['Quản lý trực tiếp', 'approved', 'Người mgr'],
        ['Nguyễn A', 'pending', null],
      ]);
      expect((await approve(application, first, instanceId, 'a1')).status).toBe('completed');
    });

    it('không có quản lý: người dự phòng là suất của vai động và duyệt thay', async () => {
      const managers = new FakeManagers();
      managers.result = { initiatorPositionId: 'pos-emp', chain: [] };
      const { application, instanceId, raw } = await setup(
        definitionInput(
          approvalStep('all', [
            {
              role: 'A',
              subjectType: 'initiator_manager',
              subjectId: '',
              managerFallback: { subjectType: 'user', subjectId: second.userId, subjectLabel: 'Trần B (dự phòng)' },
            },
            { role: 'A', subjectType: 'user', subjectId: first.userId, subjectLabel: 'Nguyễn A' },
          ]),
        ),
        managers,
      );
      expect(buildApprovalSummary(await raw()).requiredCount).toBe(2);
      await approve(application, second, instanceId, 'fb');
      expect((await approve(application, first, instanceId, 'a1')).status).toBe('completed');
    });

    it('quản trị can thiệp duyệt thay mọi suất còn chờ', async () => {
      const { application, instanceId, raw } = await setup(definitionInput(approvalStep('all', twoUsers)));
      await approve(application, first, instanceId, 'a1');
      expect((await approve(application, admin, instanceId, 'adm')).status).toBe('completed');
      const step = (await raw()).steps.find((item) => item.key === 'A_DUYET');
      expect(step?.stageDecisions?.at(-1)).toMatchObject({ userId: 'admin', override: true, slotIds: [expect.any(String)] });
      expect(approversOf(await raw())).toEqual([
        ['Nguyễn A', 'approved', 'Nguyễn A'],
        ['Trần B', 'approved', 'Quản trị'],
      ]);
    });

    it('người được uỷ quyền chỉ nhận suất của người uỷ quyền, duyệt lại không nhận thêm suất', async () => {
      const { application, instanceId, raw, authOf } = await setup(definitionInput(approvalStep('all', twoUsers)));
      const deputy = person('deputy', { displayName: 'Võ Phó' });
      await application.delegate(first, instanceId, { delegatedTo: deputy.userId, reason: 'Đi công tác' });
      await approve(application, deputy, instanceId, 'd1');
      expect(approversOf(await raw())).toEqual([
        ['Nguyễn A', 'approved', 'Võ Phó'],
        ['Trần B', 'pending', null],
      ]);
      expect((await authOf(deputy))?.availableActions).not.toContain('approve');
      await expect(approve(application, deputy, instanceId, 'd2')).rejects.toMatchObject({ code: 'conflict' });
      expect((await approve(application, second, instanceId, 'a2')).status).toBe('completed');
    });

    it('trả lại rồi gửi lại: lượt duyệt cũ không còn tính', async () => {
      const { application, instanceId, raw } = await setup(definitionInput(approvalStep('all', twoUsers)));
      await approve(application, first, instanceId, 'a1');
      await application.applyAction(second, instanceId, { action: 'return', comment: 'Bổ sung', idempotencyKey: 'ret' });
      expect(approversOf(await raw())).toEqual([
        ['Nguyễn A', 'approved', 'Nguyễn A'],
        ['Trần B', 'returned', 'Trần B'],
      ]);
      await application.applyAction(employee, instanceId, { action: 'complete', idempotencyKey: 'resubmit' });
      expect(approversOf(await raw())).toEqual([
        ['Nguyễn A', 'pending', null],
        ['Trần B', 'pending', null],
      ]);
    });
  });

  describe('định nghĩa', () => {
    it('từ chối chế độ không hợp lệ; cảnh báo khi đặt "tất cả" mà chỉ có một người duyệt', async () => {
      const store = new InMemoryProcedureStore();
      const application = new ProcedureEngineApplication(store, new TickingClock(), new SequentialIds());
      await expect(
        application.createDefinition(
          designer,
          definitionInput(approvalStep('every' as ProcedureApprovalMode, twoUsers)),
        ),
      ).rejects.toMatchObject({ code: 'validation' });

      const single = await application.createDefinition(
        designer,
        definitionInput(approvalStep('all', [twoUsers[0] as CreateProcedureStepInput['assignments'][number]])),
      );
      expect(inspectDefinitionForPublish(single).warnings.map((item) => item.message).join(' ')).toContain(
        'chưa có tác dụng',
      );
      const updated = await application.updateDefinition(designer, single.id, {
        steps: definitionInput(approvalStep('all', twoUsers)).steps,
      });
      expect(updated.steps.find((step) => step.key === 'A_DUYET')?.approvalMode).toBe('all');
      expect(inspectDefinitionForPublish(updated).warnings).toEqual([]);
    });
  });

  it('hồ sơ cũ (chưa ghi quyết định từng người): dựng người đã duyệt từ nhật ký', async () => {
    const { application, instanceId, raw } = await setup(definitionInput(approvalStep(undefined, twoUsers)));
    await approve(application, first, instanceId, 'a1');
    const instance = await raw();
    const legacy: ProcedureInstance = {
      ...instance,
      steps: instance.steps.map((step) => ({ ...step, stageDecisions: undefined })),
    };
    expect(approversOf(legacy)).toEqual([['Nguyễn A', 'approved', 'Nguyễn A']]);
  });
});
