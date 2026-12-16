import {
  PROJECT_ALLOCATION_UPDATE_APP_MESSAGE,
  type CreateProcedureDefinitionRequest,
  type CreateProcedureStepInput,
  type ProcedureDefinition,
  type ProcedureFinanceCapabilities,
  type ProcedureInstance,
  type ProcedureProjectAllocationInput,
  type ProcedureRaciRole,
  type ProcedureStepIntegration,
} from '@enterprise-platform/contracts-procedure-engine';
import type { ProcedureActor } from '../domain/procedure-authorization.js';
import { financeStepEvents } from '../domain/procedure-finance-step.js';
import { redactSensitiveForActor } from '../domain/procedure-sensitive.js';
import {
  WORKSPACE_LINK_REMOVED_EVENT,
  WORKSPACE_LINK_REQUESTED_EVENT,
  workspaceLinkEvents,
} from '../domain/procedure-workspace-link.js';
import { InMemoryProcedureStore } from '../infrastructure/in-memory-procedure-store.js';
import type { FinanceIntegrationResolver } from './finance-integration.port.js';
import { ProcedureFinanceEvents } from './finance-step-events.js';
import type { InitiatorActorResolver } from './initiator-actor.port.js';
import { ProcedureEngineApplication } from './procedure-engine.application.js';
import type { ProcedureClock, ProcedureIdGenerator } from './procedure-store.port.js';
import { ProcedureWorkspaceEvents } from './workspace-link-events.js';

/**
 * Hồ sơ nhiều dự án: một luồng duyệt, bảng phân bổ theo dự án, bước Tài chính tách mỗi dự án một phiếu, mỗi dự án phụ một
 * công việc Workspace. Hồ sơ/mẫu một dự án giữ nguyên hành vi (xem procedure-finance-step.application.spec.ts).
 */
const TENANT = 'tenant-split';

class FixedClock implements ProcedureClock {
  now(): Date {
    return new Date('2026-12-16T08:00:00.000Z');
  }
}

let idCounter = 0;
class SequentialIds implements ProcedureIdGenerator {
  next(): string {
    idCounter += 1;
    return `00000000-0000-4000-8000-${idCounter.toString().padStart(12, '0')}`;
  }
}

class FakeFinance implements FinanceIntegrationResolver {
  split = true;
  async capabilities(): Promise<ProcedureFinanceCapabilities> {
    return { voucherKinds: ['PAYMENT', 'RECEIPT'], ...(this.split ? { splitByProject: true } : {}) };
  }
}

const ACCOUNTANT_POSITION = 'pos-ke-toan';
function person(userId: string, extra: Partial<ProcedureActor> = {}): ProcedureActor {
  return {
    tenantId: TENANT,
    userId,
    membershipId: userId,
    displayName: userId,
    canDesign: false,
    canPublish: false,
    canCreateInstances: true,
    isOverride: false,
    organizationUnitIds: [],
    positionIds: [],
    ...extra,
  };
}
const designer = person('designer', { canDesign: true, canPublish: true, isOverride: true });
const requester = person('nv-de-nghi');
const manager = person('truong-phong');
const accountant = person('ke-toan-1', { positionIds: [ACCOUNTANT_POSITION] });
const viewer = person('nguoi-xem', { canReadSensitive: false } as Partial<ProcedureActor>);

class FakeOrganization implements InitiatorActorResolver {
  readonly people = new Map([accountant, requester, manager].map((item) => [item.userId, item]));
  async resolve(_tenantId: string, userId: string): Promise<ProcedureActor | null> {
    return this.people.get(userId) ?? null;
  }
}

const assign = (role: ProcedureRaciRole, subjectId: string, subjectType: 'user' | 'position' = 'user') => ({
  role,
  subjectType,
  subjectId,
  subjectLabel: subjectType === 'position' ? 'Kế toán thanh toán' : subjectId,
});
const step = (key: string, order: number, name: string, assignments: CreateProcedureStepInput['assignments'], extra: Partial<CreateProcedureStepInput> = {}) =>
  ({ key, order, name, assignments, ...extra }) as CreateProcedureStepInput;

function splitInput(integration: Partial<ProcedureStepIntegration> = {}, overrides: Partial<CreateProcedureDefinitionRequest> = {}): CreateProcedureDefinitionRequest {
  return {
    code: 'DE-NGHI-TT-NHIEU',
    name: 'Đề nghị thanh toán nhiều dự án',
    kind: 'process',
    category: 'finance',
    attributes: [
      { id: '', code: 'so_tien', name: 'Số tiền đề nghị', type: 'money', required: true },
      { id: '', code: 'nguoi_nhan', name: 'Người nhận', type: 'text', required: false },
      { id: '', code: 'noi_dung', name: 'Nội dung', type: 'text', required: false },
    ],
    steps: [
      step('DE_NGHI', 1, 'Lập đề nghị', [assign('S', requester.userId)]),
      step('DUYET', 2, 'Trưởng phòng duyệt', [assign('A', manager.userId)]),
      step('CHI_TIEN', 3, 'Chi tiền', [assign('R', ACCOUNTANT_POSITION, 'position'), assign('I', requester.userId)], {
        integration: { module: 'finance', action: 'voucher', voucherKind: 'PAYMENT', returnToStepId: 'DE_NGHI', splitByProject: true, ...integration },
      }),
    ],
    ...overrides,
  };
}

const PROJECTS = Array.from({ length: 60 }, (_, index) => ({
  projectId: `0a0a0a0a-0000-4000-8000-${(index + 1).toString().padStart(12, '0')}`,
  projectCode: `DA${String(index + 1).padStart(2, '0')}`,
  projectName: `Dự án ${index + 1}`,
}));
const row = (index: number, amount: number, extra: Partial<ProcedureProjectAllocationInput> = {}): ProcedureProjectAllocationInput => ({
  ...(PROJECTS[index] as (typeof PROJECTS)[0]),
  amount,
  ...extra,
});

function setup(finance = new FakeFinance()) {
  const store = new InMemoryProcedureStore();
  const application = new ProcedureEngineApplication(
    store,
    new FixedClock(),
    new SequentialIds(),
    undefined,
    undefined,
    undefined,
    new FakeOrganization(),
    undefined,
    finance,
  );
  const reload = async (id: string) => (await store.read(TENANT)).instances.find((item) => item.id === id) as ProcedureInstance;
  return { store, application, finance, reload, events: new ProcedureFinanceEvents(application) };
}

async function publish(application: ProcedureEngineApplication, input: CreateProcedureDefinitionRequest): Promise<ProcedureDefinition> {
  const draft = await application.createDefinition(designer, input);
  return application.publishDefinition(designer, draft.id);
}

const current = (instance: ProcedureInstance) => instance.steps.find((item) => item.id === instance.currentStepId);
const financeStepOf = (instance: ProcedureInstance) => instance.steps.find((item) => item.key === 'CHI_TIEN');

let sequence = 0;
async function start(application: ProcedureEngineApplication, definition: ProcedureDefinition, allocations: ProcedureProjectAllocationInput[]) {
  sequence += 1;
  return application.startInstance(requester, {
    definitionId: definition.id,
    title: 'Thanh toán vật tư tháng 12',
    idempotencyKey: `start-${sequence}`,
    projectAllocations: allocations,
  });
}

/** Người lập nộp (kèm người nhận, nội dung chung), trưởng phòng duyệt: hồ sơ tới bước Tài chính. */
async function reachFinance(application: ProcedureEngineApplication, instanceId: string) {
  sequence += 1;
  await application.applyAction(requester, instanceId, {
    action: 'complete',
    idempotencyKey: `submit-${sequence}`,
    attributeValues: {
      'process:nguoi_nhan': { type: 'text', value: 'Công ty Vật tư X' },
      'process:noi_dung': { type: 'text', value: 'Thanh toán vật tư' },
    },
  });
  return application.applyAction(manager, instanceId, { action: 'approve', idempotencyKey: `approve-${sequence}` });
}

describe('Hồ sơ nhiều dự án — mẫu quy trình', () => {
  it('công bố được khi Tài chính hỗ trợ; giữ công tắc và giới hạn số dự án', async () => {
    const { application } = setup();
    const definition = await publish(application, splitInput({ maxProjects: 5 }));
    expect(definition.steps.find((item) => item.key === 'CHI_TIEN')?.integration).toMatchObject({ splitByProject: true, maxProjects: 5 });
  });

  it('Tài chính chưa sẵn sàng (pha 2 chưa áp) thì không công bố được mẫu bật tách phiếu; mẫu không bật vẫn công bố bình thường', async () => {
    const finance = new FakeFinance();
    finance.split = false;
    const { application } = setup(finance);
    const draft = await application.createDefinition(designer, splitInput());
    await expect(application.publishDefinition(designer, draft.id)).rejects.toThrow('chưa sẵn sàng tách phiếu theo dự án');
    const plain = await publish(application, splitInput({ splitByProject: false }, { code: 'DE-NGHI-DON' }));
    expect(plain.status).toBe('published');
  });

  it('tách phiếu không dùng công thức số tiền và cần số tiền cấp quy trình', async () => {
    const { application } = setup();
    const formula = await application.createDefinition(designer, splitInput({ formulas: { amount: '[so_tien] * 2' } }));
    await expect(application.publishDefinition(designer, formula.id)).rejects.toThrow('không dùng công thức số tiền');
    const noAmount = await application.createDefinition(designer, splitInput({}, { code: 'KHONG-SO-TIEN', attributes: [] }));
    await expect(application.publishDefinition(designer, noAmount.id)).rejects.toThrow(/số tiền/);
  });

  it('số dự án tối đa không hợp lệ bị chặn lúc lưu nháp', async () => {
    const { application } = setup();
    await expect(application.createDefinition(designer, splitInput({ maxProjects: 0 }))).rejects.toThrow('số nguyên dương');
  });
});

describe('Hồ sơ nhiều dự án — mở và sửa hồ sơ', () => {
  it('ứng dụng cũ không gửi bảng phân bổ: báo cập nhật ứng dụng; mẫu không tách phiếu thì không nhận bảng phân bổ', async () => {
    const { application } = setup();
    const definition = await publish(application, splitInput());
    await expect(
      application.startInstance(requester, {
        definitionId: definition.id,
        title: 'App cũ',
        idempotencyKey: 'old-app',
        workspaceLink: { projectId: PROJECTS[0]?.projectId as string, projectCode: 'DA01' },
      }),
    ).rejects.toThrow(PROJECT_ALLOCATION_UPDATE_APP_MESSAGE);
    const plain = await publish(application, splitInput({ splitByProject: false }, { code: 'DON' }));
    await expect(start(application, plain, [row(0, 100)])).rejects.toThrow('không chia số tiền theo dự án');
  });

  it('kiểm bảng phân bổ: trùng dự án, số tiền ≤ 0, quá số dự án cho phép', async () => {
    const { application } = setup();
    const definition = await publish(application, splitInput({ maxProjects: 2 }));
    await expect(start(application, definition, [row(0, 100), row(0, 200)])).rejects.toThrow('đã có ở dòng 1');
    await expect(start(application, definition, [row(0, 0)])).rejects.toThrow('lớn hơn 0');
    await expect(start(application, definition, [row(0, -5)])).rejects.toThrow('lớn hơn 0');
    await expect(start(application, definition, [row(0, 1), row(1, 1), row(2, 1)])).rejects.toThrow('tối đa 2 dự án');
    await expect(start(application, definition, [])).rejects.toThrow('Thêm ít nhất một dự án');
  });

  it('mở hồ sơ 3 dự án: số tiền hồ sơ = tổng, dự án chính là dòng đầu, mỗi dự án phụ một công việc chờ Workspace tạo', async () => {
    const { application, store } = setup();
    const definition = await publish(application, splitInput());
    const before = (await store.read(TENANT)).instances;
    const instance = await start(application, definition, [row(0, 1_000_000), row(1, 2_000_000, { counterpartyName: 'Nhà thầu B' }), row(2, 3_500_000)]);
    expect(instance.projectAllocations?.map((item) => [item.projectCode, item.amount])).toEqual([
      ['DA01', 1_000_000],
      ['DA02', 2_000_000],
      ['DA03', 3_500_000],
    ]);
    expect(new Set(instance.projectAllocations?.map((item) => item.key)).size).toBe(3);
    expect(instance.attributeValues?.['process:so_tien']?.value).toEqual({ type: 'money', value: 6_500_000 });
    expect(instance.workspaceLink).toMatchObject({ projectId: PROJECTS[0]?.projectId, allocationKey: instance.projectAllocations?.[0]?.key, status: 'pending' });
    expect(instance.extraWorkspaceLinks?.map((item) => [item.projectCode, item.status, item.allocationKey])).toEqual([
      ['DA02', 'pending', instance.projectAllocations?.[1]?.key],
      ['DA03', 'pending', instance.projectAllocations?.[2]?.key],
    ]);
    const events = workspaceLinkEvents(before, (await store.read(TENANT)).instances).filter((event) => event.type === WORKSPACE_LINK_REQUESTED_EVENT);
    expect(events.map((event) => [(event.payload as { projectId?: string }).projectId, (event.payload as { allocationKey?: string }).allocationKey])).toEqual([
      [PROJECTS[0]?.projectId, undefined],
      [PROJECTS[1]?.projectId, instance.projectAllocations?.[1]?.key],
      [PROJECTS[2]?.projectId, instance.projectAllocations?.[2]?.key],
    ]);
    // Nhập tay số tiền khác tổng: server ghi đè lại bằng tổng.
    await application.saveAttributeValues(requester, instance.id, { values: { 'process:so_tien': { type: 'money', value: 1 } }, idempotencyKey: 'tay' });
    expect((await application.getInstance(requester, instance.id)).attributeValues?.['process:so_tien']?.value).toEqual({ type: 'money', value: 6_500_000 });
  });

  it('Workspace báo công việc của dự án phụ: ghi vào đúng liên kết; từ chối một dự án không ảnh hưởng dự án khác', async () => {
    const { application, reload } = setup();
    const definition = await publish(application, splitInput());
    const instance = await start(application, definition, [row(0, 1), row(1, 2), row(2, 3)]);
    const keys = instance.projectAllocations?.map((item) => item.key) ?? [];
    const workspace = new ProcedureWorkspaceEvents(application, undefined as never);
    await workspace.handle(TENANT, 'workspace.work_item.procedure_linked', {
      instanceId: instance.id,
      workItemId: 'wi-main',
      workItemCode: 'CV001',
      projectId: PROJECTS[0]?.projectId,
      projectCode: 'DA01',
    });
    await workspace.handle(TENANT, 'workspace.work_item.procedure_linked', {
      instanceId: instance.id,
      allocationKey: keys[1],
      workItemId: 'wi-b',
      workItemCode: 'CV010',
      projectId: PROJECTS[1]?.projectId,
      projectCode: 'DA02',
    });
    await workspace.handle(TENANT, 'workspace.work_item.procedure_link_rejected', { instanceId: instance.id, allocationKey: keys[2], reason: 'Không phải thành viên' });
    const after = await reload(instance.id);
    expect(after.workspaceLink).toMatchObject({ status: 'linked', workItemId: 'wi-main' });
    expect(after.extraWorkspaceLinks).toEqual([
      expect.objectContaining({ allocationKey: keys[1], status: 'linked', workItemId: 'wi-b', workItemCode: 'CV010' }),
      expect.objectContaining({ allocationKey: keys[2], status: 'rejected', error: 'Không phải thành viên' }),
    ]);
  });
});

describe('Hồ sơ nhiều dự án — bước Tài chính', () => {
  async function ready(rows = [row(0, 1_000_000), row(1, 2_000_000, { counterpartyName: 'Nhà thầu B', content: 'Riêng B' }), row(2, 3_000_000)]) {
    const context = setup();
    const definition = await publish(context.application, splitInput());
    const started = await start(context.application, definition, rows);
    const before = (await context.store.read(TENANT)).instances;
    const instance = await reachFinance(context.application, started.id);
    const after = (await context.store.read(TENANT)).instances;
    const stepId = current(instance)?.id ?? '';
    const keys = instance.projectAllocations?.map((item) => item.key) ?? [];
    const base = { instanceId: instance.id, stepInstanceId: stepId, activation: 1 };
    const linkAll = async () => {
      for (const [index, key] of keys.entries())
        await context.events.handle(TENANT, 'finance.voucher.linked', {
          ...base,
          voucherId: `v-${index}`,
          code: `NHAP_PC_${index}`,
          status: 'DRAFT',
          amount: rows[index]?.amount,
          allocationKey: key,
          allocationCount: keys.length,
        });
    };
    const posted = (index: number, activation = 1) =>
      context.events.handle(TENANT, 'finance.voucher.posted', {
        ...base,
        activation,
        voucherId: `v-${index}`,
        code: `PC-${index}`,
        amount: rows[index]?.amount,
        postedAt: `2026-12-16T08:0${index}:00.000Z`,
        postedBy: accountant.userId,
        postedByName: 'Kế toán 1',
        allocationKey: keys[index],
        allocationCount: keys.length,
      });
    const cancelled = (index: number, activation = 1) =>
      context.events.handle(TENANT, 'finance.voucher.cancelled', {
        ...base,
        activation,
        voucherId: `v-${index}`,
        code: `NHAP_PC_${index}`,
        allocationKey: keys[index],
        allocationCount: keys.length,
        wasPosted: false,
        reason: `Huỷ phiếu ${index}`,
        actorId: accountant.userId,
        actorName: 'Kế toán 1',
        cancelledAt: '2026-12-16T08:00:00.000Z',
      });
    return { ...context, definition, instance, before, after, stepId, keys, base, linkAll, posted, cancelled, rows };
  }

  it('yêu cầu tạo phiếu mang N dòng (giá trị riêng của dòng, không có thì dùng chung); bước theo dõi N phiếu', async () => {
    const { before, after, keys, instance } = await ready();
    const events = financeStepEvents(before, after);
    expect(events).toHaveLength(1);
    expect(events[0]?.payload.values.amount).toBe(6_000_000);
    expect(events[0]?.payload.allocations).toEqual([
      expect.objectContaining({ key: keys[0], index: 1, projectCode: 'DA01', amount: 1_000_000, counterpartyName: 'Công ty Vật tư X', content: 'Thanh toán vật tư' }),
      expect.objectContaining({ key: keys[1], index: 2, projectCode: 'DA02', amount: 2_000_000, counterpartyName: 'Nhà thầu B', content: 'Riêng B' }),
      expect.objectContaining({ key: keys[2], index: 3, projectCode: 'DA03', amount: 3_000_000 }),
    ]);
    expect(current(instance)?.financeVoucher?.vouchers?.map((item) => [item.projectCode, item.state, item.requestedAmount])).toEqual([
      ['DA01', 'requested', 1_000_000],
      ['DA02', 'requested', 2_000_000],
      ['DA03', 'requested', 3_000_000],
    ]);
  });

  it('ghi sổ k/N: bước vẫn chờ; đủ N thì bước đóng và hồ sơ hoàn tất; sự kiện giao lại không ghi trùng', async () => {
    const { linkAll, posted, reload, instance } = await ready();
    await linkAll();
    let after = await reload(instance.id);
    expect(financeStepOf(after)?.financeVoucher).toMatchObject({ state: 'linked', voucherId: 'v-0', code: 'NHAP_PC_0', amount: 6_000_000 });
    await posted(0);
    await posted(0);
    await posted(1);
    after = await reload(instance.id);
    expect(after.status).toBe('running');
    expect(financeStepOf(after)?.financeVoucher?.vouchers?.map((item) => item.state)).toEqual(['posted', 'posted', 'linked']);
    expect(after.activity.filter((item) => item.summary.includes('Đã ghi sổ PC-0'))).toHaveLength(1);
    await posted(2);
    after = await reload(instance.id);
    expect(after.status).toBe('completed');
    expect(financeStepOf(after)?.financeVoucher).toMatchObject({ state: 'posted', postedBy: accountant.userId });
    expect(after.activity[0]?.summary).toContain('đủ 3 phiếu');
  });

  it('huỷ một phiếu: hồ sơ và phiếu khác giữ nguyên; các phiếu còn hiệu lực ghi sổ đủ thì bước đóng', async () => {
    const { linkAll, posted, cancelled, reload, instance } = await ready();
    await linkAll();
    await posted(0);
    await cancelled(1);
    await cancelled(1);
    let after = await reload(instance.id);
    expect(after.status).toBe('running');
    expect(financeStepOf(after)?.financeVoucher?.vouchers?.map((item) => item.state)).toEqual(['posted', 'cancelled', 'linked']);
    expect(financeStepOf(after)?.financeVoucher?.amount).toBe(4_000_000);
    expect(after.activity.filter((item) => item.summary.includes('hồ sơ và các phiếu khác giữ nguyên'))).toHaveLength(1);
    await posted(2);
    after = await reload(instance.id);
    expect(after.status).toBe('completed');
  });

  it('huỷ phiếu chưa ghi sổ cuối cùng khi các phiếu khác đã ghi sổ: bước đóng ngay', async () => {
    const { linkAll, posted, cancelled, reload, instance } = await ready();
    await linkAll();
    await posted(0);
    await posted(1);
    await cancelled(2);
    expect((await reload(instance.id)).status).toBe('completed');
  });

  it('mọi phiếu đều bị huỷ (chưa phiếu nào ghi sổ): hồ sơ được trả về như huỷ phiếu đơn', async () => {
    const { linkAll, cancelled, reload, instance } = await ready();
    await linkAll();
    await cancelled(0);
    await cancelled(1);
    await cancelled(2);
    const after = await reload(instance.id);
    expect(after.status).toBe('running');
    expect(current(after)?.key).toBe('DE_NGHI');
    expect(after.activity[0]).toMatchObject({ action: 'return' });
  });

  it('trả hồ sơ về (dù đã ghi sổ một phiếu); sửa phân bổ (bỏ/thêm/sửa số tiền); quay lại: phiếu đã ghi sổ giữ, dòng mới có phiếu', async () => {
    const { application, events, linkAll, posted, reload, instance, keys, base, store } = await ready();
    await linkAll();
    await posted(0);
    await events.handle(TENANT, 'finance.voucher.returned', {
      ...base,
      voucherId: 'v-1',
      reason: 'Sai số tiền B',
      actorId: accountant.userId,
      allocationKey: keys[1],
      allocationCount: 3,
    });
    let after = await reload(instance.id);
    expect(current(after)?.key).toBe('DE_NGHI');

    const allocations = after.projectAllocations ?? [];
    // Dòng đã ghi sổ không bỏ, không sửa số tiền được.
    await expect(
      application.saveProjectAllocations(requester, instance.id, { allocations: allocations.slice(1), idempotencyKey: 'bo-a' }),
    ).rejects.toThrow();
    await expect(
      application.saveProjectAllocations(requester, instance.id, {
        allocations: allocations.map((item, index) => (index === 0 ? { ...item, amount: 9 } : item)),
        idempotencyKey: 'sua-a',
      }),
    ).rejects.toThrow('đã ghi sổ');
    // Người không xử lý bước hiện tại không sửa được.
    await expect(
      application.saveProjectAllocations(manager, instance.id, { allocations, idempotencyKey: 'tp' }),
    ).rejects.toThrow();

    const before = (await store.read(TENANT)).instances;
    const saved = await application.saveProjectAllocations(requester, instance.id, {
      allocations: [allocations[0], { ...(allocations[1] as (typeof allocations)[0]), amount: 2_500_000 }, row(3, 4_000_000)] as ProcedureProjectAllocationInput[],
      idempotencyKey: 'sua-phan-bo',
    });
    expect(saved.projectAllocations?.map((item) => [item.projectCode, item.amount])).toEqual([
      ['DA01', 1_000_000],
      ['DA02', 2_500_000],
      ['DA04', 4_000_000],
    ]);
    expect(saved.attributeValues?.['process:so_tien']?.value).toEqual({ type: 'money', value: 7_500_000 });
    const linkEvents = workspaceLinkEvents(before, (await store.read(TENANT)).instances);
    expect(linkEvents.map((event) => [event.type, (event.payload as { projectId?: string }).projectId])).toEqual([
      [WORKSPACE_LINK_REMOVED_EVENT, PROJECTS[2]?.projectId],
      [WORKSPACE_LINK_REQUESTED_EVENT, PROJECTS[3]?.projectId],
    ]);
    expect(saved.activity[0]?.summary).toBe('Cập nhật phân bổ theo dự án: thêm DA04; bỏ DA03; sửa DA02.');

    const beforeAgain = (await store.read(TENANT)).instances;
    sequence += 1;
    await application.applyAction(requester, instance.id, { action: 'complete', idempotencyKey: `lai-${sequence}` });
    await application.applyAction(manager, instance.id, { action: 'approve', idempotencyKey: `lai-duyet-${sequence}` });
    const again = (await store.read(TENANT)).instances;
    const request = financeStepEvents(beforeAgain, again)[0]?.payload;
    expect(request?.activation).toBe(2);
    expect(request?.allocations?.map((item) => [item.projectCode, item.amount])).toEqual([
      ['DA01', 1_000_000],
      ['DA02', 2_500_000],
      ['DA04', 4_000_000],
    ]);
    after = await reload(instance.id);
    expect(financeStepOf(after)?.financeVoucher?.vouchers?.map((item) => [item.projectCode, item.state])).toEqual([
      ['DA01', 'posted'],
      ['DA02', 'requested'],
      ['DA04', 'requested'],
    ]);
  });

  it('huỷ ghi sổ một phiếu khi bước còn chờ: phiếu về chờ, bước sang lần kích hoạt mới, hồ sơ không mở lại gì thêm', async () => {
    const { application, events, linkAll, posted, reload, instance, keys, base, stepId } = await ready();
    await linkAll();
    await posted(0);
    expect(await application.checkFinanceUnpostForService(TENANT, instance.id, stepId, 1)).toEqual({ allowed: true });
    await events.handle(TENANT, 'finance.voucher.unposted', {
      ...base,
      newActivation: 2,
      voucherId: 'v-0',
      code: 'PC-0',
      reason: 'Sai tài khoản',
      actorId: accountant.userId,
      allocationKey: keys[0],
      allocationCount: 3,
    });
    const after = await reload(instance.id);
    expect(after.status).toBe('running');
    expect(financeStepOf(after)?.financeVoucher).toMatchObject({ activation: 2, state: 'linked' });
    expect(financeStepOf(after)?.financeVoucher?.vouchers?.map((item) => item.state)).toEqual(['linked', 'linked', 'linked']);
    // Ghi sổ lại cả ba ở lần kích hoạt mới thì bước đóng.
    for (const [index, key] of keys.entries())
      await events.handle(TENANT, 'finance.voucher.posted', {
        ...base,
        activation: 2,
        voucherId: `v-${index}`,
        code: `PC-${index}`,
        amount: 1,
        postedAt: `2026-12-16T09:0${index}:00.000Z`,
        postedBy: accountant.userId,
        allocationKey: key,
        allocationCount: 3,
      });
    expect((await reload(instance.id)).status).toBe('completed');
  });

  it('huỷ ghi sổ sau khi hồ sơ đã hoàn tất: mở lại hồ sơ về bước Tài chính (luật cũ), chỉ phiếu đó về chờ', async () => {
    const { events, linkAll, posted, reload, instance, keys, base } = await ready();
    await linkAll();
    for (const index of [0, 1, 2]) await posted(index);
    expect((await reload(instance.id)).status).toBe('completed');
    await events.handle(TENANT, 'finance.voucher.unposted', {
      ...base,
      newActivation: 2,
      voucherId: 'v-1',
      code: 'PC-1',
      reason: 'Sai',
      actorId: accountant.userId,
      allocationKey: keys[1],
      allocationCount: 3,
    });
    const after = await reload(instance.id);
    expect(after.status).toBe('running');
    expect(current(after)?.key).toBe('CHI_TIEN');
    expect(financeStepOf(after)?.financeVoucher?.vouchers?.map((item) => item.state)).toEqual(['posted', 'linked', 'posted']);
  });

  it('người thiếu quyền xem số tiền: che số tiền của bảng phân bổ và từng phiếu', async () => {
    const { instance, linkAll, reload } = await ready();
    await linkAll();
    const seen = redactSensitiveForActor(await reload(instance.id), viewer);
    expect(seen.sensitiveRedacted).toBe(true);
    expect(seen.projectAllocations?.map((item) => [item.projectCode, item.amount])).toEqual([
      ['DA01', undefined],
      ['DA02', undefined],
      ['DA03', undefined],
    ]);
    expect(financeStepOf(seen)?.financeVoucher?.vouchers?.every((item) => item.amount === undefined && item.requestedAmount === undefined)).toBe(true);
    expect(financeStepOf(seen)?.financeVoucher?.amount).toBeUndefined();
  });

  it('50 dự án trong một hồ sơ: mở, tới bước Tài chính, 50 dòng trong yêu cầu tạo phiếu', async () => {
    const { application, store } = setup();
    const definition = await publish(application, splitInput());
    const rows = PROJECTS.slice(0, 50).map((_, index) => row(index, (index + 1) * 10_000));
    const started = await start(application, definition, rows);
    expect(started.extraWorkspaceLinks).toHaveLength(49);
    const before = (await store.read(TENANT)).instances;
    await reachFinance(application, started.id);
    const payload = financeStepEvents(before, (await store.read(TENANT)).instances)[0]?.payload;
    expect(payload?.allocations).toHaveLength(50);
    expect(payload?.values.amount).toBe(rows.reduce((sum, item) => sum + item.amount, 0));
  });
});
