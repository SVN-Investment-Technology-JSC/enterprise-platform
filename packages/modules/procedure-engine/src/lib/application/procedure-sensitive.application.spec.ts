import type { CreateProcedureDefinitionRequest } from '@enterprise-platform/contracts-procedure-engine';
import type { ProcedureActor } from '../domain/procedure-authorization.js';
import { InMemoryProcedureStore } from '../infrastructure/in-memory-procedure-store.js';
import { ProcedureEngineApplication } from './procedure-engine.application.js';
import type { ProcedureClock, ProcedureIdGenerator } from './procedure-store.port.js';

class FixedClock implements ProcedureClock {
  now(): Date {
    return new Date('2026-12-10T08:00:00.000Z');
  }
}

class SequentialIds implements ProcedureIdGenerator {
  private value = 0;
  next(): string {
    this.value += 1;
    return `id-${this.value.toString().padStart(5, '0')}`;
  }
}

const TEST_WORKSPACE_LINK = { projectId: '0a0a0a0a-0000-4000-8000-00000000d001', projectCode: 'DA-TEST' };

const person = (userId: string, extra: Partial<ProcedureActor> = {}): ProcedureActor => ({
  tenantId: 'tenant-sensitive',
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
});

const admin = person('admin', { canDesign: true, canPublish: true, isOverride: true });
const employee = person('nhan-vien');
const approver = person('truong-phong');

const input: CreateProcedureDefinitionRequest = {
  code: 'DE-NGHI-CHI',
  name: 'Đề nghị chi',
  kind: 'process',
  category: 'finance',
  attributes: [
    { id: '', code: 'so_tien', name: 'Số tiền', type: 'money', required: true },
    { id: '', code: 'ly_do', name: 'Lý do', type: 'text', required: false },
  ],
  steps: [
    { key: 'LAP', order: 1, name: 'Lập', assignments: [{ role: 'S', subjectType: 'user', subjectId: employee.userId }] },
    { key: 'DUYET', order: 2, name: 'Duyệt', assignments: [{ role: 'A', subjectType: 'user', subjectId: approver.userId }] },
  ],
};

describe('Che số tiền trên hồ sơ theo procedure.instance.read_sensitive', () => {
  async function setup() {
    const application = new ProcedureEngineApplication(new InMemoryProcedureStore(), new FixedClock(), new SequentialIds());
    const draft = await application.createDefinition(admin, input);
    const definition = await application.publishDefinition(admin, draft.id);
    const started = await application.startInstance(employee, {
      workspaceLink: TEST_WORKSPACE_LINK,
      definitionId: definition.id,
      title: 'Đề nghị chi 5 triệu',
      idempotencyKey: 'sens-1',
      processAttributeValues: { so_tien: { type: 'money', value: 5_000_000 }, ly_do: { type: 'text', value: 'Mua vật tư' } },
    });
    return { application, id: started.id };
  }

  const seen = async (application: ProcedureEngineApplication, id: string, actor: ProcedureActor) =>
    (await application.getWorkspace(actor)).instances.find((item) => item.id === id);

  it('người đọc toàn bộ (read_all) thiếu read_sensitive: không thấy số tiền, vẫn thấy lý do', async () => {
    const { application, id } = await setup();
    const reader = person('ke-toan-xem', { canReadAllInstances: true, canReadSensitive: false });
    const instance = await seen(application, id, reader);
    expect(instance).toBeDefined();
    expect(instance?.sensitiveRedacted).toBe(true);
    expect(instance?.attributeValues).not.toHaveProperty(['process:so_tien']);
    expect(instance?.attributeValues?.['process:ly_do']?.value).toEqual({ type: 'text', value: 'Mua vật tư' });
  });

  it('có read_sensitive: thấy số tiền', async () => {
    const { application, id } = await setup();
    const reader = person('ke-toan-xem', { canReadAllInstances: true, canReadSensitive: true });
    const instance = await seen(application, id, reader);
    expect(instance?.sensitiveRedacted).toBeUndefined();
    expect(instance?.attributeValues?.['process:so_tien']?.value).toEqual({ type: 'money', value: 5_000_000 });
  });

  it('người khởi tạo và người duyệt (vai A) thiếu quyền vẫn thấy số tiền họ xử lý', async () => {
    const { application, id } = await setup();
    for (const actor of [employee, approver]) {
      const instance = await seen(application, id, { ...actor, canReadSensitive: false });
      expect(instance?.attributeValues?.['process:so_tien']?.value).toEqual({ type: 'money', value: 5_000_000 });
    }
  });

  it('không làm hỏng dữ liệu trong kho: người có quyền sau đó vẫn thấy đủ', async () => {
    const { application, id } = await setup();
    await seen(application, id, person('x', { canReadAllInstances: true, canReadSensitive: false }));
    const full = await seen(application, id, person('y', { canReadAllInstances: true, canReadSensitive: true }));
    expect(full?.attributeValues?.['process:so_tien']).toBeDefined();
  });
});
