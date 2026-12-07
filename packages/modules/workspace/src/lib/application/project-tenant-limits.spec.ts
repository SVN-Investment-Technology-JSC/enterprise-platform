import type { Project } from '@enterprise-platform/contracts-workspace';
import { HttpException } from '@nestjs/common';
import { createProjectWithInitialTasks } from './project-initial-tasks.js';
import { ProjectDeletionService } from './project-deletion.service.js';
import { ProjectService } from './project.service.js';
import type { TenantLimitsGate } from './tenant-limits.port.js';
import type { WorkItemService } from './work-item.service.js';
import type { WorkspaceActor } from './workspace.application.js';
import type { WorkspaceStore } from './workspace-store.port.js';

const admin: WorkspaceActor = {
  tenantId: 't1',
  userId: 'admin',
  displayName: 'Quản trị',
  isTenantAdmin: true,
  canManage: true,
  canWriteTasks: true,
  canWriteDocuments: true,
  canDeleteDocuments: true,
};

const project = (patch: Partial<Project> = {}): Project =>
  ({
    id: 'p1',
    code: 'DA-0001',
    name: 'Dự án thử',
    status: 'active',
    ownerUserId: 'admin',
    progressPercent: 0,
    progressMethod: 'weighted',
    metadata: {},
    createdBy: 'admin',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...patch,
  }) as Project;

/** Cổng giả: `refuse` là các khoá tài nguyên bị chặn 402. */
function fakeGate(refuse: readonly string[] = []) {
  const calls: string[] = [];
  const gate: TenantLimitsGate = {
    async assertWithinLimit(_tenantId, resourceKey) {
      calls.push(resourceKey);
      if (refuse.includes(resourceKey)) {
        throw new HttpException({ statusCode: 402, code: 'TENANT_LIMIT_EXCEEDED', resourceKey, message: 'Hết suất dự án.' }, 402);
      }
    },
  };
  return { gate, calls };
}

function build(gate?: TenantLimitsGate, existing: Project | undefined = project()) {
  const writes: string[] = [];
  const store = {
    project: {
      findByCode: async () => undefined,
      findById: async () => existing,
      findByIdIncludingDeleted: async () => existing,
      create: async () => {
        writes.push('create');
        return project({ id: 'p-new' });
      },
      update: async (_t: string, _id: string, patch: { status?: string }) => {
        writes.push(`update:${patch.status ?? ''}`);
        return project({ ...(patch as Partial<Project>) });
      },
      restore: async () => {
        writes.push('restore');
        return project();
      },
    },
    member: { roleOf: async () => 'owner' },
    settings: { get: async () => undefined },
  } as unknown as WorkspaceStore;
  const projects = new ProjectService(store, undefined, undefined, undefined, undefined, gate);
  return { projects, store, writes };
}

describe('Hạn mức dự án theo gói', () => {
  it('tạo dự án kiểm cả projects_total và projects_month trước khi ghi', async () => {
    const { gate, calls } = fakeGate();
    const { projects, writes } = build(gate);
    await projects.create(admin, { name: 'Dự án mới', code: 'DA-9' } as never);
    expect(calls).toEqual(['projects_total', 'projects_month']);
    expect(writes).toEqual(['create']);
  });

  it.each(['projects_total', 'projects_month'])('402 ở %s: không ghi dự án và không tạo việc khởi tạo', async (blockedKey) => {
    const { gate } = fakeGate([blockedKey]);
    const { projects, writes } = build(gate);
    const createItem = jest.fn();
    await expect(
      createProjectWithInitialTasks(projects, { create: createItem } as unknown as WorkItemService, admin, { name: 'Dự án mới', code: 'DA-9', initialTasks: ['A'] } as never),
    ).rejects.toMatchObject({ status: 402, response: expect.objectContaining({ resourceKey: blockedKey }) });
    expect(writes).toEqual([]);
    expect(createItem).not.toHaveBeenCalled();
  });

  it('không có cổng (hành vi cũ) hoặc cổng cho qua: tạo dự án như trước', async () => {
    for (const gate of [undefined, fakeGate().gate]) {
      const { projects, writes } = build(gate);
      await expect(projects.create(admin, { name: 'Dự án mới', code: 'DA-9' } as never)).resolves.toBeDefined();
      expect(writes).toEqual(['create']);
    }
  });

  it('đưa dự án đã huỷ trở lại làm việc tính projects_total; không tính khi huỷ hay sửa thường', async () => {
    const cancelled = fakeGate(['projects_total']);
    const reopen = build(cancelled.gate, project({ status: 'cancelled' }));
    await expect(reopen.projects.update(admin, 'p1', { status: 'active' })).rejects.toMatchObject({ status: 402 });
    expect(reopen.writes).toEqual([]);

    const ordinary = fakeGate(['projects_total']);
    const active = build(ordinary.gate, project({ status: 'active' }));
    await expect(active.projects.update(admin, 'p1', { status: 'on_hold' as never })).resolves.toBeDefined();
    expect(ordinary.calls).toEqual([]);
  });

  it('khôi phục từ Thùng rác: dự án chưa huỷ tính projects_total, 402 thì không khôi phục; dự án đã huỷ thì không tính', async () => {
    const blocked = fakeGate(['projects_total']);
    const live = build(blocked.gate, project({ status: 'active', deletedAt: '2026-02-01T00:00:00.000Z' } as never));
    const deletion = new ProjectDeletionService(live.store, live.projects);
    await expect(deletion.restore(admin, 'p1')).rejects.toMatchObject({ status: 402 });
    expect(live.writes).toEqual([]);

    const ok = fakeGate(['projects_total']);
    const cancelledDeleted = build(ok.gate, project({ status: 'cancelled', deletedAt: '2026-02-01T00:00:00.000Z' } as never));
    await new ProjectDeletionService(cancelledDeleted.store, cancelledDeleted.projects).restore(admin, 'p1');
    expect(cancelledDeleted.writes).toEqual(['restore']);
    expect(ok.calls).toEqual([]);
  });
});
