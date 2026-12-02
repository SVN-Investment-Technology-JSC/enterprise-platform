import type { WorkItem, WorkItemStatus } from '@enterprise-platform/contracts-workspace';
import { WorkspaceProcedureEvents } from './procedure-link-events.js';
import { ProjectService } from './project.service.js';
import { WorkItemService } from './work-item.service.js';
import type { FinanceService } from './finance.service.js';
import type { WorkspaceStore } from './workspace-store.port.js';

const T = 't1';

function item(overrides: Partial<WorkItem> & { id: string }): WorkItem {
  return {
    projectId: 'p1',
    code: 'CV-001',
    title: 'Việc',
    itemType: 'task',
    executionType: 'procedure',
    status: 'done',
    priority: 'normal',
    progressPercent: 100,
    sortOrder: 0,
    depth: 0,
    createdBy: 'u-owner',
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
  };
}

/**
 * Kho giả có trạng thái: `changeStatus` đổi trạng thái thật và đưa tiến độ về 0% khi rời Hoàn thành / Chờ duyệt (như store thật),
 * liên kết ngoài ghi lại `cachedStatus`.
 */
function setup(
  items: WorkItem[],
  procedureLink: Record<string, string> = { onCompletedWorkItem: 'done' },
  options: { refs?: boolean; reports?: { percent: number }[]; projectStatus?: string } = {},
) {
  const byId = new Map(items.map((entry) => [entry.id, { ...entry }]));
  const statusCalls: { id: string; next: WorkItemStatus; note?: string }[] = [];
  const updates: { id: string; patch: Record<string, unknown> }[] = [];
  const projectUpdates: Record<string, unknown>[] = [];
  const cached = new Map<string, string | null | undefined>();
  const withRefs = options.refs !== false;
  const store = {
    settings: {
      get: async (_t: string, key: string) =>
        key === 'procedure_link' ? procedureLink : key === 'reopen_project' ? { policy: 'reactivate' } : undefined,
    },
    project: {
      findById: async () => ({ id: 'p1', code: 'DA', status: options.projectStatus ?? 'active' }),
      update: async (_t: string, _id: string, patch: Record<string, unknown>) => {
        projectUpdates.push(patch);
        return undefined;
      },
      updateProgress: async () => undefined,
    },
    workItem: {
      findById: async (_t: string, id: string) => byId.get(id),
      listByProject: async () => [...byId.values()],
      progressRows: async () => [],
      applyProgress: async () => undefined,
      openChildCount: async (_t: string, id: string) =>
        [...byId.values()].filter((n) => n.parentId === id && n.status !== 'done' && n.status !== 'cancelled').length,
      changeStatus: async (_t: string, id: string, _a: string, next: WorkItemStatus, note?: string) => {
        statusCalls.push({ id, next, note });
        const current = byId.get(id) as WorkItem;
        const closing = next === 'done' || next === 'review';
        const updated = { ...current, status: next, progressPercent: closing ? 100 : 0 };
        byId.set(id, updated);
        return updated;
      },
      update: async (_t: string, id: string, patch: Record<string, unknown>) => {
        updates.push({ id, patch });
        return byId.get(id) as WorkItem;
      },
      listProgressReports: async () => options.reports ?? [],
      addProgressReport: async () => undefined,
    },
    dependency: { listBySuccessor: async () => [] },
    externalRef: {
      listByEntity: async () => [],
      refreshCache: async (_t: string, rows: readonly { id: string; cachedStatus?: string | null }[]) => {
        for (const row of rows) cached.set(row.id, row.cachedStatus);
      },
      findByExternalId: async (_t: string, _m: string, externalId: string) =>
        withRefs && externalId === 'inst-1'
          ? { id: 'ref-1', entityType: 'work_item', entityId: 'w1', projectId: 'p1', moduleKey: 'procedure-engine', externalId }
          : undefined,
    },
    standaloneTask: { applyProcedureOutcome: jest.fn(async () => undefined) },
  } as unknown as WorkspaceStore;
  const service = new WorkItemService(store, new ProjectService(store));
  const events = new WorkspaceProcedureEvents(store, service, {} as FinanceService);
  return { store, service, events, statusCalls, updates, projectUpdates, cached, byId };
}

const reopened = {
  instanceId: 'inst-1',
  instanceCode: 'PR-1',
  title: 'Thanh toán',
  definitionId: 'def-1',
  reason: 'Sai tài khoản chi',
  reopenedBy: 'u-acc',
  reopenedByName: 'Kế toán',
};
const reopen = (s: ReturnType<typeof setup>, extra: Record<string, unknown> = {}) =>
  s.events.handle(T, 'procedure.instance.reopened', { ...reopened, ...extra });
const complete = (s: ReturnType<typeof setup>) =>
  s.events.handle(T, 'procedure.instance.completed', { instanceId: 'inst-1', instanceCode: 'PR-1', status: 'completed' });

describe('procedure.instance.reopened: công việc gắn hồ sơ về chưa xong', () => {
  it('Hoàn thành → Đang làm kèm ghi chú; liên kết ngoài về "running"; giao lại không đổi thêm', async () => {
    const s = setup([item({ id: 'w1' })]);
    await reopen(s);
    expect(s.statusCalls).toEqual([
      { id: 'w1', next: 'in_progress', note: 'Hồ sơ quy trình PR-1 được mở lại vì kế toán huỷ ghi sổ phiếu (Sai tài khoản chi).' },
    ]);
    expect(s.byId.get('w1')?.status).toBe('in_progress');
    expect(s.cached.get('ref-1')).toBe('running');
    await reopen(s);
    expect(s.statusCalls).toHaveLength(1);
  });

  it('vòng đầy đủ: hồ sơ hoàn tất lần nữa thì công việc Hoàn thành lại', async () => {
    const s = setup([item({ id: 'w1' })]);
    await complete(s);
    expect(s.statusCalls).toEqual([]); // đã Hoàn thành sẵn
    await reopen(s);
    expect(s.byId.get('w1')?.status).toBe('in_progress');
    await complete(s);
    expect(s.byId.get('w1')?.status).toBe('done');
    expect(s.statusCalls.map((call) => call.next)).toEqual(['in_progress', 'done']);
    expect(s.cached.get('ref-1')).toBe('completed');
  });

  it('cài đặt Chờ duyệt: Chờ duyệt → Đang làm; việc đang ở trạng thái khác thì để nguyên', async () => {
    const review = setup([item({ id: 'w1', status: 'review' })], { onCompletedWorkItem: 'review' });
    await reopen(review);
    expect(review.statusCalls.map((call) => call.next)).toEqual(['in_progress']);
    const manual = setup([item({ id: 'w1', status: 'in_progress', progressPercent: 30 })], { onCompletedWorkItem: 'review' });
    await reopen(manual);
    expect(manual.statusCalls).toEqual([]);
  });

  it('cài đặt "không đổi gì" (none): hồ sơ hoàn tất chưa từng đổi công việc nên mở lại cũng không đổi', async () => {
    const s = setup([item({ id: 'w1' })], {});
    await reopen(s);
    expect(s.statusCalls).toEqual([]);
    expect(s.byId.get('w1')?.status).toBe('done');
  });

  it('progress100: trả tiến độ về báo cáo gần nhất, không đổi trạng thái', async () => {
    const s = setup([item({ id: 'w1', status: 'in_progress', progressPercent: 100 })], { onCompletedWorkItem: 'progress100' }, {
      reports: [{ percent: 60 }],
    });
    await reopen(s);
    expect(s.statusCalls).toEqual([]);
    expect(s.updates).toEqual([{ id: 'w1', patch: { manualProgressPercent: 60 } }]);
  });

  it('progress100: không có báo cáo để khôi phục thì không ghi gì', async () => {
    const s = setup([item({ id: 'w1', status: 'in_progress', progressPercent: 100 })], { onCompletedWorkItem: 'progress100' });
    await reopen(s);
    expect(s.updates).toEqual([]);
  });

  it('khôi phục tiến độ theo báo cáo gần nhất khi rời Hoàn thành', async () => {
    const s = setup([item({ id: 'w1' })], { onCompletedWorkItem: 'done' }, { reports: [{ percent: 70 }] });
    await reopen(s);
    expect(s.updates).toEqual([{ id: 'w1', patch: { manualProgressPercent: 70 } }]);
  });

  it('các cha đã Hoàn thành phía trên mở lại như khi người dùng hoàn tác việc con; dự án đã Hoàn thành về Đang chạy', async () => {
    const s = setup(
      [
        item({ id: 'root', code: 'CV-000', itemType: 'task', executionType: 'manual' }),
        item({ id: 'w1', parentId: 'root', depth: 1 }),
      ],
      { onCompletedWorkItem: 'done' },
      { projectStatus: 'completed' },
    );
    await reopen(s);
    expect(s.statusCalls.map((call) => [call.id, call.next])).toEqual([
      ['w1', 'in_progress'],
      ['root', 'in_progress'],
    ]);
    expect(s.projectUpdates).toEqual([{ status: 'active' }]);
  });

  it('công việc đã huỷ, đã huỷ hiệu lực hoặc không còn thì bỏ qua', async () => {
    const cancelled = setup([item({ id: 'w1', status: 'cancelled' })]);
    await reopen(cancelled);
    expect(cancelled.statusCalls).toEqual([]);
    const reversed = setup([item({ id: 'w1', reversal: { reversedAt: 'x', reversedBy: 'u', reason: 'r' } } as unknown as WorkItem)]);
    await reopen(reversed);
    expect(reversed.statusCalls).toEqual([]);
    const missing = setup([]);
    await reopen(missing);
    expect(missing.statusCalls).toEqual([]);
  });

  it('không có liên kết ngoài: dùng workItemId của payload; không có cả hai thì bỏ qua', async () => {
    const viaPayload = setup([item({ id: 'w1' })], { onCompletedWorkItem: 'done' }, { refs: false });
    await reopen(viaPayload, { workItemId: 'w1' });
    expect(viaPayload.statusCalls.map((call) => call.next)).toEqual(['in_progress']);
    expect(viaPayload.cached.size).toBe(0);
    const neither = setup([item({ id: 'w1' })], { onCompletedWorkItem: 'done' }, { refs: false });
    await reopen(neither);
    expect(neither.statusCalls).toEqual([]);
  });

  it('hồ sơ của việc ngoài dự án: bỏ qua an toàn', async () => {
    const s = setup([item({ id: 'w1' })]);
    await reopen(s, { sourceType: 'workspace_standalone_task' });
    expect(s.statusCalls).toEqual([]);
    expect(s.cached.size).toBe(0);
  });
});
