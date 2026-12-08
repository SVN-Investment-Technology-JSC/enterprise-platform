import type {
  CreateProcedureDefinitionRequest,
  CreateProcedureStepInput,
  ProcedureDefinition,
  ProcedureFinanceCapabilities,
  ProcedureInstance,
  ProcedureRaciRole,
} from '@enterprise-platform/contracts-procedure-engine';
import type { ProcedureActor } from '../domain/procedure-authorization.js';
import { financeStepEvents } from '../domain/procedure-finance-step.js';
import { findWithdrawPlan } from '../domain/procedure-runtime-flow.js';
import {
  PROCEDURE_APPROVAL_NOT_REQUIRED,
  procedureNotificationEvents,
} from '../infrastructure/procedure-notification-events.js';
import { InMemoryProcedureStore } from '../infrastructure/in-memory-procedure-store.js';
import { FinanceNotEntitledError, type FinanceIntegrationResolver } from './finance-integration.port.js';
import { ProcedureFinanceEvents } from './finance-step-events.js';
import type { InitiatorActorResolver } from './initiator-actor.port.js';
import { ProcedureEngineApplication } from './procedure-engine.application.js';
import type { ProcedureClock, ProcedureIdGenerator } from './procedure-store.port.js';

/** Hồ sơ người dùng tự mở phải gắn dự án (luật bắt buộc chọn dự án). */
const TEST_WORKSPACE_LINK = { projectId: '0a0a0a0a-0000-4000-8000-00000000d001', projectCode: 'DA-TEST' };

class FixedClock implements ProcedureClock {
  now(): Date {
    return new Date('2026-10-15T08:00:00.000Z');
  }
}

class SequentialIds implements ProcedureIdGenerator {
  private value = 0;
  next(): string {
    this.value += 1;
    return `id-${this.value.toString().padStart(5, '0')}`;
  }
}

class FakeFinance implements FinanceIntegrationResolver {
  failing = false;
  notEntitled = false;
  kinds: ProcedureFinanceCapabilities['voucherKinds'] = ['PAYMENT', 'RECEIPT'];
  async capabilities(): Promise<ProcedureFinanceCapabilities> {
    if (this.notEntitled) throw new FinanceNotEntitledError();
    if (this.failing) throw new Error('Tài chính không phản hồi');
    return { voucherKinds: this.kinds };
  }
}

const ACCOUNTANT_POSITION = 'pos-ke-toan';

function person(userId: string, extra: Partial<ProcedureActor> = {}): ProcedureActor {
  return {
    tenantId: 'tenant-finance',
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
const colleague = person('ke-toan-2', { positionIds: [ACCOUNTANT_POSITION] });
const outsider = person('nguoi-ngoai');

/** Sơ đồ tổ chức giả: Quy trình đọc chức danh HIỆN TẠI của người được hỏi. */
class FakeOrganization implements InitiatorActorResolver {
  readonly people = new Map([accountant, colleague, outsider, requester, manager].map((item) => [item.userId, item]));
  async resolve(_tenantId: string, userId: string): Promise<ProcedureActor | null> {
    return this.people.get(userId) ?? null;
  }
}

function assign(role: ProcedureRaciRole, subjectId: string, subjectType: 'user' | 'position' = 'user') {
  return { role, subjectType, subjectId, subjectLabel: subjectType === 'position' ? 'Kế toán thanh toán' : subjectId };
}

function step(
  key: string,
  order: number,
  name: string,
  assignments: CreateProcedureStepInput['assignments'],
  extra: Partial<CreateProcedureStepInput> = {},
): CreateProcedureStepInput {
  return { key, order, name, assignments, ...extra };
}

/** Đề nghị thanh toán → Trưởng phòng duyệt → Chi tiền (bước Tài chính). */
function paymentInput(override: Partial<Record<'financeStep' | 'extraSteps', CreateProcedureStepInput[]>> = {}): CreateProcedureDefinitionRequest {
  const financeStep =
    override.financeStep ??
    [
      step('CHI_TIEN', 3, 'Chi tiền', [assign('R', ACCOUNTANT_POSITION, 'position'), assign('I', requester.userId)], {
        integration: { module: 'finance', action: 'voucher', voucherKind: 'PAYMENT', returnToStepId: 'DE_NGHI' },
      }),
    ];
  return {
    code: 'DE-NGHI-TT',
    name: 'Đề nghị thanh toán',
    kind: 'process',
    category: 'finance',
    attributes: [{ id: '', code: 'so_tien', name: 'Số tiền đề nghị', type: 'money', required: true }],
    steps: [
      step('DE_NGHI', 1, 'Lập đề nghị', [assign('S', requester.userId)], {
        attributes: [
          { id: '', code: 'nguoi_nop_nhan', name: 'Người nhận', type: 'text', required: false },
          { id: '', code: 'noi_dung', name: 'Nội dung', type: 'text', required: false },
        ],
      }),
      step('DUYET', 2, 'Trưởng phòng duyệt', [assign('A', manager.userId)]),
      ...financeStep,
      ...(override.extraSteps ?? []),
    ],
  };
}

function setup(options: { finance?: FakeFinance | null } = {}) {
  const store = new InMemoryProcedureStore();
  const finance = options.finance === null ? undefined : options.finance ?? new FakeFinance();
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
  return { store, application, finance };
}

async function publish(application: ProcedureEngineApplication, input: CreateProcedureDefinitionRequest) {
  const draft = await application.createDefinition(designer, input);
  return application.publishDefinition(designer, draft.id);
}

const current = (instance: ProcedureInstance) => instance.steps.find((item) => item.id === instance.currentStepId);
const stepKey = (definition: ProcedureDefinition, key: string) => definition.steps.find((item) => item.key === key)?.id ?? '';

/** Mở hồ sơ, nhập số tiền và người nhận, trưởng phòng duyệt → hồ sơ đứng ở bước Chi tiền. */
async function reachFinanceStep(application: ProcedureEngineApplication, definition: ProcedureDefinition, key = 'a') {
  const started = await application.startInstance(requester, {
    workspaceLink: TEST_WORKSPACE_LINK,
    definitionId: definition.id,
    title: 'Thanh toán tiền điện tháng 10',
    idempotencyKey: `start-${key}`,
  });
  await application.applyAction(requester, started.id, {
    action: 'complete',
    idempotencyKey: `submit-${key}`,
    attributeValues: {
      'process:so_tien': { type: 'money', value: 12_500_000 },
      [`step:${stepKey(definition, 'DE_NGHI')}:nguoi_nop_nhan`]: { type: 'text', value: 'Công ty Điện lực' },
    },
  });
  return application.applyAction(manager, started.id, { action: 'approve', idempotencyKey: `approve-${key}` });
}

describe('Bước Tài chính — công bố', () => {
  it('công bố được và đổi mã bước nhận hồ sơ khi trả về sang id', async () => {
    const { application } = setup();
    const definition = await publish(application, paymentInput());
    const finance = definition.steps.find((item) => item.key === 'CHI_TIEN');
    expect(definition.status).toBe('published');
    expect(finance?.integration).toEqual({
      module: 'finance',
      action: 'voucher',
      voucherKind: 'PAYMENT',
      returnToStepId: stepKey(definition, 'DE_NGHI'),
    });
  });

  it('chặn công bố khi Tài chính không phản hồi hoặc chưa cấu hình kết nối', async () => {
    const failing = new FakeFinance();
    failing.failing = true;
    const down = setup({ finance: failing });
    const draft = await down.application.createDefinition(designer, paymentInput());
    await expect(down.application.publishDefinition(designer, draft.id)).rejects.toThrow('không phản hồi');

    const missing = setup({ finance: null });
    const other = await missing.application.createDefinition(designer, paymentInput());
    await expect(missing.application.publishDefinition(designer, other.id)).rejects.toThrow('Chưa cấu hình kết nối');
  });

  it('tenant chưa được cấp phân hệ Tài chính: chặn công bố và nói đúng nguyên nhân, không nói "không phản hồi"', async () => {
    const finance = new FakeFinance();
    finance.notEntitled = true;
    const { application } = setup({ finance });
    const draft = await application.createDefinition(designer, paymentInput());
    const error = await application.publishDefinition(designer, draft.id).catch((cause: unknown) => cause as Error);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('Phân hệ Tài chính chưa được cấp cho doanh nghiệp');
    expect((error as Error).message).toContain('thử lại sau');
    expect((error as Error).message).not.toContain('không phản hồi');
  });

  it('chặn công bố khi Tài chính chưa nhận loại phiếu', async () => {
    const finance = new FakeFinance();
    finance.kinds = ['RECEIPT'];
    const { application } = setup({ finance });
    const draft = await application.createDefinition(designer, paymentInput());
    await expect(application.publishDefinition(designer, draft.id)).rejects.toThrow('phiếu chi');
  });

  it('bước Tài chính phải là bước có hành động cuối cùng', async () => {
    const { application } = setup();
    const draft = await application.createDefinition(
      designer,
      paymentInput({ extraSteps: [step('NGHIEM_THU', 4, 'Nghiệm thu', [assign('A', manager.userId)])] }),
    );
    const report = await application.inspectDefinition(designer, draft.id);
    expect(report.errors.map((issue) => issue.message).join('\n')).toContain('bước có hành động cuối cùng');
    await expect(application.publishDefinition(designer, draft.id)).rejects.toThrow('bước có hành động cuối cùng');
  });

  it('một đường đi chỉ có một bước Tài chính', async () => {
    const { application } = setup();
    const second = step('CHI_TIEN_2', 4, 'Chi tiền đợt 2', [assign('R', ACCOUNTANT_POSITION, 'position')], {
      integration: { module: 'finance', action: 'voucher', voucherKind: 'PAYMENT' },
    });
    const draft = await application.createDefinition(designer, paymentInput({ extraSteps: [second] }));
    const report = await application.inspectDefinition(designer, draft.id);
    expect(report.errors.map((issue) => issue.message).join('\n')).toContain('chỉ được có một bước Tài chính');
  });

  it('thiếu thuộc tính số tiền, có vai ngoài R/I, hoặc bước trả về đứng sau thì không công bố được', async () => {
    const { application } = setup();
    const input = paymentInput({
      financeStep: [
        step('CHI_TIEN', 3, 'Chi tiền', [assign('R', ACCOUNTANT_POSITION, 'position'), assign('A', manager.userId)], {
          integration: { module: 'finance', action: 'voucher', voucherKind: 'PAYMENT', returnToStepId: 'CHI_TIEN' },
        }),
      ],
    });
    const draft = await application.createDefinition(designer, { ...input, attributes: [] });
    const messages = (await application.inspectDefinition(designer, draft.id)).errors.map((issue) => issue.message).join('\n');
    expect(messages).toContain('cần thuộc tính số tiền');
    expect(messages).toContain('chỉ được gán vai R và I');
    expect(messages).toContain('bước nhận hồ sơ khi trả về');
  });

  it('ánh xạ trỏ tới thuộc tính sai kiểu bị từ chối', async () => {
    const { application } = setup();
    const input = paymentInput({
      financeStep: [
        step('CHI_TIEN', 3, 'Chi tiền', [assign('R', ACCOUNTANT_POSITION, 'position')], {
          integration: {
            module: 'finance',
            action: 'voucher',
            voucherKind: 'PAYMENT',
            mapping: { amount: 'step:DE_NGHI:noi_dung' },
          },
        }),
      ],
    });
    const draft = await application.createDefinition(designer, input);
    const messages = (await application.inspectDefinition(designer, draft.id)).errors.map((issue) => issue.message).join('\n');
    expect(messages).toContain('không nhận thuộc tính kiểu này');
  });

  it('cảnh báo nhắc quyền ghi sổ bên Tài chính', async () => {
    const { application } = setup();
    const draft = await application.createDefinition(designer, paymentInput());
    const report = await application.inspectDefinition(designer, draft.id);
    expect(report.errors).toEqual([]);
    expect(report.warnings.map((issue) => issue.message).join('\n')).toContain('finance.payment.approve');
  });

  it('lưu nháp từ chối cấu hình tích hợp không hợp lệ', async () => {
    const { application } = setup();
    const input = paymentInput({
      financeStep: [
        step('CHI_TIEN', 3, 'Chi tiền', [assign('R', ACCOUNTANT_POSITION, 'position')], {
          integration: { module: 'finance', action: 'voucher', voucherKind: 'TRANSFER' as never },
        }),
      ],
    });
    await expect(application.createDefinition(designer, input)).rejects.toThrow('phiếu chi hoặc phiếu thu');
  });
});

describe('Bước Tài chính — lúc chạy', () => {
  it('tới bước thì mở lần kích hoạt 1 và phát yêu cầu kèm giá trị hồ sơ', async () => {
    const { application, store } = setup();
    const definition = await publish(application, paymentInput());
    const before = (await store.read(requester.tenantId)).instances;
    const instance = await reachFinanceStep(application, definition);
    const after = (await store.read(requester.tenantId)).instances;

    expect(current(instance)?.key).toBe('CHI_TIEN');
    expect(current(instance)?.financeVoucher).toMatchObject({ activation: 1, state: 'requested' });

    const events = financeStepEvents(before, after);
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe('procedure.step.finance_voucher_requested');
    expect(events[0]?.payload).toMatchObject({
      instanceId: instance.id,
      stepInstanceId: current(instance)?.id,
      activation: 1,
      voucherKind: 'PAYMENT',
      values: {
        amount: 12_500_000,
        counterpartyName: 'Công ty Điện lực',
        content: null,
        counterpartyAccountNo: null,
        counterpartyBank: null,
        voucherDate: null,
      },
      initiatedBy: requester.userId,
      initiatedByName: requester.displayName,
      assigneeIds: [],
      assigneeSubjects: [{ subjectType: 'position', subjectId: ACCOUNTANT_POSITION, subjectLabel: 'Kế toán thanh toán' }],
      assigneeLabel: 'Kế toán thanh toán',
    });
    // Ghi lại hồ sơ mà bước không kích hoạt lại thì không phát lần nữa.
    expect(financeStepEvents(after, after)).toEqual([]);
  });

  it('form thanh toán đặt mã theo nhãn ("Người nhận", "STK người nhận", "Ngân hàng người nhận") vẫn vào phiếu', async () => {
    const { application, store } = setup();
    const input = paymentInput();
    const definition = await publish(application, {
      ...input,
      attributes: [
        ...(input.attributes ?? []),
        { id: '', code: 'nguoi_nhan', name: 'Người nhận', type: 'text', required: false },
        { id: '', code: 'stk_nguoi_nhan', name: 'STK người nhận', type: 'text', required: false },
        { id: '', code: 'ngan_hang_nguoi_nhan', name: 'Ngân hàng người nhận', type: 'text', required: false },
      ],
      steps: input.steps.map((item) => (item.key === 'DE_NGHI' ? { ...item, attributes: [] } : item)),
    });
    const before = (await store.read(requester.tenantId)).instances;
    const started = await application.startInstance(requester, {
      workspaceLink: TEST_WORKSPACE_LINK,
      definitionId: definition.id,
      title: 'Thanh toán chi phí đi lại',
      idempotencyKey: 'start-payee',
    });
    await application.applyAction(requester, started.id, {
      action: 'complete',
      idempotencyKey: 'submit-payee',
      attributeValues: {
        'process:so_tien': { type: 'money', value: 2_650_000 },
        'process:nguoi_nhan': { type: 'text', value: 'Hà Nguyên Hoàng' },
        'process:stk_nguoi_nhan': { type: 'text', value: '0123456789' },
        'process:ngan_hang_nguoi_nhan': { type: 'text', value: 'Vietcombank' },
      },
    });
    await application.applyAction(manager, started.id, { action: 'approve', idempotencyKey: 'approve-payee' });
    const after = (await store.read(requester.tenantId)).instances;

    expect(financeStepEvents(before, after)[0]?.payload).toMatchObject({
      values: {
        amount: 2_650_000,
        counterpartyName: 'Hà Nguyên Hoàng',
        counterpartyAccountNo: '0123456789',
        counterpartyBank: 'Vietcombank',
      },
    });
  });

  it('không ai hoàn thành được bước bằng tay, kể cả quản trị; vẫn trả về được', async () => {
    const { application } = setup();
    const definition = await publish(application, paymentInput());
    const instance = await reachFinanceStep(application, definition);

    const byAccountant = await application.getInstance(accountant, instance.id);
    expect(byAccountant.authorization?.availableActions).not.toContain('complete');
    const byAdmin = await application.getInstance(designer, instance.id);
    expect(byAdmin.authorization?.availableActions).not.toContain('complete');
    expect(byAdmin.authorization?.availableActions).not.toContain('approve');
    expect(byAdmin.authorization?.availableActions).toContain('return');

    await expect(
      application.applyAction(accountant, instance.id, { action: 'complete', idempotencyKey: 'force' }),
    ).rejects.toThrow('không cho phép');
  });

  it('kích hoạt lại sau khi trả về thì tăng activation và giữ phiếu cũ', async () => {
    const { application, store } = setup();
    const definition = await publish(application, paymentInput());
    const first = await reachFinanceStep(application, definition);
    const firstStart = first.steps.find((item) => item.key === 'DE_NGHI')?.id ?? '';
    await application.applyAction(designer, first.id, {
      action: 'return',
      returnToStepId: firstStart,
      idempotencyKey: 'return-1',
    });
    await application.applyAction(requester, first.id, {
      action: 'complete',
      idempotencyKey: 'submit-again',
      attributeValues: { 'process:so_tien': { type: 'money', value: 11_000_000 } },
    });
    const before = (await store.read(requester.tenantId)).instances;
    const again = await application.applyAction(manager, first.id, { action: 'approve', idempotencyKey: 'approve-again' });
    const events = financeStepEvents(before, (await store.read(requester.tenantId)).instances);

    expect(current(again)?.financeVoucher).toMatchObject({ activation: 2, state: 'requested' });
    expect(events).toHaveLength(1);
    expect(events[0]?.payload.activation).toBe(2);
    expect(events[0]?.payload.values.amount).toBe(11_000_000);
  });
});

describe('Bước Tài chính — can-act', () => {
  async function ready() {
    const context = setup();
    const definition = await publish(context.application, paymentInput());
    const instance = await reachFinanceStep(context.application, definition);
    return { ...context, instance, stepId: current(instance)?.id ?? '' };
  }

  it('ai giữ chức danh phụ trách cũng ghi sổ được; người ngoài thì không', async () => {
    const { application, instance, stepId } = await ready();
    const ask = (userId: string) =>
      application.canActOnFinanceStepForService('tenant-finance', instance.id, stepId, { userId, activation: 1 });
    await expect(ask(accountant.userId)).resolves.toEqual({ allowed: true });
    await expect(ask(colleague.userId)).resolves.toEqual({ allowed: true });
    // Chặn chỉ vì không được giao: báo `notAssigned` để Tài chính cho người có quyền xử lý thay.
    await expect(ask(outsider.userId)).resolves.toMatchObject({ allowed: false, notAssigned: true });
  });

  it('tính theo chức danh lúc hỏi: người vừa chuyển đi bị từ chối, người vừa bổ nhiệm được phép', async () => {
    const { application, instance, stepId } = await ready();
    const organization = (application as unknown as { initiatorActors: FakeOrganization }).initiatorActors;
    organization.people.set(colleague.userId, { ...colleague, positionIds: [] });
    organization.people.set(outsider.userId, { ...outsider, positionIds: [ACCOUNTANT_POSITION] });
    const ask = (userId: string) =>
      application.canActOnFinanceStepForService('tenant-finance', instance.id, stepId, { userId, activation: 1 });
    await expect(ask(colleague.userId)).resolves.toMatchObject({ allowed: false });
    await expect(ask(outsider.userId)).resolves.toEqual({ allowed: true });
  });

  it('người được uỷ quyền vai R được phép', async () => {
    const { application, instance, stepId } = await ready();
    await application.delegate(accountant, instance.id, { delegatedTo: requester.userId, stepInstanceId: stepId });
    await expect(
      application.canActOnFinanceStepForService('tenant-finance', instance.id, stepId, {
        userId: requester.userId,
        activation: 1,
      }),
    ).resolves.toEqual({ allowed: true, viaDelegation: true });
  });

  it('activation cũ, bước không phải bước Tài chính, hay đầu vào sai đều bị từ chối', async () => {
    const { application, instance, stepId } = await ready();
    await expect(
      application.canActOnFinanceStepForService('tenant-finance', instance.id, stepId, {
        userId: accountant.userId,
        activation: 2,
      }),
    ).resolves.toMatchObject({ allowed: false, reason: expect.stringContaining('lần kích hoạt cũ') });
    // Lý do khác ngoài "không được giao" không mang cờ: quyền xử lý thay bên Tài chính không vượt được.
    await expect(
      application.canActOnFinanceStepForService('tenant-finance', instance.id, stepId, {
        userId: outsider.userId,
        activation: 2,
      }),
    ).resolves.not.toHaveProperty('notAssigned');
    const otherStep = instance.steps.find((item) => item.key === 'DUYET')?.id ?? '';
    await expect(
      application.canActOnFinanceStepForService('tenant-finance', instance.id, otherStep, {
        userId: accountant.userId,
        activation: 1,
      }),
    ).resolves.toMatchObject({ allowed: false });
    await expect(
      application.canActOnFinanceStepForService('tenant-finance', instance.id, stepId, {
        userId: '',
        activation: 1,
      }),
    ).rejects.toThrow('userId');
  });
});

describe('Bước Tài chính — kết quả từ Tài chính', () => {
  async function ready() {
    const context = setup();
    const definition = await publish(context.application, paymentInput());
    const instance = await reachFinanceStep(context.application, definition);
    const stepId = current(instance)?.id ?? '';
    const events = new ProcedureFinanceEvents(context.application);
    const reload = async () => (await context.store.read('tenant-finance')).instances.find((item) => item.id === instance.id) as ProcedureInstance;
    const base = { instanceId: instance.id, stepInstanceId: stepId, activation: 1, voucherId: 'voucher-1' };
    return { ...context, definition, instance, stepId, events, reload, base };
  }

  it('linked: ghi mã phiếu vào bước, bước vẫn chờ', async () => {
    const { events, reload, base } = await ready();
    await events.handle('tenant-finance', 'finance.voucher.linked', {
      ...base,
      code: 'NHAP_PC_2610_0001',
      status: 'DRAFT',
      amount: 12_500_000,
    });
    const after = await reload();
    expect(current(after)?.financeVoucher).toMatchObject({
      activation: 1,
      state: 'linked',
      voucherId: 'voucher-1',
      code: 'NHAP_PC_2610_0001',
      amount: 12_500_000,
    });
    expect(after.status).toBe('running');
  });

  it('posted: đóng bước với người ghi sổ, hồ sơ hoàn tất, nhật ký ghi đúng người', async () => {
    const { events, reload, base, stepId } = await ready();
    await events.handle('tenant-finance', 'finance.voucher.posted', {
      ...base,
      code: 'PC-2610-0001',
      amount: 12_500_000,
      postedAt: '2026-10-15T08:00:00.000Z',
      postedBy: accountant.userId,
      postedByName: 'Kế toán 1',
    });
    const after = await reload();
    const finance = after.steps.find((item) => item.id === stepId);
    expect(finance?.status).toBe('completed');
    expect(finance?.financeVoucher).toMatchObject({ state: 'posted', code: 'PC-2610-0001', postedBy: accountant.userId });
    expect(after.status).toBe('completed');
    const entry = after.activity.find((item) => item.summary.includes('Đã ghi sổ PC-2610-0001'));
    expect(entry).toMatchObject({ actorId: accountant.userId, actorName: 'Kế toán 1', action: 'complete' });
    expect(after.activity.some((item) => item.summary.startsWith('Cảnh báo'))).toBe(false);
  });

  it('posted: bước Tài chính có nhiều kế toán thì không báo "không cần duyệt nữa" cho người còn lại (ghi sổ không phải duyệt)', async () => {
    const context = setup();
    const definition = await publish(
      context.application,
      paymentInput({
        financeStep: [
          step('CHI_TIEN', 3, 'Chi tiền', [assign('R', accountant.userId), assign('R', colleague.userId), assign('I', requester.userId)], {
            integration: { module: 'finance', action: 'voucher', voucherKind: 'PAYMENT', returnToStepId: 'DE_NGHI' },
          }),
        ],
      }),
    );
    const instance = await reachFinanceStep(context.application, definition);
    const stepId = current(instance)?.id ?? '';
    const read = async () => (await context.store.read('tenant-finance')).instances.find((item) => item.id === instance.id) as ProcedureInstance;
    const before = await read();
    await new ProcedureFinanceEvents(context.application).handle('tenant-finance', 'finance.voucher.posted', {
      instanceId: instance.id,
      stepInstanceId: stepId,
      activation: 1,
      voucherId: 'voucher-1',
      code: 'PC-2610-0002',
      amount: 5_000_000,
      postedAt: '2026-10-15T08:00:00.000Z',
      postedBy: accountant.userId,
      postedByName: 'Kế toán 1',
    });
    const after = await read();
    expect(after.status).toBe('completed');
    expect(procedureNotificationEvents([before], [after]).filter((event) => event.type === PROCEDURE_APPROVAL_NOT_REQUIRED)).toEqual([]);
  });

  it('posted bởi người không phụ trách bước: vẫn áp kết quả, nhật ký có cảnh báo', async () => {
    const { events, reload, base } = await ready();
    await events.handle('tenant-finance', 'finance.voucher.posted', {
      ...base,
      code: 'PC-2610-0002',
      amount: 12_500_000,
      postedAt: '2026-10-15T08:00:00.000Z',
      postedBy: outsider.userId,
      postedByName: 'Người ngoài',
    });
    const after = await reload();
    expect(after.status).toBe('completed');
    expect(after.activity.some((item) => item.summary.startsWith('Cảnh báo: Người ngoài ghi sổ PC-2610-0002'))).toBe(true);
  });

  it('returned: trả về bước đã cấu hình kèm lý do; kích hoạt lại thì sự kiện của lần cũ bị bỏ qua', async () => {
    const { application, events, reload, base, stepId } = await ready();
    await events.handle('tenant-finance', 'finance.voucher.returned', {
      ...base,
      reason: 'Thiếu hoá đơn',
      actorId: colleague.userId,
      actorName: 'Kế toán 2',
    });
    const returned = await reload();
    expect(current(returned)?.key).toBe('DE_NGHI');
    expect(returned.steps.find((item) => item.id === stepId)?.financeVoucher).toMatchObject({
      state: 'returned',
      returnedReason: 'Thiếu hoá đơn',
    });
    const entry = returned.activity.find((item) => item.action === 'return' && item.actorId === colleague.userId);
    expect(entry?.comment).toBe('Thiếu hoá đơn');

    // Người lập sửa, trưởng phòng duyệt lại → bước Tài chính kích hoạt lần 2.
    await application.applyAction(requester, returned.id, { action: 'complete', idempotencyKey: 'submit-2' });
    await application.applyAction(manager, returned.id, { action: 'approve', idempotencyKey: 'approve-2' });
    const again = await reload();
    expect(current(again)?.financeVoucher).toMatchObject({ activation: 2, state: 'requested', voucherId: 'voucher-1' });

    // Kết quả muộn của lần kích hoạt 1 không được đóng bước của lần 2.
    await events.handle('tenant-finance', 'finance.voucher.posted', {
      ...base,
      code: 'PC-2610-0003',
      amount: 1,
      postedAt: '2026-10-15T08:00:00.000Z',
      postedBy: accountant.userId,
    });
    const stale = await reload();
    expect(stale.status).toBe('running');
    expect(current(stale)?.financeVoucher).toMatchObject({ activation: 2, state: 'requested' });
  });

  it('sự kiện trùng lặp chỉ áp một lần', async () => {
    const { events, reload, base } = await ready();
    const posted = {
      ...base,
      code: 'PC-2610-0004',
      amount: 12_500_000,
      postedAt: '2026-10-15T08:00:00.000Z',
      postedBy: accountant.userId,
      postedByName: 'Kế toán 1',
    };
    await events.handle('tenant-finance', 'finance.voucher.posted', posted);
    const once = await reload();
    await events.handle('tenant-finance', 'finance.voucher.posted', posted);
    await events.handle('tenant-finance', 'finance.voucher.returned', { ...base, reason: 'muộn', actorId: accountant.userId });
    const twice = await reload();
    expect(twice.activity).toHaveLength(once.activity.length);
    expect(twice.status).toBe('completed');
  });

  it('linked sau khi đã trả về cùng lần kích hoạt thì bỏ qua; payload thiếu trường thì bỏ qua', async () => {
    const { events, reload, base } = await ready();
    await events.handle('tenant-finance', 'finance.voucher.returned', { ...base, reason: 'Sai số tiền', actorId: accountant.userId });
    const before = await reload();
    await events.handle('tenant-finance', 'finance.voucher.linked', { ...base, code: 'X', status: 'DRAFT', amount: 1 });
    await events.handle('tenant-finance', 'finance.voucher.posted', { instanceId: base.instanceId });
    const after = await reload();
    expect(after).toEqual(before);
  });

  it('override vẫn bị chặn khi bước đang chờ Tài chính', async () => {
    const { application, instance } = await ready();
    await expect(
      application.applyAction(designer, instance.id, { action: 'approve', idempotencyKey: 'override' }),
    ).rejects.toThrow('không cho phép');
  });
});

describe('Bước Tài chính — huỷ ghi sổ (mở lại hồ sơ)', () => {
  const TENANT = 'tenant-finance';

  /** Hồ sơ đã tới bước Chi tiền và đã ghi sổ lần 1: hồ sơ hoàn thành. */
  async function posted() {
    const context = setup();
    const definition = await publish(context.application, paymentInput());
    const instance = await reachFinanceStep(context.application, definition);
    const stepId = current(instance)?.id ?? '';
    const events = new ProcedureFinanceEvents(context.application);
    const reload = async () => (await context.store.read(TENANT)).instances.find((item) => item.id === instance.id) as ProcedureInstance;
    const base = { instanceId: instance.id, stepInstanceId: stepId, voucherId: 'voucher-1' };
    const post = (activation: number, code = 'PC-2610-0001') =>
      events.handle(TENANT, 'finance.voucher.posted', {
        ...base,
        activation,
        code,
        amount: 12_500_000,
        postedAt: '2026-10-15T08:00:00.000Z',
        postedBy: accountant.userId,
        postedByName: 'Kế toán 1',
      });
    const unpost = (activation = 1, newActivation = 2) =>
      events.handle(TENANT, 'finance.voucher.unposted', {
        ...base,
        activation,
        newActivation,
        code: 'PC-2610-0001',
        reason: 'Sai tài khoản chi',
        actorId: accountant.userId,
        actorName: 'Kế toán 1',
      });
    await post(1);
    return { ...context, definition, instance, stepId, events, reload, base, post, unpost };
  }

  /** Sửa trực tiếp hồ sơ trong kho giả để dựng tình huống (nguồn khác, đã đi tiếp...). */
  async function mutate(context: Awaited<ReturnType<typeof posted>>, change: (instance: ProcedureInstance) => void) {
    await context.store.transaction(TENANT, (state) => {
      const target = state.instances.find((item) => item.id === context.instance.id);
      if (target) change(target);
    });
  }

  it('unpost-check: cho khi bước đã ghi sổ đúng lần kích hoạt và hồ sơ gắn dự án / mở tay', async () => {
    const context = await posted();
    expect(await context.application.checkFinanceUnpostForService(TENANT, context.instance.id, context.stepId, 1)).toEqual({ allowed: true });
  });

  it('unpost-check: chặn khi lần kích hoạt lệch, bước chưa ghi sổ, không phải bước Tài chính hay không có hồ sơ', async () => {
    const context = await posted();
    const check = (instanceId: string, stepId: string, activation: number) =>
      context.application.checkFinanceUnpostForService(TENANT, instanceId, stepId, activation);
    expect(await check(context.instance.id, context.stepId, 2)).toMatchObject({ allowed: false, reason: expect.stringContaining('lần xử lý khác') });
    const other = context.instance.steps.find((item) => item.key === 'DUYET')?.id ?? '';
    expect(await check(context.instance.id, other, 1)).toMatchObject({ allowed: false, reason: expect.stringContaining('không phải bước Tài chính') });
    expect(await check('khong-co', context.stepId, 1)).toEqual({ allowed: false, reason: 'Không tìm thấy hồ sơ quy trình.' });
    await expect(check(context.instance.id, context.stepId, 0)).rejects.toThrow('activation');

    // Bước còn chờ Tài chính (chưa ghi sổ): không có gì để mở lại.
    const waiting = setup();
    const definition = await publish(waiting.application, paymentInput());
    const running = await reachFinanceStep(waiting.application, definition, 'w');
    expect(await waiting.application.checkFinanceUnpostForService(TENANT, running.id, current(running)?.id ?? '', 1)).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('chưa ghi sổ'),
    });
  });

  it('unpost-check: hồ sơ hoàn thành thuộc nguồn chưa hỗ trợ mở lại thì chặn; nguồn Workspace thì cho', async () => {
    for (const sourceType of ['hrm_request', 'maintenance_occurrence', 'workspace_standalone_task', 'crm_quote'] as const) {
      const context = await posted();
      await mutate(context, (target) => {
        target.sourceType = sourceType;
      });
      const result = await context.application.checkFinanceUnpostForService(TENANT, context.instance.id, context.stepId, 1);
      expect(result.allowed).toBe(false);
      expect(result.reason).toContain('chưa hỗ trợ mở lại');
    }
    const workspace = await posted();
    await mutate(workspace, (target) => {
      target.sourceType = 'workspace_work_item';
    });
    expect((await workspace.application.checkFinanceUnpostForService(TENANT, workspace.instance.id, workspace.stepId, 1)).allowed).toBe(true);
  });

  it('unpost-check: chặn khi hồ sơ đã đi tiếp sau bước Tài chính, đã huỷ hiệu lực, hoặc còn hồ sơ xin vật tư', async () => {
    const forward = await posted();
    await mutate(forward, (target) => {
      target.path = [...(target.path ?? []), { stepInstanceId: 'buoc-sau', enteredAt: '2026-10-15T09:00:00.000Z' }];
    });
    expect(await forward.application.checkFinanceUnpostForService(TENANT, forward.instance.id, forward.stepId, 1)).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('đã đi tiếp'),
    });

    const reversed = await posted();
    await mutate(reversed, (target) => {
      target.status = 'reversed';
    });
    expect((await reversed.application.checkFinanceUnpostForService(TENANT, reversed.instance.id, reversed.stepId, 1)).reason).toContain('huỷ hiệu lực');

    const material = await posted();
    await material.store.transaction(TENANT, (state) => {
      const parent = state.instances.find((item) => item.id === material.instance.id) as ProcedureInstance;
      state.instances.push({ ...parent, id: 'hs-vat-tu', code: 'VT-1', sourceType: 'auto_from_parent', sourceId: parent.id, status: 'running' });
    });
    expect((await material.application.checkFinanceUnpostForService(TENANT, material.instance.id, material.stepId, 1)).reason).toContain('hồ sơ xin vật tư');
  });

  it('unposted: hồ sơ hoàn thành mở lại về bước Tài chính, nhận lần kích hoạt mới, ghi sổ lại thì hoàn thành lại', async () => {
    const { reload, stepId, unpost, post } = await posted();
    const done = await reload();
    expect(done.status).toBe('completed');
    expect(done.completedAt).toBeDefined();

    await unpost(1, 2);
    const reopened = await reload();
    const finance = reopened.steps.find((item) => item.id === stepId);
    expect(reopened.status).toBe('running');
    expect(reopened.completedAt).toBeUndefined();
    expect(reopened.currentStepId).toBe(stepId);
    expect(finance).toMatchObject({ status: 'active', currentRoleStage: 'R' });
    expect(finance?.completedAt).toBeUndefined();
    expect(finance?.financeVoucher).toMatchObject({ activation: 2, state: 'linked', voucherId: 'voucher-1', code: 'PC-2610-0001', amount: 12_500_000 });
    expect(finance?.financeVoucher?.postedAt).toBeUndefined();
    expect(finance?.financeVoucher?.postedBy).toBeUndefined();
    // Đường đi giữ nguyên (bước Tài chính vẫn là bước cuối) và tiến độ không còn "xong hết".
    expect(reopened.progress).toMatchObject({ completed: 2, total: 3 });
    const entry = reopened.activity[0];
    expect(entry).toMatchObject({ action: 'withdraw', actorId: accountant.userId, comment: 'Sai tài khoản chi', stepInstanceId: stepId });
    expect(entry?.summary).toContain('huỷ ghi sổ PC-2610-0001');

    await post(2, 'PC-2610-0001');
    const again = await reload();
    expect(again.status).toBe('completed');
    expect(again.steps.find((item) => item.id === stepId)?.financeVoucher).toMatchObject({ activation: 2, state: 'posted', code: 'PC-2610-0001' });
  });

  it('unposted: không ai (người duyệt trước, kế toán) còn kế hoạch Hoàn duyệt sai sau khi mở lại', async () => {
    const { reload, unpost } = await posted();
    await unpost();
    const reopened = await reload();
    expect(findWithdrawPlan(reopened, accountant.userId)).toBeUndefined();
    expect(findWithdrawPlan(reopened, manager.userId)).toBeUndefined();
    expect(findWithdrawPlan(reopened, requester.userId)).toBeUndefined();
  });

  it('unposted: bước vẫn chờ Tài chính nên không ai hoàn thành tay được, kể cả quản trị', async () => {
    const { application, reload, unpost } = await posted();
    await unpost();
    const reopened = await reload();
    await expect(application.applyAction(designer, reopened.id, { action: 'approve', idempotencyKey: 'override-reopened' })).rejects.toThrow('không cho phép');
  });

  it('unposted: sự kiện giao lại chỉ áp một lần, kể cả sau khi đã ghi sổ lại', async () => {
    const { reload, unpost, post } = await posted();
    await unpost();
    const once = await reload();
    await unpost();
    const twice = await reload();
    expect(twice.activity).toHaveLength(once.activity.length);
    expect(twice.steps.find((item) => item.key === 'CHI_TIEN')?.financeVoucher?.activation).toBe(2);

    await post(2);
    const completed = await reload();
    await unpost(1, 2);
    expect(await reload()).toEqual(completed);
  });

  it('unposted: sự kiện của lần kích hoạt cũ hoặc bước chưa ghi sổ thì bỏ qua, không để cảnh báo', async () => {
    const { reload, unpost } = await posted();
    const before = await reload();
    await unpost(5, 6);
    expect(await reload()).toEqual(before);

    const waiting = setup();
    const definition = await publish(waiting.application, paymentInput());
    const running = await reachFinanceStep(waiting.application, definition, 'x');
    const stored = (await waiting.store.read(TENANT)).instances.find((item) => item.id === running.id);
    const events = new ProcedureFinanceEvents(waiting.application);
    await events.handle(TENANT, 'finance.voucher.unposted', {
      instanceId: running.id,
      stepInstanceId: current(running)?.id,
      activation: 1,
      newActivation: 2,
      voucherId: 'voucher-1',
      code: 'NHAP',
      reason: 'x',
      actorId: accountant.userId,
    });
    const after = (await waiting.store.read(TENANT)).instances.find((item) => item.id === running.id);
    expect(after).toEqual(stored);
  });

  it('unposted: hồ sơ không còn mở lại được thì để lại cảnh báo trong nhật ký và giữ nguyên trạng thái', async () => {
    const context = await posted();
    await mutate(context, (target) => {
      target.sourceType = 'maintenance_occurrence';
    });
    const before = await context.reload();
    await context.unpost();
    const after = await context.reload();
    expect(after.status).toBe('completed');
    expect(after.steps).toEqual(before.steps);
    expect(after.activity[0]).toMatchObject({ action: 'comment', actorName: 'Hệ thống' });
    expect(after.activity[0]?.summary).toContain('đã huỷ ghi sổ PC-2610-0001 nhưng hồ sơ không mở lại được');
    // Giao lại không thêm cảnh báo thứ hai.
    await context.unpost();
    expect((await context.reload()).activity).toHaveLength(after.activity.length);
  });

  it('diff sự kiện: phát procedure.instance.reopened và báo giao việc cho kế toán, không phát lại yêu cầu tạo phiếu', async () => {
    const context = await posted();
    const before = (await context.store.read(TENANT)).instances;
    await context.unpost();
    const after = (await context.store.read(TENANT)).instances;

    const events = procedureNotificationEvents(before, after);
    const reopened = events.filter((event) => event.type === 'procedure.instance.reopened');
    expect(reopened).toHaveLength(1);
    expect(reopened[0]?.payload).toMatchObject({
      instanceId: context.instance.id,
      instanceCode: context.instance.code,
      reason: 'Sai tài khoản chi',
      reopenedBy: accountant.userId,
      reopenedByName: 'Kế toán 1',
      projectId: TEST_WORKSPACE_LINK.projectId,
    });
    expect(events.some((event) => event.type === 'procedure.assignment.created')).toBe(true);
    // Hồ sơ vừa từ hoàn thành về đang chạy: không có thông báo "đã xử lý bước" cho người tạo.
    expect(events.some((event) => event.type === 'procedure.step.processed')).toBe(false);
    expect(events.some((event) => event.type === 'procedure.instance.completed')).toBe(false);
    expect(financeStepEvents(before, after)).toEqual([]);

    // Ghi sổ lại: hồ sơ hoàn thành lại, sự kiện completed phát lần nữa và không có reopened.
    await context.post(2);
    const final = (await context.store.read(TENANT)).instances;
    const again = procedureNotificationEvents(after, final);
    expect(again.some((event) => event.type === 'procedure.instance.completed')).toBe(true);
    expect(again.some((event) => event.type === 'procedure.instance.reopened')).toBe(false);
  });
});
