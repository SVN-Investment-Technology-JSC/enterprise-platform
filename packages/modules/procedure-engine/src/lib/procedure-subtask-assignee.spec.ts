import type {
  CreateProcedureDefinitionRequest,
  CreateProcedureStepInput,
  ProcedureInstance,
} from '@enterprise-platform/contracts-procedure-engine';
import type { ProcedureActor } from './domain/procedure-authorization.js';
import { procedureNotificationEvents } from './infrastructure/procedure-notification-events.js';
import { InMemoryProcedureStore } from './infrastructure/in-memory-procedure-store.js';
import type { InventoryTaskTemplateResolver } from './application/inventory-task-template.port.js';
import { ProcedureEngineApplication } from './application/procedure-engine.application.js';
import type { ProcedureClock, ProcedureIdGenerator } from './application/procedure-store.port.js';

const TEST_WORKSPACE_LINK = { projectId: '0a0a0a0a-0000-4000-8000-00000000d001', projectCode: 'DA-TEST' };

class FixedClock implements ProcedureClock {
  now(): Date {
    return new Date('2026-11-29T08:00:00.000Z');
  }
}

class SequentialIds implements ProcedureIdGenerator {
  private value = 0;
  next(): string {
    this.value += 1;
    return `id-${this.value.toString().padStart(5, '0')}`;
  }
}

function person(userId: string, extra: Partial<ProcedureActor> = {}): ProcedureActor {
  return {
    tenantId: 'tenant-subtask-assignee',
    userId,
    membershipId: userId,
    displayName: userId,
    canDesign: false,
    canPublish: false,
    // Tài khoản "Nhân viên" thường: không quyền thiết kế, không override, không giữ vai RACI nào.
    canCreateInstances: false,
    isOverride: false,
    organizationUnitIds: [],
    positionIds: [],
    ...extra,
  };
}

const designer = person('designer', { canDesign: true, canPublish: true, isOverride: true });
const requester = person('nguoi-tao', { canCreateInstances: true });
// Hồ Thọ giữ vai E qua chức danh phụ trách; Khoa là nhân viên khác phòng, không giữ vai nào.
const holderE = person('ho-tho', { positionIds: ['cd-truong-phong'] });
const approverC = person('nghiem-thu');
const khoa = person('0e1a4fcf-2e8c-408d-aebd-63600aa84998', { positionIds: ['cd-nhan-vien-khac-phong'] });
const outsider = person('nguoi-la');

const step = (
  key: string,
  order: number,
  name: string,
  assignments: CreateProcedureStepInput['assignments'],
): CreateProcedureStepInput => ({ key, order, name, assignments });

const DEFINITION: CreateProcedureDefinitionRequest = {
  code: 'SUA-CHUA',
  name: 'Sửa chữa',
  kind: 'process',
  category: 'technical',
  steps: [
    step('TAO', 1, 'Lập phiếu', [{ role: 'S', subjectType: 'user', subjectId: requester.userId }]),
    step('SC', 2, 'Thực hiện sửa chữa', [
      {
        role: 'E',
        subjectType: 'position',
        subjectId: 'cd-truong-phong',
        eTaskSource: 'inventory_asset',
        eTaskConfig: { assetCode: 'MAY-NEN-01' },
      },
      { role: 'C', subjectType: 'user', subjectId: approverC.userId },
    ]),
    step('KQ', 3, 'Xác nhận', [{ role: 'A', subjectType: 'user', subjectId: approverC.userId }]),
  ],
};

async function setup() {
  const store = new InMemoryProcedureStore();
  const inventory = {
    resolveAssetTaskTemplate: async () => [{ name: 'Tháo vỏ máy' }],
  } as unknown as InventoryTaskTemplateResolver;
  const application = new ProcedureEngineApplication(store, new FixedClock(), new SequentialIds(), inventory);
  const draft = await application.createDefinition(designer, DEFINITION);
  const definition = await application.publishDefinition(designer, draft.id);
  const started = await application.startInstance(requester, {
    workspaceLink: TEST_WORKSPACE_LINK,
    definitionId: definition.id,
    title: 'Sửa máy nén khí',
    idempotencyKey: 'start',
  });
  await application.applyAction(requester, started.id, { action: 'complete', idempotencyKey: 'k-s' });
  const beforeDecompose = await application.getInstance(holderE, started.id);
  const decomposed = await application.setSubtasks(holderE, started.id, {
    items: [
      { title: 'Tháo vỏ máy', weight: 25, assigneeId: khoa.userId, assigneeName: 'Nguyễn Đăng Khoa' },
      { title: 'Thay dây curoa', weight: 25, assigneeId: khoa.userId, assigneeName: 'Nguyễn Đăng Khoa' },
      { title: 'Lắp lại', weight: 25, assigneeId: 'nguoi-khac', assigneeName: 'Người khác' },
      { title: 'Chạy thử', weight: 25, assigneeId: holderE.userId, assigneeName: 'Hồ Thọ' },
    ],
  });
  return { application, instanceId: started.id, decomposed, beforeDecompose };
}

const subtaskOf = (instance: ProcedureInstance, title: string) => {
  const found = instance.subtasks?.find((item) => item.title === title);
  if (!found) throw new Error(`thiếu đầu việc ${title}`);
  return found;
};

describe('Người được giao đầu việc E(x) nhưng không giữ vai RACI nào (nhân viên khác phòng)', () => {
  it('thấy hồ sơ trong workspace, có đúng đầu việc của mình và tới lượt xử lý', async () => {
    const { application, instanceId } = await setup();
    const workspace = await application.getWorkspace(khoa);
    const mine = workspace.instances.find((item) => item.id === instanceId);
    expect(mine).toBeDefined();
    const authorization = mine?.authorization;
    expect(authorization?.myRoles).toEqual([]);
    expect(authorization?.availableActions).toEqual([]);
    expect(authorization?.canManageSubtasks).toBe(false);
    expect(authorization?.currentStepPart).toBe('act');
    expect(authorization?.canReadFeed).toBe(true);
    expect(authorization?.canComment).toBe(true);
    const titles = (mine?.subtasks ?? [])
      .filter((item) => authorization?.mySubtaskIds?.includes(item.id))
      .map((item) => item.title)
      .sort();
    expect(titles).toEqual(['Thay dây curoa', 'Tháo vỏ máy']);
  });

  it('người không liên quan thì không thấy hồ sơ', async () => {
    const { application, instanceId } = await setup();
    const workspace = await application.getWorkspace(outsider);
    expect(workspace.instances.some((item) => item.id === instanceId)).toBe(false);
  });

  it('tích xong được đầu việc của mình, không tích hộ người khác, không huỷ, không phân rã lại', async () => {
    const { application, instanceId, decomposed } = await setup();
    const mine = subtaskOf(decomposed, 'Tháo vỏ máy');
    const done = await application.completeSubtask(khoa, instanceId, mine.id);
    expect(subtaskOf(done, 'Tháo vỏ máy').status).toBe('completed');
    expect(done.authorization?.currentStepPart).toBe('act'); // còn một đầu việc nữa

    await expect(application.completeSubtask(khoa, instanceId, subtaskOf(decomposed, 'Lắp lại').id)).rejects.toMatchObject({
      code: 'forbidden',
    });
    await expect(application.cancelSubtask(khoa, instanceId, subtaskOf(decomposed, 'Thay dây curoa').id)).rejects.toMatchObject({
      code: 'forbidden',
    });
    await expect(
      application.setSubtasks(khoa, instanceId, { items: [{ title: 'Tự phân rã', weight: 100 }] }),
    ).rejects.toMatchObject({ code: 'forbidden' });

    const finished = await application.completeSubtask(khoa, instanceId, subtaskOf(decomposed, 'Thay dây curoa').id);
    expect(finished.authorization?.currentStepPart).toBe('done');
  });

  it('người giữ vai E vẫn tích / huỷ / phân rã lại được tất cả', async () => {
    const { application, instanceId, decomposed } = await setup();
    const byE = await application.completeSubtask(holderE, instanceId, subtaskOf(decomposed, 'Lắp lại').id);
    expect(subtaskOf(byE, 'Lắp lại').status).toBe('completed');
    const cancelled = await application.cancelSubtask(holderE, instanceId, subtaskOf(decomposed, 'Tháo vỏ máy').id);
    expect(subtaskOf(cancelled, 'Tháo vỏ máy').status).toBe('cancelled');
  });

  it('giao cho người ngoài mọi đơn vị vẫn được: server không ràng buộc người nhận theo phòng ban', async () => {
    const { application, instanceId } = await setup();
    const reassigned = await application.setSubtasks(holderE, instanceId, {
      items: [{ title: 'Việc cho người lạ', weight: 100, assigneeId: outsider.userId, assigneeName: 'Người lạ' }],
    });
    expect(reassigned.subtasks?.[0]?.assigneeId).toBe(outsider.userId);
    const workspace = await application.getWorkspace(outsider);
    expect(workspace.instances.some((item) => item.id === instanceId)).toBe(true);
  });

  it('xong bước E thì hồ sơ sang bước khác nhưng người được giao vẫn thấy hồ sơ trong danh sách', async () => {
    const { application, instanceId, decomposed } = await setup();
    await application.completeSubtask(khoa, instanceId, subtaskOf(decomposed, 'Tháo vỏ máy').id);
    await application.completeSubtask(khoa, instanceId, subtaskOf(decomposed, 'Thay dây curoa').id);
    await application.completeSubtask(holderE, instanceId, subtaskOf(decomposed, 'Lắp lại').id);
    await application.completeSubtask(holderE, instanceId, subtaskOf(decomposed, 'Chạy thử').id);
    await application.applyAction(holderE, instanceId, { action: 'complete', idempotencyKey: 'k-e' });
    await application.applyAction(approverC, instanceId, { action: 'approve', idempotencyKey: 'k-c' });
    const workspace = await application.getWorkspace(khoa);
    const mine = workspace.instances.find((item) => item.id === instanceId);
    expect(mine).toBeDefined();
    // Đầu việc chỉ tính ở bước hiện tại: sang bước khác thì không còn việc nào để tích.
    expect(mine?.authorization?.mySubtaskIds).toEqual([]);
  });
});

describe('Lưu phân rã phát thông báo giao việc', () => {
  it('ghi người lưu phân rã vào từng đầu việc, và mỗi người nhận (trừ người giao) được đúng một thông báo', async () => {
    const { decomposed, beforeDecompose } = await setup();
    expect(decomposed.subtasks?.every((item) => item.assignedById === holderE.userId)).toBe(true);
    const events = procedureNotificationEvents([beforeDecompose], [decomposed]).filter(
      (event) => event.type === 'procedure.subtask.assigned',
    );
    const recipients = events.map((event) => (event.payload.recipientUserIds as string[])[0]).sort();
    // Khoa 2 việc gộp một thông báo, 'nguoi-khac' 1 việc; Hồ Thọ tự nhận 'Chạy thử' nên không được báo.
    expect(recipients).toEqual([khoa.userId, 'nguoi-khac'].sort());
    const toKhoa = events.find((event) => (event.payload.recipientUserIds as string[])[0] === khoa.userId);
    expect(toKhoa?.payload).toMatchObject({ subtaskCount: 2, stepName: 'Thực hiện sửa chữa', actorUserId: holderE.userId });
  });

  it('lưu lại phân rã y nguyên thì không báo lại; đổi người một việc thì chỉ người mới được báo', async () => {
    const { application, instanceId, decomposed } = await setup();
    const same = await application.setSubtasks(holderE, instanceId, {
      items: (decomposed.subtasks ?? []).map((item) => ({
        title: item.title,
        weight: item.weight,
        assigneeId: item.assigneeId,
        assigneeName: item.assigneeName,
      })),
    });
    expect(procedureNotificationEvents([decomposed], [same]).filter((e) => e.type === 'procedure.subtask.assigned')).toEqual([]);

    const moved = await application.setSubtasks(holderE, instanceId, {
      items: (same.subtasks ?? []).map((item) => ({
        title: item.title,
        weight: item.weight,
        assigneeId: item.title === 'Lắp lại' ? outsider.userId : item.assigneeId,
        assigneeName: item.assigneeName,
      })),
    });
    const events = procedureNotificationEvents([same], [moved]).filter((e) => e.type === 'procedure.subtask.assigned');
    expect(events).toHaveLength(1);
    expect(events[0]?.payload).toMatchObject({ recipientUserIds: [outsider.userId], subtaskTitles: ['Lắp lại'] });
  });
});
