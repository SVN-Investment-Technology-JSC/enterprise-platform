import type { CreateProcedureDefinitionRequest } from '@enterprise-platform/contracts-procedure-engine';
import { HttpException } from '@nestjs/common';
import type { ProcedureActor } from '../domain/procedure-authorization.js';
import { InMemoryProcedureStore } from '../infrastructure/in-memory-procedure-store.js';
import { ProcedureEngineApplication } from './procedure-engine.application.js';
import type { ProcedureClock, ProcedureIdGenerator } from './procedure-store.port.js';
import type { TenantLimitsGate } from './tenant-limits.port.js';

class FixedClock implements ProcedureClock {
  now(): Date {
    return new Date('2026-08-15T10:00:00.000Z');
  }
}
class SequentialIds implements ProcedureIdGenerator {
  private value = 0;
  next(): string {
    this.value += 1;
    return `generated-${this.value.toString().padStart(4, '0')}`;
  }
}

const actor: ProcedureActor = {
  tenantId: 'tenant-a',
  userId: 'user-superadmin',
  displayName: 'Quản trị hệ thống',
  canDesign: true,
  canDeleteDefinitions: true,
  canPublish: true,
  canCreateInstances: true,
  isOverride: true,
  membershipId: '20000000-0000-4000-8000-000000000001',
  organizationUnitIds: [],
  positionIds: [],
};

const WORKSPACE_LINK = { projectId: '0a0a0a0a-0000-4000-8000-00000000d001', projectCode: 'DA-TEST' };

function definitionInput(code = 'PROC-LIM'): CreateProcedureDefinitionRequest {
  return {
    code,
    name: 'Quy trình hạn mức',
    kind: 'process',
    category: 'technical',
    steps: [
      { key: 'REQUEST', order: 1, name: 'Lập đề nghị', assignments: [{ role: 'S', subjectType: 'user', subjectId: actor.userId }] },
      { key: 'APPROVE', order: 2, name: 'Phê duyệt', assignments: [{ role: 'A', subjectType: 'user', subjectId: actor.userId }] },
    ],
  };
}

/** Cổng giả ghi lại lời gọi; `refuse` chứa các khoá tài nguyên bị chặn bằng 402. */
function fakeGate(refuse: readonly string[] = []) {
  const calls: Array<{ tenantId: string; resourceKey: string; adding?: number }> = [];
  const gate: TenantLimitsGate = {
    async assertWithinLimit(tenantId, resourceKey, adding) {
      calls.push({ tenantId, resourceKey, adding });
      if (refuse.includes(resourceKey)) {
        throw new HttpException({ statusCode: 402, code: 'TENANT_LIMIT_EXCEEDED', resourceKey, message: 'Hết suất.' }, 402);
      }
    },
  };
  return { gate, calls };
}

function build(gate?: TenantLimitsGate) {
  const store = new InMemoryProcedureStore();
  const application = new ProcedureEngineApplication(
    store, new FixedClock(), new SequentialIds(),
    undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    gate,
  );
  return { application, store };
}

describe('Hạn mức quy trình theo gói', () => {
  it('procedure_definitions: 402 thì không tạo định nghĩa nào', async () => {
    const { gate, calls } = fakeGate(['procedure_definitions']);
    const { application } = build(gate);
    await expect(application.createDefinition(actor, definitionInput())).rejects.toMatchObject({ status: 402 });
    expect(calls).toEqual([{ tenantId: 'tenant-a', resourceKey: 'procedure_definitions', adding: undefined }]);
    // Kho trong bộ nhớ có sẵn vài quy trình mẫu; không có thêm quy trình nào có mã vừa gửi.
    expect((await application.getWorkspace(actor)).definitions.some((definition) => definition.code === 'PROC-LIM')).toBe(false);
  });

  it('procedure_definitions: chỉ tạo mới mới tính; sửa, công bố, mở lại bản nháp không hỏi hạn mức', async () => {
    const { gate, calls } = fakeGate();
    const { application } = build(gate);
    const draft = await application.createDefinition(actor, definitionInput());
    expect(calls).toHaveLength(1);
    const published = await application.publishDefinition(actor, draft.id);
    await application.reviseDefinition(actor, published.id);
    await application.updateDefinition(actor, draft.id, { ...definitionInput(), name: 'Tên khác' });
    await application.publishDefinition(actor, draft.id);
    expect(calls).toHaveLength(1);
  });

  it('procedure_instances_month: 402 thì không tạo hồ sơ', async () => {
    const free = fakeGate();
    const setupApp = build(free.gate);
    const draft = await setupApp.application.createDefinition(actor, definitionInput());
    const published = await setupApp.application.publishDefinition(actor, draft.id);

    const blocked = fakeGate(['procedure_instances_month']);
    // Dùng chung store: dựng lại ứng dụng trên cùng kho dữ liệu.
    const shared = new ProcedureEngineApplication(
      setupApp.store, new FixedClock(), new SequentialIds(),
      undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      blocked.gate,
    );
    await expect(
      shared.startInstance(actor, { workspaceLink: WORKSPACE_LINK, definitionId: published.id, title: 'Hồ sơ A', idempotencyKey: 'k-1' }),
    ).rejects.toMatchObject({ status: 402 });
    expect((await shared.getWorkspace(actor)).instances.some((instance) => instance.title === 'Hồ sơ A')).toBe(false);
  });

  it('procedure_instances_month: người dùng và luồng nội bộ (createInstance) đều đi qua cùng một điểm chặn', async () => {
    const free = fakeGate();
    const first = build(free.gate);
    const draft = await first.application.createDefinition(actor, definitionInput());
    const published = await first.application.publishDefinition(actor, draft.id);
    const blocked = fakeGate(['procedure_instances_month']);
    const app = new ProcedureEngineApplication(
      first.store, new FixedClock(), new SequentialIds(),
      undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      blocked.gate,
    );
    await expect(
      app.createInstance('tenant-a', { definitionId: published.id, idempotencyKey: 'ext-1', sourceType: 'maintenance', sourceId: 'x' } as never),
    ).rejects.toMatchObject({ status: 402, response: expect.objectContaining({ code: 'TENANT_LIMIT_EXCEEDED' }) });
    expect(blocked.calls.map((call) => call.resourceKey)).toEqual(['procedure_instances_month']);
  });

  it('gọi lại cùng khoá idempotency (hồ sơ đã có) không hỏi hạn mức và không bị chặn', async () => {
    const free = fakeGate();
    const first = build(free.gate);
    const draft = await first.application.createDefinition(actor, definitionInput());
    const published = await first.application.publishDefinition(actor, draft.id);
    const started = await first.application.startInstance(actor, { workspaceLink: WORKSPACE_LINK, definitionId: published.id, title: 'Hồ sơ A', idempotencyKey: 'k-9' });
    expect(free.calls.filter((call) => call.resourceKey === 'procedure_instances_month')).toHaveLength(1);

    const blocked = fakeGate(['procedure_instances_month']);
    const app = new ProcedureEngineApplication(
      first.store, new FixedClock(), new SequentialIds(),
      undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      blocked.gate,
    );
    const again = await app.startInstance(actor, { workspaceLink: WORKSPACE_LINK, definitionId: published.id, title: 'Hồ sơ A', idempotencyKey: 'k-9' });
    expect(again.id).toBe(started.id);
    expect(blocked.calls).toHaveLength(0);
  });

  it('hành vi cũ giữ nguyên khi không có cổng hạn mức hoặc cổng cho qua (không giới hạn / Platform lỗi)', async () => {
    for (const gate of [undefined, fakeGate().gate]) {
      const { application } = build(gate);
      const draft = await application.createDefinition(actor, definitionInput());
      const published = await application.publishDefinition(actor, draft.id);
      const started = await application.startInstance(actor, { workspaceLink: WORKSPACE_LINK, definitionId: published.id, title: 'Hồ sơ', idempotencyKey: 'k-1' });
      expect(started.status).toBe('running');
    }
  });
});
