import type {
  CreateProcedureStepInput,
  ProcedureApprovalMode,
  ProcedureInstance,
} from '@enterprise-platform/contracts-procedure-engine';
import type { ProcedureActor } from '../domain/procedure-authorization.js';
import { InMemoryProcedureStore } from '../infrastructure/in-memory-procedure-store.js';
import {
  PROCEDURE_APPROVAL_NOT_REQUIRED,
  procedureNotificationEvents,
} from '../infrastructure/procedure-notification-events.js';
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
const employee = person('emp');
const first = person('a1', { displayName: 'Nguyễn A' });
const second = person('a2', { displayName: 'Trần B' });
const head = person('a3', { displayName: 'Lê C', positionIds: ['pos-head'] });

async function setup(approvalMode: ProcedureApprovalMode | undefined, assignments: CreateProcedureStepInput['assignments']) {
  const store = new InMemoryProcedureStore();
  const application = new ProcedureEngineApplication(store, new TickingClock(), new SequentialIds());
  const draft = await application.createDefinition(designer, {
    code: 'DON-THONG-BAO',
    name: 'Đơn nghỉ phép',
    kind: 'process',
    category: 'hr',
    steps: [
      { key: 'S', order: 1, name: 'Nộp đơn', assignments: [{ role: 'S', subjectType: 'user', subjectId: employee.userId }] },
      { key: 'A', order: 2, name: 'Phê duyệt', assignments, ...(approvalMode ? { approvalMode } : {}) },
    ],
  });
  const definition = await application.publishDefinition(designer, draft.id);
  const started = await application.startInstance(employee, {
    workspaceLink: TEST_WORKSPACE_LINK,
    definitionId: definition.id,
    title: 'Đơn nghỉ phép - Phạm Nhân Viên',
    idempotencyKey: 'start',
  });
  await application.applyAction(employee, started.id, { action: 'complete', idempotencyKey: 'submit' });
  const snapshot = async (): Promise<ProcedureInstance> =>
    (await store.read('tenant-test')).instances.find((item) => item.id === started.id) as ProcedureInstance;
  /** Duyệt và trả các sự kiện "không cần duyệt nữa" phát ra trong lần duyệt đó. */
  const approveAndCollect = async (actor: ProcedureActor, key: string) => {
    const before = await snapshot();
    await application.applyAction(actor, started.id, { action: 'approve', idempotencyKey: key });
    const after = await snapshot();
    return procedureNotificationEvents([before], [after]).filter((event) => event.type === PROCEDURE_APPROVAL_NOT_REQUIRED);
  };
  return { approveAndCollect, snapshot };
}

const twoUsers: CreateProcedureStepInput['assignments'] = [
  { role: 'A', subjectType: 'user', subjectId: first.userId, subjectLabel: 'Nguyễn A' },
  { role: 'A', subjectType: 'user', subjectId: second.userId, subjectLabel: 'Trần B' },
];

describe('Thông báo "không cần duyệt nữa" (bước một người duyệt là đủ)', () => {
  it('báo đúng người duyệt còn lại, không báo người vừa duyệt; nội dung chỉ có tiêu đề, bước và tên người duyệt', async () => {
    const { approveAndCollect } = await setup(undefined, twoUsers);
    const events = await approveAndCollect(first, 'a1');
    expect(events).toHaveLength(1);
    expect(events[0]?.payload).toMatchObject({
      title: 'Đơn nghỉ phép - Phạm Nhân Viên',
      stepName: 'Phê duyệt',
      role: 'A',
      actorName: 'Nguyễn A',
      actorUserId: 'a1',
      assigneeUserIds: ['a2'],
      assignments: [],
    });
    expect(typeof events[0]?.payload.approvalId).toBe('string');
    expect(Object.keys(events[0]?.payload ?? {})).not.toContain('attributeValues');
  });

  it('suất theo chức danh: giao worker giải người giữ chức danh', async () => {
    const { approveAndCollect } = await setup(undefined, [
      twoUsers[0] as CreateProcedureStepInput['assignments'][number],
      { role: 'A', subjectType: 'position', subjectId: 'pos-head', subjectLabel: 'Trưởng phòng' },
    ]);
    const events = await approveAndCollect(first, 'a1');
    expect(events[0]?.payload).toMatchObject({
      assigneeUserIds: [],
      assignments: [{ subjectType: 'position', subjectId: 'pos-head', role: 'A' }],
    });
  });

  it('người giữ chức danh duyệt: người gán thẳng còn lại được báo', async () => {
    const { approveAndCollect } = await setup(undefined, [
      twoUsers[0] as CreateProcedureStepInput['assignments'][number],
      { role: 'A', subjectType: 'position', subjectId: 'pos-head', subjectLabel: 'Trưởng phòng' },
    ]);
    const events = await approveAndCollect(head, 'h1');
    expect(events[0]?.payload).toMatchObject({ assigneeUserIds: ['a1'], assignments: [], actorName: 'Lê C' });
  });

  it('chế độ tất cả phải duyệt: không báo (người còn lại vẫn phải duyệt), kể cả lượt duyệt cuối', async () => {
    const { approveAndCollect } = await setup('all', twoUsers);
    expect(await approveAndCollect(first, 'a1')).toEqual([]);
    expect(await approveAndCollect(second, 'a2')).toEqual([]);
  });

  it('bước chỉ có một người duyệt: không báo', async () => {
    const { approveAndCollect } = await setup(undefined, [twoUsers[0] as CreateProcedureStepInput['assignments'][number]]);
    expect(await approveAndCollect(first, 'a1')).toEqual([]);
  });

  it('phát lại cùng cặp trước/sau không sinh thêm sự kiện mới so với lần đầu (khoá theo lượt duyệt)', async () => {
    const { approveAndCollect, snapshot } = await setup(undefined, twoUsers);
    const events = await approveAndCollect(first, 'a1');
    const after = await snapshot();
    expect(procedureNotificationEvents([after], [after]).filter((e) => e.type === PROCEDURE_APPROVAL_NOT_REQUIRED)).toEqual([]);
    expect(events[0]?.payload.approvalId).toBe(after.activity.find((entry) => entry.action === 'approve')?.id);
  });
});
