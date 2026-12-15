import {
  PROCEDURE_EVERYONE_SUBJECT_ID,
  PROCEDURE_SYSTEM_ACTOR_ID,
  type CreateProcedureDefinitionRequest,
  type CreateProcedureStepInput,
  type ProcedureAttributeDefinition,
  type ProcedureInstance,
  type ProcedureLinkedOptions,
} from '@enterprise-platform/contracts-procedure-engine';
import { ProcedureEngineApplication } from './procedure-engine.application.js';
import type { DirectManagerResolver } from './direct-manager.port.js';
import type { ProcedureClock, ProcedureIdGenerator } from './procedure-store.port.js';
import type { ProcedureActor } from '../domain/procedure-authorization.js';
import { InMemoryProcedureStore } from '../infrastructure/in-memory-procedure-store.js';

/** Hồ sơ người dùng tự mở phải gắn dự án. */
const TEST_WORKSPACE_LINK = { projectId: '0a0a0a0a-0000-4000-8000-00000000d001', projectCode: 'DA-TEST' };
const TENANT = 'tenant-a';

class FixedClock implements ProcedureClock {
  now(): Date {
    return new Date('2026-12-15T03:00:00.000Z');
  }
}

class SequentialIds implements ProcedureIdGenerator {
  private value = 0;
  next(): string {
    this.value += 1;
    return `generated-${this.value.toString().padStart(4, '0')}`;
  }
}

function person(userId: string, extra: Partial<ProcedureActor> = {}): ProcedureActor {
  return {
    tenantId: TENANT,
    userId,
    displayName: userId === 'nhan-vien' ? 'Nguyễn Văn A' : userId,
    canDesign: false,
    canPublish: false,
    canCreateInstances: true,
    isOverride: false,
    membershipId: `m-${userId}`,
    organizationUnitIds: [],
    positionIds: [],
    ...extra,
  };
}

const designer = person('designer', { canDesign: true, canPublish: true, isOverride: true });
const employee = person('nhan-vien', { positionIds: ['pos-nv-kd'] });
const accountant = person('ke-toan');
const director = person('giam-doc');
const manager = person('quan-ly', { positionIds: ['pos-ql'] });
const backup = person('du-phong');

const EVERYONE_S = { role: 'S', subjectType: 'everyone', subjectId: PROCEDURE_EVERYONE_SUBJECT_ID } as const;
const user = (role: 'R' | 'A' | 'S', userId: string) => ({ role, subjectType: 'user', subjectId: userId }) as const;
const managerAssignment = (role: 'A' | 'R') =>
  ({
    role,
    subjectType: 'initiator_manager',
    subjectId: '',
    managerFallback: { subjectType: 'user', subjectId: backup.userId, subjectLabel: 'Giám đốc' },
  }) as const;

const attr = (
  code: string,
  type: ProcedureAttributeDefinition['type'],
  extra: Partial<ProcedureAttributeDefinition> = {},
): ProcedureAttributeDefinition => ({ id: `a-${code}`, code, name: `Tên ${code}`, type, required: false, ...extra });

/** 5B "Quyết toán tạm ứng": bước đầu vai S toàn bộ nhân viên, rồi quản lý trực tiếp kiểm tra. */
function settlementInput(firstStep: CreateProcedureStepInput['assignments'] = [EVERYONE_S]): CreateProcedureDefinitionRequest {
  return {
    code: 'QT-5B',
    name: 'Quyết toán tạm ứng công tác',
    kind: 'process',
    category: 'finance',
    attributes: [
      attr('so_tien', 'money'),
      attr('so_tien_tam_ung', 'money'),
      attr('noi_dung', 'text'),
      attr('nguoi_nhan', 'text'),
      attr('ngay_di', 'text'),
      attr('chung_tu', 'file'),
      attr('hinh_thuc', 'select', { options: [{ code: 'tm', label: 'Tiền mặt' }] }),
    ],
    steps: [
      { key: 'LAP', order: 1, name: 'Lập hồ sơ quyết toán', assignments: firstStep },
      { key: 'QLTT', order: 2, name: 'Quản lý trực tiếp kiểm tra', assignments: [managerAssignment('A')] },
    ],
  };
}

/** 5A "Tạm ứng công tác": nhân viên lập, kế toán chi tạm ứng (gắn nối tiếp), giám đốc xác nhận. */
function advanceInput(linkedDefinitionId: string, linkedOptions?: ProcedureLinkedOptions): CreateProcedureDefinitionRequest {
  return {
    code: 'QT-5A',
    name: 'Tạm ứng công tác',
    kind: 'process',
    category: 'finance',
    attributes: [
      attr('so_tien', 'money'),
      attr('noi_dung', 'text'),
      attr('nguoi_nhan', 'text'),
      attr('ngay_di', 'date'),
      attr('chung_tu', 'file'),
      attr('hinh_thuc', 'select', { options: [{ code: 'ck', label: 'Chuyển khoản' }] }),
    ],
    steps: [
      { key: 'LAP', order: 1, name: 'Lập đề nghị tạm ứng', assignments: [EVERYONE_S] },
      {
        key: 'CHI',
        order: 2,
        name: 'Chi tạm ứng',
        assignments: [user('R', accountant.userId)],
        linkedDefinitionId,
        ...(linkedOptions ? { linkedOptions } : {}),
      },
      { key: 'XAC_NHAN', order: 3, name: 'Giám đốc xác nhận', assignments: [user('A', director.userId)] },
    ],
  };
}

const POSOTEC_OPTIONS: ProcedureLinkedOptions = {
  initiator: 'parent_initiator',
  copyMatchingAttributes: true,
  attributeMap: [
    { from: 'so_tien', to: null },
    { from: 'so_tien', to: 'so_tien_tam_ung' },
  ],
};

function setup() {
  const chainCalls: string[] = [];
  const managers: DirectManagerResolver = {
    chain: async (_tenant, userId) => {
      chainCalls.push(userId);
      return {
        initiatorPositionId: 'pos-nv',
        chain: [{ positionId: 'pos-ql', positionName: 'Quản lý', holderUserIds: [manager.userId] }],
      };
    },
  };
  const application = new ProcedureEngineApplication(
    new InMemoryProcedureStore(),
    new FixedClock(),
    new SequentialIds(),
    undefined,
    undefined,
    managers,
  );
  return { application, chainCalls };
}

async function publish(application: ProcedureEngineApplication, input: CreateProcedureDefinitionRequest) {
  const draft = await application.createDefinition(designer, input);
  return application.publishDefinition(designer, draft.id);
}

/** Dựng 5A → 5B, nhân viên lập 5A (kèm thuộc tính) và gửi, kế toán chi tạm ứng. */
async function runAdvance(
  linkedOptions: ProcedureLinkedOptions | undefined,
  child: CreateProcedureDefinitionRequest = settlementInput(),
) {
  const context = setup();
  const { application } = context;
  const settlement = await publish(application, child);
  const advance = await publish(application, advanceInput(settlement.id, linkedOptions));
  const started = await application.startInstance(employee, {
    workspaceLink: TEST_WORKSPACE_LINK,
    definitionId: advance.id,
    title: 'Tạm ứng đi Hà Nội',
    idempotencyKey: 'ta-1',
    initiatorPositionId: 'pos-nv-kd',
    attributeValues: {
      'process:so_tien': { type: 'money', value: 5_000_000 },
      'process:noi_dung': { type: 'text', value: 'Công tác Hà Nội' },
      'process:nguoi_nhan': { type: 'text', value: 'Nguyễn Văn A' },
      'process:ngay_di': { type: 'date', value: '2026-12-20' },
      'process:hinh_thuc': { type: 'select', value: 'ck' },
    },
  });
  await application.applyAction(employee, started.id, { action: 'complete', idempotencyKey: 'ta-1-s' });
  const callsBeforePayout = context.chainCalls.length;
  const parent = await application.applyAction(accountant, started.id, { action: 'complete', idempotencyKey: 'ta-1-chi' });
  const workspace = await application.getWorkspace(designer);
  const childInstance = workspace.instances.find((item) => item.sourceId === parent.id) as ProcedureInstance | undefined;
  return { ...context, settlement, advance, parent, child: childInstance, callsBeforePayout };
}

describe('Quy trình nối tiếp kế thừa người khởi tạo và thuộc tính của hồ sơ cha', () => {
  it('"Người khởi tạo hồ sơ hiện tại": hồ sơ con do người tạo hồ sơ cha khởi tạo, người đó làm được bước S', async () => {
    const { application, parent, child } = await runAdvance(POSOTEC_OPTIONS);
    expect(child).toBeDefined();
    if (!child) return;
    expect(child.initiatedBy).toBe(employee.userId);
    // Chức danh khởi tạo lấy theo hồ sơ cha (người khởi tạo chọn chức danh lúc lập hồ sơ cha).
    expect(parent.initiatorPositionId).toBe('pos-nv-kd');
    expect(child.initiatorPositionId).toBe('pos-nv-kd');
    expect(child.sourceType).toBe('linked_procedure');
    expect(child.sourceId).toBe(parent.id);
    expect(child.activity.find((entry) => entry.action === 'start')?.actorName).toBe('Nguyễn Văn A');
    expect(child.activity[0]?.summary).toContain(`Nối tiếp từ ${parent.code} – bước “Chi tạm ứng”`);

    const mine = await application.getInstance(employee, child.id);
    expect(mine.authorization?.myRoles).toContain('S');
    // Người khởi tạo gửi bước S; bước quản lý trực tiếp giao đúng quản lý của người đó, không rơi về dự phòng.
    const sent = await application.applyAction(employee, child.id, { action: 'complete', idempotencyKey: 'qt-s' });
    const qltt = sent.steps.find((step) => step.key === 'QLTT');
    expect(qltt?.status).not.toBe('pending');
    expect(qltt?.assignments.map((item) => item.subjectId)).toEqual(['pos-ql']);
  });

  it('chép thuộc tính trùng mã cùng kiểu, "Không chép" so_tien và ánh xạ so_tien → so_tien_tam_ung', async () => {
    const { parent, child } = await runAdvance(POSOTEC_OPTIONS);
    const values = child?.attributeValues ?? {};
    expect(values['process:so_tien']).toBeUndefined();
    expect(values['process:so_tien_tam_ung']).toMatchObject({
      value: { type: 'money', value: 5_000_000 },
      enteredBy: employee.userId,
    });
    expect(values['process:noi_dung']?.value).toEqual({ type: 'text', value: 'Công tác Hà Nội' });
    expect(values['process:nguoi_nhan']?.value).toEqual({ type: 'text', value: 'Nguyễn Văn A' });
    // Khác kiểu (ngày → văn bản) và lựa chọn không có ở quy trình nối tiếp: bỏ qua.
    expect(values['process:ngay_di']).toBeUndefined();
    expect(values['process:hinh_thuc']).toBeUndefined();
    const opened = parent.activity.find((entry) => entry.summary.includes('đã mở hồ sơ'));
    expect(opened?.summary).toContain('người khởi tạo: Nguyễn Văn A');
    expect(opened?.summary).toContain('chép 3 thuộc tính');
    expect(opened?.summary).toContain('Tên ngay_di → Tên ngay_di (khác kiểu)');
    expect(opened?.summary).toContain('lựa chọn không có ở quy trình nối tiếp');
    expect(parent.linkedChildren).toEqual([
      expect.objectContaining({ instanceId: child?.id, code: child?.code, stepName: 'Chi tạm ứng' }),
    ]);
    expect(child?.linkedFrom).toMatchObject({ instanceId: parent.id, code: parent.code });
  });

  it('dữ liệu cũ (không cấu hình) giữ "Hệ thống", không chép thuộc tính; nguồn vẫn là linked_procedure', async () => {
    const { application, child } = await runAdvance(undefined);
    expect(child?.initiatedBy).toBe(PROCEDURE_SYSTEM_ACTOR_ID);
    expect(child?.sourceType).toBe('linked_procedure');
    expect(child?.attributeValues ?? {}).toEqual({});
    await expect(
      application.applyAction(employee, child?.id ?? '', { action: 'complete', idempotencyKey: 'x' }),
    ).rejects.toBeTruthy();
  });

  it('bước đầu của hồ sơ con cần quản lý trực tiếp: dùng lại chuỗi quản lý đã nạp, chỉ hỏi Core một lần', async () => {
    const child = settlementInput([managerAssignment('A')]);
    const { child: opened, chainCalls, callsBeforePayout } = await runAdvance(POSOTEC_OPTIONS, child);
    expect(chainCalls.length - callsBeforePayout).toBe(1);
    expect(chainCalls.at(-1)).toBe(employee.userId);
    const first = opened?.steps.find((step) => step.key === 'LAP');
    expect(first?.assignments.map((item) => item.subjectId)).toEqual(['pos-ql']);
  });

  it('hồ sơ cha bị trả lại rồi chi lại: giữ hồ sơ con, không mở cái thứ hai, nhật ký ghi đã có hồ sơ nối tiếp', async () => {
    const { application, parent, child } = await runAdvance(POSOTEC_OPTIONS);
    const chi = parent.steps.find((step) => step.key === 'CHI');
    await application.applyAction(director, parent.id, {
      action: 'return',
      returnToStepId: chi?.id,
      comment: 'Chi lại',
      idempotencyKey: 'ret-1',
    });
    const again = await application.applyAction(accountant, parent.id, { action: 'complete', idempotencyKey: 'ta-1-chi-2' });
    const workspace = await application.getWorkspace(designer);
    expect(workspace.instances.filter((item) => item.sourceId === parent.id)).toHaveLength(1);
    expect(again.activity.some((entry) => entry.summary.includes(`đã có hồ sơ nối tiếp ${child?.code}`))).toBe(true);
  });

  it('chặn xoá hồ sơ cha khi hồ sơ nối tiếp còn chạy, thông báo đúng là "hồ sơ nối tiếp" (không phải xin vật tư)', async () => {
    const { application, parent, child } = await runAdvance(POSOTEC_OPTIONS);
    await expect(application.deleteInstance(designer, parent.id, { reason: 'Nhập nhầm' })).rejects.toMatchObject({
      code: 'conflict',
      message: expect.stringContaining(`còn hồ sơ nối tiếp ${child?.code}`),
    });
  });

  it('chi tiết hồ sơ hiện liên kết cha/con kèm trạng thái và quyền xem theo người xem', async () => {
    const { application, parent, child } = await runAdvance(POSOTEC_OPTIONS);
    const asEmployee = await application.getInstance(employee, child?.id ?? '');
    expect(asEmployee.linkedFrom).toMatchObject({ code: parent.code, status: 'running', canView: true });
    // Giám đốc xem hồ sơ cha nhưng không tham gia hồ sơ con: chỉ thấy mã, không mở được.
    const asDirector = await application.getInstance(director, parent.id);
    expect(asDirector.linkedChildren).toEqual([
      expect.objectContaining({ code: child?.code, status: 'running', canView: false }),
    ]);
  });
});

describe('Cấu hình hồ sơ nối tiếp khi lưu nháp và cảnh báo lúc công bố', () => {
  it('ánh xạ từ mã không có trong quy trình bị từ chối khi lưu nháp', async () => {
    const { application } = setup();
    const settlement = await publish(application, settlementInput());
    await expect(
      application.createDefinition(
        designer,
        advanceInput(settlement.id, { initiator: 'parent_initiator', attributeMap: [{ from: 'khong_co', to: 'so_tien' }] }),
      ),
    ).rejects.toMatchObject({ code: 'validation', message: expect.stringContaining('khong_co') });
  });

  it('một mã đích ánh xạ hai lần hoặc người khởi tạo lạ bị từ chối', async () => {
    const { application } = setup();
    const settlement = await publish(application, settlementInput());
    await expect(
      application.createDefinition(
        designer,
        advanceInput(settlement.id, {
          initiator: 'parent_initiator',
          attributeMap: [
            { from: 'so_tien', to: 'so_tien_tam_ung' },
            { from: 'noi_dung', to: 'so_tien_tam_ung' },
          ],
        }),
      ),
    ).rejects.toMatchObject({ code: 'validation' });
    await expect(
      application.createDefinition(
        designer,
        advanceInput(settlement.id, { initiator: 'ai_do' as never }),
      ),
    ).rejects.toMatchObject({ code: 'validation' });
  });

  it('bỏ cấu hình khi bước không còn quy trình nối tiếp; giữ khi có', async () => {
    const { application } = setup();
    const settlement = await publish(application, settlementInput());
    const input = advanceInput(settlement.id, POSOTEC_OPTIONS);
    const saved = await application.createDefinition(designer, input);
    expect(saved.steps.find((step) => step.key === 'CHI')?.linkedOptions).toEqual(POSOTEC_OPTIONS);
    const updated = await application.updateDefinition(designer, saved.id, {
      ...input,
      steps: input.steps.map((step) => (step.key === 'CHI' ? { ...step, linkedDefinitionId: undefined } : step)),
    });
    expect(updated.steps.find((step) => step.key === 'CHI')?.linkedOptions).toBeUndefined();
  });

  it('cảnh báo (không chặn) khi "Hệ thống" mở quy trình có bước đầu vai S, và khi ánh xạ tới mã không có', async () => {
    const { application } = setup();
    const settlement = await publish(application, settlementInput());
    const legacy = await application.createDefinition(designer, advanceInput(settlement.id));
    const report = await application.inspectDefinition(designer, legacy.id);
    expect(report.errors).toEqual([]);
    expect(report.warnings.map((issue) => issue.message).join('\n')).toContain('người khởi tạo là Hệ thống');

    const mapped = await application.createDefinition(designer, {
      ...advanceInput(settlement.id, {
        initiator: 'parent_initiator',
        attributeMap: [{ from: 'noi_dung', to: 'khong_co_o_5b' }],
      }),
      code: 'QT-5A-2',
    });
    const second = await application.inspectDefinition(designer, mapped.id);
    const messages = second.warnings.map((issue) => issue.message).join('\n');
    expect(messages).not.toContain('người khởi tạo là Hệ thống');
    expect(messages).toContain('khong_co_o_5b');
    await expect(application.publishDefinition(designer, mapped.id)).resolves.toMatchObject({ status: 'published' });
  });

  it('cảnh báo khi kế thừa người khởi tạo mà vai S bước đầu của quy trình nối tiếp gán cho người/chức danh cụ thể', async () => {
    const { application } = setup();
    const settlement = await publish(application, { ...settlementInput([user('S', 'ai-do')]), code: 'QT-5B-S' });
    const draft = await application.createDefinition(designer, advanceInput(settlement.id, POSOTEC_OPTIONS));
    const report = await application.inspectDefinition(designer, draft.id);
    expect(report.warnings.map((issue) => issue.message).join('\n')).toContain('chức danh hoặc đơn vị cụ thể');
  });
});
