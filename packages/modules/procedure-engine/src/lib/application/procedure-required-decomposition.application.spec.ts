import type {
  CreateProcedureDefinitionRequest,
  CreateProcedureStepInput,
} from '@enterprise-platform/contracts-procedure-engine';
import type { ProcedureActor } from '../domain/procedure-authorization.js';
import { InMemoryProcedureStore } from '../infrastructure/in-memory-procedure-store.js';
import type { InventoryTaskTemplateResolver } from './inventory-task-template.port.js';
import { ProcedureEngineApplication } from './procedure-engine.application.js';

const TENANT = 'tenant-bat-buoc-phan-ra';
const WORKSPACE_LINK = { projectId: '0a0a0a0a-0000-4000-8000-00000000d001', projectCode: 'DA-TEST' };

function person(userId: string, extra: Partial<ProcedureActor> = {}): ProcedureActor {
  return {
    tenantId: TENANT,
    userId,
    membershipId: userId,
    displayName: userId,
    canDesign: false,
    canPublish: false,
    canCreateInstances: false,
    isOverride: false,
    organizationUnitIds: [],
    positionIds: [],
    ...extra,
  };
}

const designer = person('designer', { canDesign: true, canPublish: true });
const admin = person('quan-tri', { isOverride: true, canDesign: true, canPublish: true });
const requester = person('nguoi-tao', { canCreateInstances: true });
const holderE = person('ho-tho', { positionIds: ['cd-truong-phong'] });
const approver = person('nghiem-thu');

const step = (
  key: string,
  order: number,
  name: string,
  assignments: CreateProcedureStepInput['assignments'],
): CreateProcedureStepInput => ({ key, order, name, assignments });

const definitionOf = (): CreateProcedureDefinitionRequest => ({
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
        eTaskSource: 'inventory_asset' as const,
        eTaskConfig: { assetCode: 'MAY-NEN-01' },
      },
      { role: 'C', subjectType: 'user', subjectId: approver.userId },
    ]),
    step('KQ', 3, 'Xác nhận', [{ role: 'A', subjectType: 'user', subjectId: approver.userId }]),
  ],
});

async function setup(withTemplate = true) {
  const store = new InMemoryProcedureStore();
  const inventory = { resolveAssetTaskTemplate: async () => [{ name: 'Tháo vỏ máy' }, { name: 'Lắp lại' }] } as unknown as InventoryTaskTemplateResolver;
  let id = 0;
  const application = new ProcedureEngineApplication(
    store,
    { now: () => new Date('2026-11-29T08:00:00.000Z') },
    { next: () => `id-${(id += 1).toString().padStart(5, '0')}` },
    inventory,
  );
  const draft = await application.createDefinition(designer, definitionOf());
  const definition = await application.publishDefinition(designer, draft.id);
  const started = await application.startInstance(requester, {
    workspaceLink: WORKSPACE_LINK,
    definitionId: definition.id,
    title: 'Sửa máy nén khí',
    idempotencyKey: 'start',
  });
  if (!withTemplate) {
    // Thiết bị không có đầu việc mẫu: gỡ mẫu khỏi bước E của hồ sơ.
    await store.transaction(TENANT, (state) => {
      const instance = state.instances.find((item) => item.id === started.id);
      if (!instance) throw new Error('missing');
      for (const item of instance.steps) {
        for (const assignment of item.assignments) {
          if (assignment.eTaskConfig) assignment.eTaskConfig = { ...assignment.eTaskConfig, taskTemplate: undefined };
        }
      }
      return instance;
    });
  }
  await application.applyAction(requester, started.id, { action: 'complete', idempotencyKey: 'k-s' });
  return { application, store, instanceId: started.id };
}

const MESSAGE =
  'Bước “Thực hiện sửa chữa” có 2 đầu việc mẫu của thiết bị nhưng chưa phân rã. ' +
  'Vào Phân rã & Giao việc → Lưu phân rã trước khi hoàn thành.';

describe('Bắt buộc phân rã đầu việc mẫu của thiết bị trước khi kết thúc bước', () => {
  it('chặn 409 khi hoàn thành bước E có đầu việc mẫu mà hồ sơ chưa từng phân rã', async () => {
    const { application, instanceId } = await setup();
    await expect(
      application.applyAction(holderE, instanceId, { action: 'complete', idempotencyKey: 'k-e' }),
    ).rejects.toMatchObject({ code: 'conflict', message: MESSAGE });

    // Hồ sơ không bị đổi: vẫn ở pha E của bước.
    const after = await application.getInstance(holderE, instanceId);
    expect(after.steps.find((item) => item.id === after.currentStepId)?.currentRoleStage).toBe('E');
  });

  it('cho qua sau khi Lưu phân rã và làm xong các đầu việc', async () => {
    const { application, instanceId } = await setup();
    const decomposed = await application.setSubtasks(holderE, instanceId, {
      items: [
        { title: 'Tháo vỏ máy', weight: 50 },
        { title: 'Lắp lại', weight: 50 },
      ],
    });
    for (const subtask of decomposed.subtasks ?? []) {
      await application.completeSubtask(holderE, instanceId, subtask.id);
    }
    const done = await application.applyAction(holderE, instanceId, { action: 'complete', idempotencyKey: 'k-e' });
    expect(done.steps.find((item) => item.id === done.currentStepId)?.currentRoleStage).toBe('C');
  });

  it('đã phân rã rồi huỷ hết có chủ ý thì cho qua (chỉ chặn khi chưa từng phân rã)', async () => {
    const { application, instanceId } = await setup();
    const decomposed = await application.setSubtasks(holderE, instanceId, {
      items: [{ title: 'Việc duy nhất', weight: 100 }],
    });
    await application.cancelSubtask(holderE, instanceId, decomposed.subtasks?.[0]?.id ?? '');
    await expect(
      application.applyAction(holderE, instanceId, { action: 'complete', idempotencyKey: 'k-e' }),
    ).resolves.toBeDefined();
  });

  it('không chặn khi bước không có đầu việc mẫu của thiết bị', async () => {
    const { application, instanceId } = await setup(false);
    await expect(
      application.applyAction(holderE, instanceId, { action: 'complete', idempotencyKey: 'k-e' }),
    ).resolves.toBeDefined();
  });

  it('quản trị override đi qua được và lịch sử ghi rõ đã bỏ qua phân rã', async () => {
    const { application, instanceId } = await setup();
    const done = await application.applyAction(admin, instanceId, { action: 'complete', idempotencyKey: 'k-admin' });
    const entry = done.activity.find((item) => item.idempotencyKey === 'action:k-admin');
    expect(entry?.summary).toContain('Quản trị bỏ qua phân rã');
    expect(entry?.summary).toContain('2 đầu việc mẫu');
  });
});
