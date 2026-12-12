import type {
  CreateProcedureStepInput,
  ProcedureApprovalMode,
  ProcedureInstance,
} from '@enterprise-platform/contracts-procedure-engine';
import type { ProcedureActor } from '../domain/procedure-authorization.js';
import { InMemoryProcedureStore } from '../infrastructure/in-memory-procedure-store.js';
import { procedureNotificationEvents } from '../infrastructure/procedure-notification-events.js';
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
  /** Duyệt một lần và trả MỌI sự kiện thông báo phát ra trong lần duyệt đó. */
  const approveAndCollect = async (actor: ProcedureActor, key: string) => {
    const before = await snapshot();
    await application.applyAction(actor, started.id, { action: 'approve', idempotencyKey: key });
    const after = await snapshot();
    return procedureNotificationEvents([before], [after]);
  };
  return { approveAndCollect, snapshot };
}

const twoUsers: CreateProcedureStepInput['assignments'] = [
  { role: 'A', subjectType: 'user', subjectId: first.userId, subjectLabel: 'Nguyễn A' },
  { role: 'A', subjectType: 'user', subjectId: second.userId, subjectLabel: 'Trần B' },
];

describe('Nhiều người cùng được giao duyệt một bước: một người duyệt xong thì những người còn lại KHÔNG nhận thông báo nào thêm', () => {
  const NOT_REQUIRED = 'procedure.approval.not_required';

  it('một người duyệt đủ: không có thông báo "không cần duyệt nữa" cho người còn lại; việc gỡ thông báo "đến lượt" của họ đi theo sự kiện hồ sơ sang lượt mới / kết thúc', async () => {
    const { approveAndCollect } = await setup(undefined, twoUsers);
    const events = await approveAndCollect(first, 'a1');
    expect(events.map((event) => event.type)).not.toContain(NOT_REQUIRED);
    // Pha đóng làm hồ sơ kết thúc: sự kiện này là mốc để module thông báo gỡ "Đến lượt bạn xử lý" của người duyệt còn lại.
    expect(events.map((event) => event.type)).toContain('procedure.instance.completed');
  });

  it('suất theo chức danh hay người gán thẳng: cũng không có thông báo cho người còn lại', async () => {
    const { approveAndCollect } = await setup(undefined, [
      twoUsers[0] as CreateProcedureStepInput['assignments'][number],
      { role: 'A', subjectType: 'position', subjectId: 'pos-head', subjectLabel: 'Trưởng phòng' },
    ]);
    expect((await approveAndCollect(head, 'h1')).map((event) => event.type)).not.toContain(NOT_REQUIRED);
  });

  it('chế độ tất cả phải duyệt hoặc bước một người duyệt: không có thông báo này ở bất kỳ lượt nào', async () => {
    const all = await setup('all', twoUsers);
    expect((await all.approveAndCollect(first, 'a1')).map((event) => event.type)).not.toContain(NOT_REQUIRED);
    expect((await all.approveAndCollect(second, 'a2')).map((event) => event.type)).not.toContain(NOT_REQUIRED);
    const single = await setup(undefined, [twoUsers[0] as CreateProcedureStepInput['assignments'][number]]);
    expect((await single.approveAndCollect(first, 'a1')).map((event) => event.type)).not.toContain(NOT_REQUIRED);
  });
});
