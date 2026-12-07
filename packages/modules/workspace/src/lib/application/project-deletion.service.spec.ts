import type { ExternalReference, Project } from '@enterprise-platform/contracts-workspace';
import { ProjectDeletionService } from './project-deletion.service.js';
import { ProjectService } from './project.service.js';
import type { ExternalReferenceReader } from './external-reference.port.js';
import type { ProjectExtrasReader } from './report-center/report-center.port.js';
import type { WorkspaceActor } from './workspace.application.js';
import type { WorkspaceStore } from './workspace-store.port.js';

const baseActor: WorkspaceActor = {
  tenantId: 't1',
  userId: 'owner',
  displayName: 'Chủ nhiệm',
  isTenantAdmin: false,
  canManage: false,
  canWriteTasks: true,
  canCancelProjects: true,
  canWriteDocuments: true,
  canDeleteDocuments: false,
};
const admin: WorkspaceActor = { ...baseActor, userId: 'admin', isTenantAdmin: true };

function project(patch: Partial<Project> = {}): Project {
  return {
    id: 'p1',
    code: 'DA-0001',
    name: 'Dự án thử',
    status: 'cancelled',
    ownerUserId: 'owner',
    progressPercent: 0,
    progressMethod: 'weighted',
    metadata: {},
    createdBy: 'owner',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...patch,
  } as Project;
}

interface Setup {
  readonly project?: Project;
  readonly role?: string;
  readonly contracts?: { code: string; name: string }[];
  readonly refs?: Partial<ExternalReference>[];
  readonly vouchers?: unknown;
  readonly issues?: unknown;
  readonly procedure?: ReadonlyMap<string, { externalId: string; status?: string }> | 'throw';
}

function build(setup: Setup = {}) {
  const calls: string[] = [];
  const current = 'project' in setup ? setup.project : project();
  const store = {
    project: {
      findById: async () => (current?.deletedAt ? undefined : current),
      findByIdIncludingDeleted: async () => current,
      deletionFacts: async () => ({
        activeContracts: setup.contracts ?? [],
        workItemCount: 4,
        memberCount: 1,
        documentCount: 0,
      }),
      softDelete: async (_t: string, id: string, input: { actorUserId: string; reason: string }) => {
        calls.push(`softDelete:${id}:${input.actorUserId}:${input.reason}`);
        return { ...current, deletedAt: '2026-12-07T00:00:00.000Z' };
      },
      restore: async (_t: string, id: string, by: string) => {
        calls.push(`restore:${id}:${by}`);
        return { ...current, deletedAt: undefined };
      },
      listDeleted: async () => ({ items: [], total: 0 }),
    },
    member: { roleOf: async () => ('role' in setup ? setup.role : 'owner') },
    externalRef: { listByProject: async () => (setup.refs ?? []) as ExternalReference[] },
    settings: { get: async () => undefined },
  } as unknown as WorkspaceStore;
  const extras: ProjectExtrasReader = {
    vouchers: async () =>
      (setup.vouchers ?? { byProject: new Map() }) as Awaited<ReturnType<ProjectExtrasReader['vouchers']>>,
    materialIssues: async () =>
      (setup.issues ?? { byProject: new Map() }) as Awaited<ReturnType<ProjectExtrasReader['materialIssues']>>,
  };
  const external: ExternalReferenceReader = {
    read: async () => {
      if (setup.procedure === 'throw') throw new Error('down');
      return (setup.procedure ?? new Map()) as ReturnType<ExternalReferenceReader['read']> extends Promise<infer R>
        ? R
        : never;
    },
  };
  const projects = new ProjectService(store);
  return { service: new ProjectDeletionService(store, projects, extras, external), calls };
}

const input = { reason: 'Nhập nhầm dự án', confirmCode: 'DA-0001' };

describe('ProjectDeletionService', () => {
  it('xoá được dự án đã huỷ, ghi lý do và người xoá', async () => {
    const { service, calls } = build();
    const result = await service.delete(baseActor, 'p1', input, 'token');
    expect(result.deletedAt).toBeDefined();
    expect(calls).toEqual(['softDelete:p1:owner:Nhập nhầm dự án']);
  });

  it('từ chối dự án chưa huỷ (phải huỷ trước)', async () => {
    const { service, calls } = build({ project: project({ status: 'active' }) });
    await expect(service.delete(baseActor, 'p1', input, 'token')).rejects.toMatchObject({
      code: 'PROJECT_DELETE_BLOCKED',
      statusCode: 409,
    });
    expect(calls).toEqual([]);
    const check = await service.check(baseActor, 'p1', 'token');
    expect(check.canDelete).toBe(false);
    expect(check.blockers[0]?.key).toBe('status');
  });

  it('bắt buộc lý do và mã xác nhận đúng', async () => {
    const { service, calls } = build();
    await expect(service.delete(baseActor, 'p1', { reason: '  ', confirmCode: 'DA-0001' }, 't')).rejects.toMatchObject({
      code: 'VALIDATION',
    });
    await expect(service.delete(baseActor, 'p1', { reason: 'x', confirmCode: 'da-0001' }, 't')).rejects.toMatchObject({
      code: 'VALIDATION',
    });
    expect(calls).toEqual([]);
  });

  it('quyền: người không có quyền huỷ dự án hoặc không phải chủ nhiệm bị từ chối; quản trị tenant được', async () => {
    const noCancel = build();
    await expect(
      noCancel.service.delete({ ...baseActor, canCancelProjects: false }, 'p1', input, 't'),
    ).rejects.toMatchObject({ statusCode: 403 });
    const manager = build({ role: 'manager' });
    await expect(manager.service.delete(baseActor, 'p1', input, 't')).rejects.toMatchObject({ statusCode: 403 });
    const outsider = build({ role: undefined });
    await expect(outsider.service.delete(baseActor, 'p1', input, 't')).rejects.toMatchObject({ statusCode: 403 });
    const byAdmin = build({ role: undefined });
    await expect(byAdmin.service.delete(admin, 'p1', input, 't')).resolves.toBeDefined();
  });

  it('dự án đã xoá hoặc không có thì 404', async () => {
    const gone = build({ project: project({ deletedAt: '2026-12-01T00:00:00.000Z' }) });
    await expect(gone.service.delete(admin, 'p1', input, 't')).rejects.toMatchObject({ statusCode: 404 });
    const missing = build({ project: undefined });
    await expect(missing.service.delete(admin, 'p1', input, 't')).rejects.toMatchObject({ statusCode: 404 });
  });

  it('chặn khi còn hợp đồng hiệu lực, CRM đang hiệu lực, quy trình đang chạy, phiếu đã ghi sổ, vật tư xuất kho', async () => {
    const { service, calls } = build({
      contracts: [{ code: 'HD-1', name: 'Hợp đồng' }],
      refs: [
        { moduleKey: 'crm', externalId: 'c1', externalCode: 'DB-9', cachedStatus: 'ACTIVE' },
        { moduleKey: 'crm', externalId: 'c2', cachedStatus: 'CANCELLED' },
        { moduleKey: 'procedure-engine', externalId: 'pi1', externalCode: 'QT-1', cachedStatus: 'completed' },
      ],
      procedure: new Map([['pi1', { externalId: 'pi1', status: 'running' }]]),
      vouchers: {
        byProject: new Map([
          [
            'p1',
            {
              vouchers: [
                { kind: 'PAYMENT', code: 'PC-1', status: 'APPROVED', date: '', content: '', amount: 1 },
                { kind: 'PAYMENT', code: 'PC-2', status: 'DRAFT', date: '', content: '', amount: 1 },
              ],
            },
          ],
        ]),
      },
      issues: {
        byProject: new Map([
          ['p1', [{ code: 'PX-1', status: 'POSTED', date: '', warehouse: '', lines: [] }]],
        ]),
      },
    });
    const check = await service.check(baseActor, 'p1', 'token');
    expect(check.canDelete).toBe(false);
    expect(check.blockers.map((blocker) => blocker.key).sort()).toEqual(
      ['contract', 'crm', 'finance', 'inventory', 'procedure'].sort(),
    );
    await expect(service.delete(baseActor, 'p1', input, 'token')).rejects.toMatchObject({
      code: 'PROJECT_DELETE_BLOCKED',
      details: { blockers: expect.any(Array) },
    });
    expect(calls).toEqual([]);
  });

  it('module không trả lời thì chỉ cảnh báo, không chặn nhầm', async () => {
    const { service } = build({
      refs: [{ moduleKey: 'procedure-engine', externalId: 'pi1', cachedStatus: 'completed' }],
      procedure: 'throw',
      vouchers: { byProject: new Map(), failure: 'forbidden' },
      issues: { byProject: new Map(), failure: 'unavailable' },
    });
    const check = await service.check(baseActor, 'p1', 'token');
    expect(check.canDelete).toBe(true);
    expect(check.warnings.map((warning) => warning.key).sort()).toEqual(['finance', 'inventory', 'procedure']);
  });

  it('khôi phục chỉ dành cho quản trị và chỉ với dự án đã xoá', async () => {
    const deleted = project({ deletedAt: '2026-12-01T00:00:00.000Z' });
    const owner = build({ project: deleted });
    await expect(owner.service.restore(baseActor, 'p1')).rejects.toMatchObject({ statusCode: 403 });
    const ok = build({ project: deleted });
    await ok.service.restore(admin, 'p1');
    expect(ok.calls).toEqual(['restore:p1:admin']);
    const projectAdmin = build({ project: deleted });
    await projectAdmin.service.restore({ ...baseActor, canAdminProjects: true }, 'p1');
    const live = build();
    await expect(live.service.restore(admin, 'p1')).rejects.toMatchObject({ statusCode: 404 });
    await expect(build().service.listDeleted(baseActor, {})).rejects.toMatchObject({ statusCode: 403 });
    await expect(build().service.listDeleted(admin, {})).resolves.toMatchObject({ total: 0, page: 1 });
  });
});
