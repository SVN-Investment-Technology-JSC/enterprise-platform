import type {
  CreateProcedureDefinitionRequest,
  ProcedureDefinition,
  ProcedureInstance,
} from '@enterprise-platform/contracts-procedure-engine';
import type { ProcedureActor } from '../domain/procedure-authorization.js';
import { buildInstanceProgress, instancesWithStepChange } from '../domain/procedure-progress.js';
import { InMemoryProcedureStore } from './in-memory-procedure-store.js';
import { procedureNotificationEvents } from './procedure-notification-events.js';
import { ProcedureEngineApplication } from '../application/procedure-engine.application.js';
import type { ProcedureClock, ProcedureIdGenerator } from '../application/procedure-store.port.js';

const TENANT = 'tenant-bao-tri';
const PHIEU = '0b0b0b0b-0000-4000-8000-000000000001';

class SteppingClock implements ProcedureClock {
  private tick = 0;
  now(): Date {
    this.tick += 1;
    return new Date(Date.UTC(2026, 10, 29, 8, 0, this.tick));
  }
}

class SequentialIds implements ProcedureIdGenerator {
  private value = 0;
  next(): string {
    this.value += 1;
    return `id-${this.value.toString().padStart(5, '0')}`;
  }
}

function person(userId: string, displayName: string, extra: Partial<ProcedureActor> = {}): ProcedureActor {
  return {
    tenantId: TENANT,
    userId,
    membershipId: userId,
    displayName,
    canDesign: false,
    canPublish: false,
    canCreateInstances: true,
    isOverride: false,
    organizationUnitIds: [],
    positionIds: [],
    ...extra,
  };
}

const designer = person('designer', 'Người thiết kế', { canDesign: true, canPublish: true, isOverride: true });
const technician = person('ky-thuat', 'Nguyễn Kỹ Thuật', { organizationUnitIds: ['to-ky-thuat'] });
const leader = person('to-truong', 'Lê Tổ Trưởng');
const manager = person('quan-ly', 'Trần Quản Lý');

/** Quy trình Bảo trì: bước thực hiện (E làm đầu việc, C kiểm) rồi bước quản lý xác nhận (vai A). */
function maintenanceDefinition(): CreateProcedureDefinitionRequest {
  return {
    code: 'BAO-TRI',
    name: 'Bảo trì thiết bị',
    kind: 'maintenance_linked',
    category: 'technical',
    steps: [
      {
        key: 'THUC_HIEN',
        order: 1,
        name: 'Thực hiện bảo trì',
        assignments: [
          { role: 'E', subjectType: 'organization_unit', subjectId: 'to-ky-thuat', subjectLabel: 'Tổ kỹ thuật', eTaskSource: 'manual' },
          { role: 'C', subjectType: 'user', subjectId: 'to-truong', subjectLabel: 'Tổ trưởng' },
        ],
      },
      {
        key: 'XAC_NHAN',
        order: 2,
        name: 'Quản lý xác nhận',
        assignments: [{ role: 'A', subjectType: 'user', subjectId: 'quan-ly', subjectLabel: 'Quản lý bảo trì' }],
      },
    ],
  };
}

async function setup(evidence?: Record<string, number>) {
  const store = new InMemoryProcedureStore();
  const application = new ProcedureEngineApplication(
    store,
    new SteppingClock(),
    new SequentialIds(),
    undefined,
    evidence
      ? { countForSubtask: async (_tenant, _instance, subtaskId) => evidence[subtaskId] ?? 0 }
      : undefined,
  );
  const draft = await application.createDefinition(designer, maintenanceDefinition());
  const definition: ProcedureDefinition = await application.publishDefinition(designer, draft.id);
  const open = (idempotencyKey: string, extra: Record<string, unknown> = {}) =>
    application.createInstance(TENANT, {
      definitionId: definition.id,
      title: 'Bảo trì định kỳ máy bơm',
      sourceType: 'maintenance_occurrence',
      sourceId: PHIEU,
      initiatedBy: technician.userId,
      initiatedByName: technician.displayName,
      idempotencyKey,
      ...extra,
    });
  return { store, application, definition, open };
}

/** Hoàn tất bước thực hiện: tổ kỹ thuật (E) xong rồi tổ trưởng (C) xác nhận, hồ sơ sang bước quản lý. */
async function finishExecution(application: ProcedureEngineApplication, instanceId: string, key: string) {
  await application.applyAction(technician, instanceId, { action: 'complete', idempotencyKey: `${key}-e` });
  await application.applyAction(leader, instanceId, { action: 'approve', idempotencyKey: `${key}-c` });
}

const snapshot = async (store: InMemoryProcedureStore) => (await store.read(TENANT)).instances;

describe('Quy trình cho phiếu Bảo trì', () => {
  describe('sự kiện step_changed', () => {
    it('phát cho hồ sơ maintenance_occurrence khi vừa tạo và khi đổi sang bước quản lý xác nhận', async () => {
      const { application, store, open } = await setup();
      const created = await open('maintenance:phieu-1:attempt-1');
      const afterCreate = await snapshot(store);
      expect(instancesWithStepChange([], afterCreate).map((item) => item.id)).toEqual([created.id]);

      await application.setSubtasks(technician, created.id, {
        items: [{ title: 'Kiểm tra dầu', weight: 100 }],
      });
      const withSubtask = await snapshot(store);
      // Phân rã đầu việc không đổi bước / pha: không phát.
      expect(instancesWithStepChange(afterCreate, withSubtask)).toEqual([]);

      const subtask = withSubtask[0].subtasks?.[0];
      await application.completeSubtask(technician, created.id, subtask?.id as string);
      await finishExecution(application, created.id, 'tv-1');
      const atConfirm = await snapshot(store);
      const changed = instancesWithStepChange(withSubtask, atConfirm);
      expect(changed.map((item) => item.id)).toEqual([created.id]);
      expect(changed[0].steps.find((item) => item.id === changed[0].currentStepId)?.name).toBe('Quản lý xác nhận');
    });

    it('không phát cho nguồn thủ công / nguồn lạ', async () => {
      const { application, store, definition } = await setup();
      await application.createInstance(TENANT, {
        definitionId: definition.id,
        title: 'Hồ sơ nguồn lạ',
        sourceType: 'nguon_la' as never,
        sourceId: PHIEU,
        initiatedBy: technician.userId,
        idempotencyKey: 'la-1',
      });
      expect(instancesWithStepChange([], await snapshot(store))).toEqual([]);
    });
  });

  describe('sự kiện procedure.instance.completed', () => {
    it('hồ sơ bị từ chối mang lý do, người từ chối và bước bị từ chối; chỉ phát một lần', async () => {
      const { application, store, open } = await setup();
      const created = await open('maintenance:phieu-1:attempt-1');
      await application.setSubtasks(technician, created.id, { items: [{ title: 'Kiểm tra dầu', weight: 100 }] });
      const subtaskId = (await snapshot(store))[0].subtasks?.[0].id as string;
      await application.completeSubtask(technician, created.id, subtaskId);
      await finishExecution(application, created.id, 'tv-1');
      const beforeReject = await snapshot(store);
      await application.applyAction(manager, created.id, {
        action: 'reject',
        comment: 'Chưa thay dầu đúng chủng loại.',
        idempotencyKey: 'tc-1',
      });
      const afterReject = await snapshot(store);

      const events = procedureNotificationEvents(beforeReject, afterReject).filter(
        (event) => event.type === 'procedure.instance.completed',
      );
      expect(events).toHaveLength(1);
      expect(events[0].payload).toMatchObject({
        instanceId: created.id,
        status: 'rejected',
        sourceType: 'maintenance_occurrence',
        sourceId: PHIEU,
        actorId: manager.userId,
        actorName: 'Trần Quản Lý',
        reason: 'Chưa thay dầu đúng chủng loại.',
        finalStepName: 'Quản lý xác nhận',
      });

      // Lưu lại hồ sơ đã kết thúc (không đổi trạng thái): không phát lại.
      expect(
        procedureNotificationEvents(afterReject, afterReject).filter((event) => event.type === 'procedure.instance.completed'),
      ).toEqual([]);
    });

    it('hồ sơ bị huỷ mang lý do huỷ; hồ sơ hoàn thành không có reason nhưng có người và bước cuối', async () => {
      const { application, store, open } = await setup();
      const cancelled = await open('maintenance:phieu-1:attempt-1');
      const beforeCancel = await snapshot(store);
      await application.cancelInstanceForService(TENANT, cancelled.id, {
        reason: 'Phiếu bị huỷ bên Bảo trì.',
        actorUserId: 'admin',
        actorName: 'Quản trị',
      });
      const [cancelEvent] = procedureNotificationEvents(beforeCancel, await snapshot(store)).filter(
        (event) => event.type === 'procedure.instance.completed',
      );
      expect(cancelEvent.payload).toMatchObject({
        status: 'cancelled',
        reason: 'Phiếu bị huỷ bên Bảo trì.',
        actorName: 'Quản trị',
      });

      const done = await open('maintenance:phieu-2:attempt-1', { sourceId: '0b0b0b0b-0000-4000-8000-000000000002' });
      await finishExecution(application, done.id, 'ok-1');
      const beforeDone = await snapshot(store);
      await application.applyAction(manager, done.id, { action: 'approve', idempotencyKey: 'ok-2' });
      const [doneEvent] = procedureNotificationEvents(beforeDone, await snapshot(store)).filter(
        (event) => event.type === 'procedure.instance.completed' && event.aggregateId === done.id,
      );
      expect(doneEvent.payload).toMatchObject({
        status: 'completed',
        actorName: 'Trần Quản Lý',
        finalStepName: 'Quản lý xác nhận',
      });
      expect(doneEvent.payload).not.toHaveProperty('reason');
    });
  });

  describe('API tiến độ nội bộ', () => {
    it('trả đầu việc, nhãn người phụ trách, người hoàn thành và số bước đã xong', async () => {
      const { application, store, open } = await setup();
      const created = await open('maintenance:phieu-1:attempt-1');
      await application.setSubtasks(technician, created.id, {
        items: [
          { title: 'Kiểm tra dầu', weight: 50 },
          { title: 'Vệ sinh lọc', weight: 50 },
        ],
      });
      const [first] = (await snapshot(store))[0].subtasks as NonNullable<ProcedureInstance['subtasks']>;
      await application.completeSubtask(technician, created.id, first.id);

      const progress = await application.getInstanceProgressForService(TENANT, created.id);
      expect(progress.steps[0]).toMatchObject({ name: 'Thực hiện bảo trì', assigneeLabel: 'Tổ kỹ thuật' });
      expect(progress.steps[0]).not.toHaveProperty('completedByName');
      expect(progress.steps[1]).toMatchObject({ name: 'Quản lý xác nhận', assigneeLabel: 'Quản lý bảo trì' });
      expect(progress.subtasks).toEqual([
        {
          id: first.id,
          title: 'Kiểm tra dầu',
          done: true,
          doneAt: expect.any(String),
          doneByName: 'Nguyễn Kỹ Thuật',
          status: 'completed',
          weight: 50,
          stepName: 'Thực hiện bảo trì',
          assignedByName: 'Nguyễn Kỹ Thuật',
        },
        {
          id: expect.any(String),
          title: 'Vệ sinh lọc',
          done: false,
          status: 'open',
          weight: 50,
          stepName: 'Thực hiện bảo trì',
          assignedByName: 'Nguyễn Kỹ Thuật',
        },
      ]);
      expect(progress.progress).toMatchObject({ completed: 0, total: 2, isEstimate: false });
      expect(progress).not.toHaveProperty('rejection');

      await application.completeSubtask(technician, created.id, (await snapshot(store))[0].subtasks?.[1].id as string);
      await finishExecution(application, created.id, 'tv-1');
      const atConfirm = await application.getInstanceProgressForService(TENANT, created.id);
      expect(atConfirm.currentStepName).toBe('Quản lý xác nhận');
      expect(atConfirm.steps[0]).toMatchObject({ status: 'completed', completedByName: 'Lê Tổ Trưởng' });
      expect(atConfirm.progress?.completed).toBe(1);
    });

    it('đầu việc đã huỷ vẫn nằm trong danh sách với status cancelled; hồ sơ không có đầu việc thì vắng subtasks', async () => {
      const { application, store, open } = await setup();
      const bare = await open('maintenance:phieu-1:attempt-1');
      const bareProgress = await application.getInstanceProgressForService(TENANT, bare.id);
      expect(bareProgress).not.toHaveProperty('subtasks');
      expect(bareProgress).not.toHaveProperty('plannedTasks');

      await application.setSubtasks(technician, bare.id, {
        items: [
          { title: 'Giữ lại', weight: 50 },
          { title: 'Bỏ đi', weight: 50 },
        ],
      });
      const dropped = (await snapshot(store))[0].subtasks?.[1].id as string;
      await application.cancelSubtask(technician, bare.id, dropped);
      const progress = await application.getInstanceProgressForService(TENANT, bare.id);
      expect(progress.subtasks?.map((item) => [item.title, item.status, item.done])).toEqual([
        ['Giữ lại', 'open', false],
        ['Bỏ đi', 'cancelled', false],
      ]);
      // Số bước đã xong / tổng không phụ thuộc đầu việc.
      expect(progress.progress).toMatchObject({ completed: 0, total: 2 });
    });

    it('đủ trường mới: người được giao, hạn, khối lượng, bước, người giao và số tệp minh chứng', async () => {
      const { application, store, open } = await setup();
      const created = await open('maintenance:phieu-1:attempt-1');
      const due = '2026-12-05T09:00:00.000Z';
      await application.setSubtasks(technician, created.id, {
        items: [
          { title: 'Kiểm tra dầu', weight: 60, assigneeId: 'u-1', assigneeName: ' Phạm Thợ ', dueAt: due },
          { title: 'Vệ sinh lọc', weight: 40 },
        ],
      });
      const [a, b] = (await snapshot(store))[0].subtasks as NonNullable<ProcedureInstance['subtasks']>;
      const instance = (await snapshot(store))[0];
      const progress = buildInstanceProgress(instance, new Map([[a.id, 2]]));
      expect(progress.subtasks?.[0]).toEqual({
        id: a.id,
        title: 'Kiểm tra dầu',
        done: false,
        status: 'open',
        assigneeId: 'u-1',
        assigneeName: 'Phạm Thợ',
        weight: 60,
        dueAt: due,
        stepName: 'Thực hiện bảo trì',
        assignedByName: 'Nguyễn Kỹ Thuật',
        evidenceCount: 2,
      });
      expect(progress.subtasks?.[1]).not.toHaveProperty('evidenceCount');
      expect(progress.subtasks?.[1]).not.toHaveProperty('assigneeId');
      expect(progress.subtasks?.[1]).not.toHaveProperty('dueAt');
      expect(b.title).toBe('Vệ sinh lọc');
    });

    it('evidenceCount lấy từ kho tệp theo từng đầu việc (không huỷ); không có kho tệp thì vắng', async () => {
      const evidence: Record<string, number> = {};
      const { application, store, open } = await setup(evidence);
      const created = await open('maintenance:phieu-1:attempt-1');
      await application.setSubtasks(technician, created.id, {
        items: [
          { title: 'Một', weight: 50 },
          { title: 'Hai', weight: 50 },
        ],
      });
      evidence[(await snapshot(store))[0].subtasks?.[0].id as string] = 3;
      const progress = await application.getInstanceProgressForService(TENANT, created.id);
      expect(progress.subtasks?.map((item) => item.evidenceCount)).toEqual([3, 0]);

      const plain = await setup();
      const bare = await plain.open('maintenance:phieu-9:attempt-1', { sourceId: '0b0b0b0b-0000-4000-8000-000000000009' });
      await plain.application.setSubtasks(technician, bare.id, { items: [{ title: 'Một', weight: 100 }] });
      const noStore = await plain.application.getInstanceProgressForService(TENANT, bare.id);
      expect(noStore.subtasks?.[0]).not.toHaveProperty('evidenceCount');
    });

    it('plannedTasks: có khi bước E có mẫu mà chưa phân rã; mất sau khi lưu phân rã', async () => {
      const store = new InMemoryProcedureStore();
      const application = new ProcedureEngineApplication(store, new SteppingClock(), new SequentialIds());
      const draft = await application.createDefinition(designer, maintenanceDefinition());
      const definition = await application.publishDefinition(designer, draft.id);
      const created = await application.createInstance(TENANT, {
        definitionId: definition.id,
        title: 'Bảo trì máy bơm',
        sourceType: 'maintenance_occurrence',
        sourceId: PHIEU,
        initiatedBy: technician.userId,
        initiatedByName: technician.displayName,
        idempotencyKey: 'maintenance:phieu-1:attempt-1',
      });
      expect(await application.getInstanceProgressForService(TENANT, created.id)).not.toHaveProperty('plannedTasks');

      // Đóng băng mẫu 3 đầu việc lên vai E của bước hiện tại (như bản sao theo thiết bị).
      await store.transaction(TENANT, (state) => {
        const instance = state.instances.find((item) => item.id === created.id) as ProcedureInstance;
        const e = instance.steps[0].assignments.find((assignment) => assignment.role === 'E');
        if (e) e.eTaskConfig = { taskTemplate: [{ title: 'A' }, { title: 'B' }, { title: 'C' }] };
        return undefined;
      });
      const planned = await application.getInstanceProgressForService(TENANT, created.id);
      expect(planned.plannedTasks).toEqual({ stepName: 'Thực hiện bảo trì', count: 3 });

      await application.setSubtasks(technician, created.id, { items: [{ title: 'A', weight: 100 }] });
      expect(await application.getInstanceProgressForService(TENANT, created.id)).not.toHaveProperty('plannedTasks');

      // Bước E chưa xong ở phía sau (chưa tới lượt) cũng được nhắc; hồ sơ không còn chạy thì không.
      const instance = (await snapshot(store))[0];
      instance.steps[1].assignments.push({
        id: 'e-2',
        role: 'E',
        subjectType: 'user',
        subjectId: 'u-2',
        eTaskConfig: { taskTemplate: [{ title: 'X' }, { title: 'Y' }] },
      });
      expect(buildInstanceProgress(instance).plannedTasks).toEqual({ stepName: 'Quản lý xác nhận', count: 2 });
      expect(buildInstanceProgress({ ...instance, status: 'completed' })).not.toHaveProperty('plannedTasks');
    });

    it('hồ sơ bị từ chối trả rejection (lý do, người, thời điểm, bước); hồ sơ huỷ cũng vậy', async () => {
      const { application, open } = await setup();
      const created = await open('maintenance:phieu-1:attempt-1');
      await finishExecution(application, created.id, 'tv-1');
      await application.applyAction(manager, created.id, {
        action: 'reject',
        comment: 'Thiếu ảnh nghiệm thu.',
        idempotencyKey: 'tc-1',
      });
      const rejected = await application.getInstanceProgressForService(TENANT, created.id);
      expect(rejected.status).toBe('rejected');
      expect(rejected.rejection).toEqual({
        reason: 'Thiếu ảnh nghiệm thu.',
        byName: 'Trần Quản Lý',
        at: expect.any(String),
        stepName: 'Quản lý xác nhận',
      });

      const other = await open('maintenance:phieu-2:attempt-1', { sourceId: '0b0b0b0b-0000-4000-8000-000000000002' });
      await application.cancelInstanceForService(TENANT, other.id, { reason: 'Phiếu bị huỷ.', actorName: 'Quản trị' });
      const cancelled = await application.getInstanceProgressForService(TENANT, other.id);
      expect(cancelled.rejection).toMatchObject({ reason: 'Phiếu bị huỷ.', byName: 'Quản trị' });
    });

    it('giữ nguyên các trường cũ HRM đang dùng', async () => {
      const { application, open } = await setup();
      const created = await open('maintenance:phieu-1:attempt-1');
      const progress = await application.getInstanceProgressForService(TENANT, created.id);
      expect(progress).toMatchObject({
        instanceId: created.id,
        status: 'running',
        currentStepName: 'Thực hiện bảo trì',
        currentAssigneeName: 'Tổ kỹ thuật',
      });
      expect(progress.steps[0]).toEqual(
        expect.objectContaining({ id: expect.any(String), order: 1, roleTitle: expect.any(String), currentRoleStage: 'E' }),
      );
      expect(Array.isArray(progress.activity)).toBe(true);
    });
  });

  describe('mở hồ sơ mới cho cùng một phiếu (gửi lại lần 2)', () => {
    it('hồ sơ trước bị từ chối: mở được hồ sơ mới cùng sourceType/sourceId với khoá idempotency mới', async () => {
      const { application, store, open } = await setup();
      const first = await open('maintenance:phieu-1:attempt-1');
      await finishExecution(application, first.id, 'tv-1');
      await application.applyAction(manager, first.id, { action: 'reject', comment: 'Làm lại.', idempotencyKey: 'tc-1' });

      const second = await open('maintenance:phieu-1:attempt-2');
      expect(second.id).not.toBe(first.id);
      const instances = await snapshot(store);
      expect(instances.filter((item) => item.sourceId === PHIEU && item.sourceType === 'maintenance_occurrence')).toHaveLength(2);
      expect(instances.find((item) => item.id === second.id)?.status).toBe('running');
      expect(instances.find((item) => item.id === first.id)?.status).toBe('rejected');

      // Gọi lại đúng khoá cũ: trả lại hồ sơ cũ, không mở thêm (idempotent).
      expect((await open('maintenance:phieu-1:attempt-2')).id).toBe(second.id);
      expect(await snapshot(store)).toHaveLength(2);
    });
  });
});
