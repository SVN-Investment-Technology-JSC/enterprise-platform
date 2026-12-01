import type {
  CreateProcedureDefinitionRequest,
  CreateProcedureStepInput,
  ProcedureApprovalException,
  ProcedureDefinition,
  ProcedureInstance,
  ProcedureRaciRole,
} from '@enterprise-platform/contracts-procedure-engine';
import {
  deriveProcedureAuthorization,
  isProcedureParticipant,
  type ProcedureActor,
} from '../domain/procedure-authorization.js';
import { InMemoryProcedureStore } from '../infrastructure/in-memory-procedure-store.js';
import { ProcedureEngineApplication } from './procedure-engine.application.js';
import type { ProcedureClock, ProcedureIdGenerator } from './procedure-store.port.js';

const TENANT = 'tenant-exception';

class FixedClock implements ProcedureClock {
  now(): Date {
    return new Date('2026-12-01T08:00:00.000Z');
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
const employee = person('nhan-vien');
const tgd = person('tgd');
const accountant = person('ke-toan');
const boss = person('giam-doc');

const assign = (role: ProcedureRaciRole, userId: string, subjectLabel = userId) => ({
  role,
  subjectType: 'user' as const,
  subjectId: userId,
  subjectLabel,
});

const exceptionOne: ProcedureApprovalException = {
  id: 'exc-1',
  name: 'Ngoại lệ 1',
  role: 'R',
  subject: { subjectType: 'user', subjectId: 'tgd', subjectLabel: 'Tổng Giám đốc' },
  isActive: true,
  sortOrder: 1,
};

const step = (
  key: string,
  order: number,
  assignments: CreateProcedureStepInput['assignments'],
  exceptionIds?: string[],
): CreateProcedureStepInput => ({
  key,
  order,
  name: `Bước ${order}`,
  assignments,
  ...(exceptionIds ? { exceptionApproval: { enabled: true, exceptionIds } } : {}),
});

function definitionInput(steps: CreateProcedureStepInput[], code = 'DUYET-NGOAI-LE'): CreateProcedureDefinitionRequest {
  return { code, name: `Quy trình ${code}`, kind: 'process', category: 'finance', steps };
}

async function setup(catalog: readonly ProcedureApprovalException[] = [exceptionOne]) {
  const store = new InMemoryProcedureStore();
  const application = new ProcedureEngineApplication(store, new FixedClock(), new SequentialIds());
  if (catalog.length) {
    await application.updateSetting(designer, 'approval.exceptions', {
      value: { items: catalog },
      expectedVersion: 0,
    });
  }
  return { store, application };
}

type Application = ProcedureEngineApplication;

async function publish(application: Application, input: CreateProcedureDefinitionRequest) {
  const draft = await application.createDefinition(designer, input);
  return application.publishDefinition(designer, draft.id);
}

let counter = 0;
async function open(application: Application, definition: ProcedureDefinition) {
  counter += 1;
  return application.createInstance(TENANT, {
    definitionId: definition.id,
    title: 'Hồ sơ thử',
    sourceType: 'hrm_request' as const,
    sourceId: `req-${counter}`,
    initiatedBy: employee.userId,
    initiatedByName: 'Nhân viên',
    idempotencyKey: `open-${counter}`,
    expectedDefinitionSnapshot: definition,
  });
}

let actionCounter = 0;
const act = (
  application: Application,
  actor: ProcedureActor,
  instanceId: string,
  action: 'complete' | 'approve' | 'return',
  extra: { returnToStepId?: string; comment?: string } = {},
) => {
  actionCounter += 1;
  return application.applyAction(actor, instanceId, { action, idempotencyKey: `act-${actionCounter}`, ...extra });
};

async function load(store: InMemoryProcedureStore, id: string) {
  return (await store.read(TENANT)).instances.find((item) => item.id === id) as ProcedureInstance;
}

const byKey = (instance: ProcedureInstance, key: string) => instance.steps.find((item) => item.key === key)!;
const currentKey = (instance: ProcedureInstance) => instance.steps.find((item) => item.id === instance.currentStepId)?.key;

describe('Duyệt ngoại lệ - công bố', () => {
  it('chụp resolved (tên, vai, người) lúc công bố', async () => {
    const { application } = await setup();
    const definition = await publish(
      application,
      definitionInput([step('B1', 1, [assign('S', 'nhan-vien')]), step('B2', 2, [assign('R', 'tgd'), assign('A', 'ke-toan')], ['exc-1'])]),
    );
    const b2 = definition.steps.find((item) => item.key === 'B2');
    expect(b2?.exceptionApproval).toEqual({
      enabled: true,
      exceptionIds: ['exc-1'],
      resolved: [
        {
          id: 'exc-1',
          name: 'Ngoại lệ 1',
          role: 'R',
          subject: { subjectType: 'user', subjectId: 'tgd', subjectLabel: 'Tổng Giám đốc' },
        },
      ],
    });
  });

  it('sửa danh mục sau khi công bố không đổi bản đã công bố', async () => {
    const { application, store } = await setup();
    const definition = await publish(
      application,
      definitionInput([step('B1', 1, [assign('S', 'nhan-vien')]), step('B2', 2, [assign('R', 'tgd'), assign('A', 'ke-toan')], ['exc-1'])]),
    );
    await application.updateSetting(designer, 'approval.exceptions', {
      value: { items: [{ ...exceptionOne, name: 'Tên khác', role: 'A', subject: { subjectType: 'user', subjectId: 'ai-do', subjectLabel: 'Ai đó' } }] },
    });
    const stored = (await store.read(TENANT)).definitions.find((item) => item.id === definition.id);
    expect(stored?.steps.find((item) => item.key === 'B2')?.exceptionApproval?.resolved?.[0]).toMatchObject({
      name: 'Ngoại lệ 1',
      role: 'R',
    });
  });

  it('bước bật mà chưa chọn ngoại lệ: công bố bị chặn, validate trả lỗi', async () => {
    const { application } = await setup();
    const draft = await application.createDefinition(
      designer,
      definitionInput([step('B1', 1, [assign('S', 'nhan-vien')]), step('B2', 2, [assign('A', 'ke-toan')], [])]),
    );
    await expect(application.publishDefinition(designer, draft.id)).rejects.toMatchObject({
      code: 'validation',
      message: expect.stringContaining('chưa chọn ngoại lệ nào'),
    });
    const report = await application.inspectDefinition(designer, draft.id);
    expect(report.errors.some((item) => item.message.includes('chưa chọn ngoại lệ nào'))).toBe(true);
  });

  it('ngoại lệ không tồn tại hoặc đã tắt: lỗi', async () => {
    const { application } = await setup([{ ...exceptionOne, isActive: false }]);
    const off = await application.createDefinition(
      designer,
      definitionInput([step('B1', 1, [assign('S', 'nhan-vien')]), step('B2', 2, [assign('A', 'ke-toan')], ['exc-1'])], 'DA-TAT'),
    );
    await expect(application.publishDefinition(designer, off.id)).rejects.toMatchObject({ message: expect.stringContaining('đã tắt') });
    const missing = await application.createDefinition(
      designer,
      definitionInput([step('B1', 1, [assign('S', 'nhan-vien')]), step('B2', 2, [assign('A', 'ke-toan')], ['khong-co'])], 'KHONG-CO'),
    );
    const report = await application.inspectDefinition(designer, missing.id);
    expect(report.errors).toHaveLength(1);
  });

  it('không khớp assignment nào hoặc làm hết pha: cảnh báo, vẫn công bố được', async () => {
    const { application } = await setup();
    const noMatch = await application.createDefinition(
      designer,
      definitionInput([step('B1', 1, [assign('S', 'nhan-vien')]), step('B2', 2, [assign('A', 'ke-toan')], ['exc-1'])], 'KHONG-KHOP'),
    );
    const report = await application.inspectDefinition(designer, noMatch.id);
    expect(report.errors).toEqual([]);
    expect(report.warnings.some((item) => item.message.includes('không khớp phân công nào'))).toBe(true);
    await expect(application.publishDefinition(designer, noMatch.id)).resolves.toMatchObject({ status: 'published' });

    const emptied = await application.createDefinition(
      designer,
      definitionInput([step('B1', 1, [assign('S', 'nhan-vien')]), step('B2', 2, [assign('R', 'tgd')], ['exc-1'])], 'HET-PHA'),
    );
    const emptiedReport = await application.inspectDefinition(designer, emptied.id);
    expect(emptiedReport.warnings.some((item) => item.message.includes('bỏ hết pha'))).toBe(true);
    await expect(application.publishDefinition(designer, emptied.id)).resolves.toMatchObject({ status: 'published' });
  });

  it('chỉ người thiết kế ghi được cài đặt; version lệch trả conflict', async () => {
    const { application } = await setup();
    await expect(
      application.updateSetting(employee, 'approval.exceptions', { value: { items: [] } }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      application.updateSetting(designer, 'approval.exceptions', { value: { items: [] }, expectedVersion: 0 }),
    ).rejects.toMatchObject({ code: 'conflict' });
  });
});

describe('Duyệt ngoại lệ - chặn xoá hoặc tắt ngoại lệ đang dùng', () => {
  it('xoá hoặc tắt bị chặn và nêu tên quy trình; bỏ chọn rồi thì được', async () => {
    const { application } = await setup();
    const draft = await application.createDefinition(
      designer,
      definitionInput([step('B1', 1, [assign('S', 'nhan-vien')]), step('B2', 2, [assign('R', 'tgd'), assign('A', 'ke-toan')], ['exc-1'])], 'DANG-DUNG'),
    );
    await expect(application.updateSetting(designer, 'approval.exceptions', { value: { items: [] } })).rejects.toMatchObject({
      code: 'conflict',
      message: expect.stringContaining('Quy trình DANG-DUNG'),
    });
    await expect(
      application.updateSetting(designer, 'approval.exceptions', { value: { items: [{ ...exceptionOne, isActive: false }] } }),
    ).rejects.toMatchObject({ code: 'conflict' });
    // Sửa tên hay đổi người nhưng vẫn bật thì được.
    await expect(
      application.updateSetting(designer, 'approval.exceptions', { value: { items: [{ ...exceptionOne, name: 'Đổi tên' }] } }),
    ).resolves.toBeDefined();

    // Gỡ ngoại lệ khỏi quy trình thì xoá được.
    await application.updateDefinition(designer, draft.id, {
      steps: [step('B1', 1, [assign('S', 'nhan-vien')]), step('B2', 2, [assign('R', 'tgd'), assign('A', 'ke-toan')])],
    });
    await expect(application.updateSetting(designer, 'approval.exceptions', { value: { items: [] } })).resolves.toBeDefined();
  });
});

describe('Duyệt ngoại lệ - chạy hồ sơ', () => {
  it('bước chỉ có R là TGD, tick Ngoại lệ 1: bỏ pha, bước coi như đã duyệt, sang bước 3, có nhật ký', async () => {
    const { application, store } = await setup();
    const definition = await publish(
      application,
      definitionInput([
        step('B1', 1, [assign('S', 'nhan-vien')]),
        step('B2', 2, [assign('R', 'tgd', 'Tổng Giám đốc')], ['exc-1']),
        step('B3', 3, [assign('A', 'ke-toan')]),
      ]),
    );
    const created = await open(application, definition);
    await act(application, employee, created.id, 'complete');

    const instance = await load(store, created.id);
    expect(byKey(instance, 'B2').status).toBe('completed');
    expect(byKey(instance, 'B2').exemptions).toEqual([
      expect.objectContaining({ exceptionId: 'exc-1', role: 'R', assignmentId: expect.any(String) }),
    ]);
    expect(currentKey(instance)).toBe('B3');
    expect(byKey(instance, 'B3').currentRoleStage).toBe('A');
    expect(instance.activity.some((entry) => entry.summary === 'Bỏ qua pha R của Tổng Giám đốc theo Ngoại lệ 1.')).toBe(true);
    // Không giao việc cho người bị bỏ pha: TGD không còn hành động nào ở hồ sơ.
    expect(deriveProcedureAuthorization(instance, tgd).availableActions).toEqual([]);
    expect(deriveProcedureAuthorization(instance, accountant).availableActions.length).toBeGreaterThan(0);
  });

  it('người bị bỏ pha vẫn thấy hồ sơ nhưng không có việc phải làm', async () => {
    const { application, store } = await setup();
    const definition = await publish(
      application,
      definitionInput([
        step('B1', 1, [assign('S', 'nhan-vien')]),
        step('B2', 2, [assign('R', 'tgd', 'Tổng Giám đốc')], ['exc-1']),
        step('B3', 3, [assign('A', 'ke-toan')]),
      ]),
    );
    const created = await open(application, definition);
    await act(application, employee, created.id, 'complete');

    const instance = await load(store, created.id);
    // Bước 2 đã chuyển assignment của TGD sang `exemptions`; TGD vẫn là người tham gia.
    const holder = tgd;
    expect(isProcedureParticipant(instance, holder)).toBe(true);
    const authorization = deriveProcedureAuthorization(instance, holder);
    expect(authorization.canReadFeed).toBe(true);
    expect(authorization.availableActions).toEqual([]);
    // Người không liên quan vẫn không thấy.
    expect(isProcedureParticipant(instance, person('nguoi-la', { positionIds: ['khac'] }))).toBe(false);
  });

  it('bước 4 có A là TGD nhưng không tick: TGD vẫn phải duyệt', async () => {
    const { application, store } = await setup();
    const definition = await publish(
      application,
      definitionInput([
        step('B1', 1, [assign('S', 'nhan-vien')]),
        step('B2', 2, [assign('A', 'tgd')]),
      ], 'KHONG-TICK'),
    );
    const created = await open(application, definition);
    await act(application, employee, created.id, 'complete');
    const instance = await load(store, created.id);
    expect(currentKey(instance)).toBe('B2');
    expect(byKey(instance, 'B2').exemptions).toBeUndefined();
    expect(deriveProcedureAuthorization(instance, tgd).availableActions.length).toBeGreaterThan(0);
  });

  it('còn pha khác của người khác: chỉ bỏ pha khớp, pha khác vẫn chạy', async () => {
    const { application, store } = await setup();
    const definition = await publish(
      application,
      definitionInput([
        step('B1', 1, [assign('S', 'nhan-vien')]),
        step('B2', 2, [assign('R', 'tgd'), assign('A', 'ke-toan')], ['exc-1']),
        step('B3', 3, [assign('A', 'giam-doc')]),
      ], 'PHA-KHAC'),
    );
    const created = await open(application, definition);
    await act(application, employee, created.id, 'complete');
    let instance = await load(store, created.id);
    expect(currentKey(instance)).toBe('B2');
    expect(byKey(instance, 'B2').currentRoleStage).toBe('A');
    expect(byKey(instance, 'B2').assignments.map((item) => item.role)).toEqual(['A']);

    await act(application, accountant, created.id, 'approve');
    instance = await load(store, created.id);
    expect(currentKey(instance)).toBe('B3');
  });

  it('sai vai hoặc sai người: không bỏ', async () => {
    const { application, store } = await setup();
    const wrongRole = await publish(
      application,
      definitionInput([step('B1', 1, [assign('S', 'nhan-vien')]), step('B2', 2, [assign('A', 'tgd')], ['exc-1'])], 'SAI-VAI'),
    );
    const first = await open(application, wrongRole);
    await act(application, employee, first.id, 'complete');
    expect(byKey(await load(store, first.id), 'B2').exemptions).toBeUndefined();

    const wrongPerson = await publish(
      application,
      definitionInput([step('B1', 1, [assign('S', 'nhan-vien')]), step('B2', 2, [assign('R', 'ke-toan')], ['exc-1'])], 'SAI-NGUOI'),
    );
    const second = await open(application, wrongPerson);
    await act(application, employee, second.id, 'complete');
    const instance = await load(store, second.id);
    expect(byKey(instance, 'B2').exemptions).toBeUndefined();
    expect(currentKey(instance)).toBe('B2');
  });

  it('nhiều ngoại lệ chọn cùng lúc: bỏ đủ các pha khớp', async () => {
    const second: ProcedureApprovalException = {
      ...exceptionOne,
      id: 'exc-2',
      name: 'Ngoại lệ 2',
      role: 'C',
      subject: { subjectType: 'user', subjectId: 'ke-toan', subjectLabel: 'Kế toán' },
      sortOrder: 2,
    };
    const { application, store } = await setup([exceptionOne, second]);
    const definition = await publish(
      application,
      definitionInput([
        step('B1', 1, [assign('S', 'nhan-vien')]),
        step('B2', 2, [assign('R', 'tgd'), assign('C', 'ke-toan'), assign('A', 'giam-doc')], ['exc-1', 'exc-2']),
      ], 'NHIEU-NGOAI-LE'),
    );
    const created = await open(application, definition);
    await act(application, employee, created.id, 'complete');
    const instance = await load(store, created.id);
    expect(byKey(instance, 'B2').exemptions?.map((item) => item.exceptionId).sort()).toEqual(['exc-1', 'exc-2']);
    expect(byKey(instance, 'B2').assignments.map((item) => item.role)).toEqual(['A']);
    expect(byKey(instance, 'B2').currentRoleStage).toBe('A');
  });

  it('bước bị trả về rồi kích hoạt lại: phục hồi rồi áp lại, không mất assignment', async () => {
    const { application, store } = await setup();
    const definition = await publish(
      application,
      definitionInput([
        step('B1', 1, [assign('S', 'nhan-vien')]),
        step('B2', 2, [assign('R', 'tgd'), assign('A', 'ke-toan')], ['exc-1']),
        step('B3', 3, [assign('A', 'giam-doc')]),
      ], 'TRA-VE'),
    );
    const created = await open(application, definition);
    await act(application, employee, created.id, 'complete');
    await act(application, accountant, created.id, 'approve');
    let instance = await load(store, created.id);
    expect(currentKey(instance)).toBe('B3');

    // Trả về chính bước 2: kích hoạt lại, áp lại ngoại lệ.
    await act(application, boss, created.id, 'return', { returnToStepId: byKey(instance, 'B2').id, comment: 'Làm lại' });
    instance = await load(store, created.id);
    expect(currentKey(instance)).toBe('B2');
    expect(byKey(instance, 'B2').assignments.map((item) => item.role)).toEqual(['A']);
    expect(byKey(instance, 'B2').exceptionOriginalAssignments?.map((item) => item.role)).toEqual(['R', 'A']);

    // Trả về bước 1 từ bước 3: bước 2 về chờ với đủ assignment gốc.
    await act(application, accountant, created.id, 'approve');
    await act(application, boss, created.id, 'return', { returnToStepId: byKey(await load(store, created.id), 'B1').id, comment: 'Về đầu' });
    instance = await load(store, created.id);
    expect(byKey(instance, 'B2').assignments.map((item) => item.role)).toEqual(['R', 'A']);
    expect(byKey(instance, 'B2').exemptions).toBeUndefined();
    expect(byKey(instance, 'B2').exceptionOriginalAssignments).toBeUndefined();

    // Đi lại: ngoại lệ được áp lại như lần đầu.
    await act(application, employee, created.id, 'complete');
    instance = await load(store, created.id);
    expect(currentKey(instance)).toBe('B2');
    expect(byKey(instance, 'B2').assignments.map((item) => item.role)).toEqual(['A']);
    expect(byKey(instance, 'B2').exemptions).toHaveLength(1);
  });

  it('hồ sơ cũ (bước không có exceptionApproval) chạy y như trước', async () => {
    const { application, store } = await setup([]);
    const definition = await publish(
      application,
      definitionInput([
        step('B1', 1, [assign('S', 'nhan-vien')]),
        step('B2', 2, [assign('R', 'tgd'), assign('A', 'ke-toan')]),
      ], 'CU'),
    );
    const created = await open(application, definition);
    await act(application, employee, created.id, 'complete');
    const instance = await load(store, created.id);
    expect(byKey(instance, 'B2').exceptionApproval).toBeUndefined();
    expect(byKey(instance, 'B2').assignments).toHaveLength(2);
    expect(byKey(instance, 'B2').currentRoleStage).toBe('R');
    expect(instance.activity.some((entry) => entry.summary.startsWith('Bỏ qua pha'))).toBe(false);
  });

  it('hết pha ở bước cuối: hồ sơ hoàn tất', async () => {
    const { application, store } = await setup();
    const definition = await publish(
      application,
      definitionInput([step('B1', 1, [assign('S', 'nhan-vien')]), step('B2', 2, [assign('R', 'tgd')], ['exc-1'])], 'BUOC-CUOI'),
    );
    const created = await open(application, definition);
    await act(application, employee, created.id, 'complete');
    expect((await load(store, created.id)).status).toBe('completed');
  });
});
