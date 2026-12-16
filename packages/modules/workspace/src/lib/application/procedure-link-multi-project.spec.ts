import {
  PROCEDURE_INSTANCE_COMPLETED,
  PROCEDURE_INSTANCE_DELETED,
  PROCEDURE_INSTANCE_REOPENED,
  PROCEDURE_INSTANCE_REVERSED,
  PROCEDURE_WORKSPACE_LINK_REMOVED,
  PROCEDURE_WORKSPACE_LINK_REQUESTED,
  WORK_ITEM_PROCEDURE_LINKED,
  WORK_ITEM_PROCEDURE_LINK_REJECTED,
} from '../domain/workspace-procedure-link.js';
import { WorkspaceValidationError } from '../domain/workspace.error.js';
import type { FinanceService } from './finance.service.js';
import { WORKSPACE_PROCEDURE_EVENT_TYPES, WorkspaceProcedureEvents } from './procedure-link-events.js';
import type { WorkItemDeletionService } from './work-item-deletion.service.js';
import type { WorkItemService } from './work-item.service.js';
import type { WorkspaceStore } from './workspace-store.port.js';

/**
 * Hồ sơ quy trình nhiều dự án: một hồ sơ có công việc ở MỖI dự án của bảng phân bổ. Công việc chính (dòng đầu) giữ nguyên
 * cách cũ (không khoá dòng); công việc ở dự án phụ mang `allocationKey`. Kết quả của hồ sơ áp cho mọi công việc của hồ sơ.
 */
const T = 'tenant-a';
const INSTANCE = 'inst-multi';

interface Ref {
  id: string;
  entityType: 'work_item';
  entityId: string;
  projectId: string;
  moduleKey: 'procedure-engine';
  externalId: string;
  allocationKey?: string;
  createdAt: string;
}

function harness(initial: Ref[] = [], options: { failProject?: string } = {}) {
  const refs = [...initial];
  const emitted: { type: string; payload: Record<string, unknown> }[] = [];
  const outcomes: { workItemId: string; kind: string }[] = [];
  const reversed: string[] = [];
  const reopened: string[] = [];
  const removed: string[] = [];
  const created: { projectId: string; allocationKey?: string }[] = [];
  const store = {
    settings: { get: async () => undefined },
    externalRef: {
      // Như bản Postgres: công việc chính là con trỏ KHÔNG có khoá dòng.
      findByExternalId: async (_t: string, _m: string, externalId: string) =>
        [...refs].reverse().find((ref) => ref.externalId === externalId && !ref.allocationKey),
      listByExternalId: async (_t: string, _m: string, externalId: string) => refs.filter((ref) => ref.externalId === externalId),
      refreshCache: async () => undefined,
      remove: async (_t: string, id: string) => {
        const index = refs.findIndex((ref) => ref.id === id);
        if (index >= 0) refs.splice(index, 1);
      },
    },
    project: { findById: async (_t: string, id: string) => ({ id, code: id.toUpperCase(), name: `Dự án ${id}`, status: 'active' }) },
    member: { list: async () => [] },
    workItem: {
      findById: async (_t: string, id: string) => {
        const ref = refs.find((item) => item.entityId === id);
        return ref ? { id, projectId: ref.projectId, code: `CV-${id}`, title: 'Thanh toán' } : undefined;
      },
      listByProject: async () => [],
    },
    procedureRequest: { revertToManual: async () => undefined },
    integration: {
      emit: async (_t: string, event: { type: string; payload: Record<string, unknown> }) => {
        emitted.push(event);
      },
    },
  } as unknown as WorkspaceStore;
  const workItems = {
    applyProcedureOutcome: async (_t: string, workItemId: string, kind: string) => {
      outcomes.push({ workItemId, kind });
    },
    reverseForProcedure: async (_t: string, workItemId: string) => {
      reversed.push(workItemId);
    },
    reopenForProcedure: async (_t: string, workItemId: string) => {
      reopened.push(workItemId);
    },
    reevaluateAfterProcedureCompleted: async () => undefined,
    create: async (_actor: unknown, input: { projectId: string }, linked: { instanceId: string; allocationKey?: string }) => {
      if (options.failProject === input.projectId) throw new WorkspaceValidationError('Bạn không phải thành viên dự án.');
      const id = `wi-${input.projectId}`;
      created.push({ projectId: input.projectId, ...(linked.allocationKey ? { allocationKey: linked.allocationKey } : {}) });
      refs.push({
        id: `ref-${id}`,
        entityType: 'work_item',
        entityId: id,
        projectId: input.projectId,
        moduleKey: 'procedure-engine',
        externalId: linked.instanceId,
        ...(linked.allocationKey ? { allocationKey: linked.allocationKey } : {}),
        createdAt: new Date().toISOString(),
      });
      return { id, projectId: input.projectId, code: `CV-${id}`, title: 'Thanh toán' };
    },
  } as unknown as WorkItemService;
  const deletion = {
    removeForProcedure: async (_t: string, workItemId: string) => {
      removed.push(workItemId);
    },
  } as unknown as WorkItemDeletionService;
  const events = new WorkspaceProcedureEvents(store, workItems, {} as FinanceService, undefined, deletion);
  return { events, refs, emitted, outcomes, reversed, reopened, removed, created };
}

const request = (projectId: string, allocationKey?: string) => ({
  instanceId: INSTANCE,
  instanceCode: 'PR-1',
  instanceStatus: 'running',
  projectId,
  title: 'Thanh toán vật tư',
  requestedBy: 'u-1',
  requestedByIsTenantAdmin: false,
  workItem: {},
  ...(allocationKey ? { allocationKey } : {}),
});

const ref = (projectId: string, allocationKey?: string): Ref => ({
  id: `ref-wi-${projectId}`,
  entityType: 'work_item',
  entityId: `wi-${projectId}`,
  projectId,
  moduleKey: 'procedure-engine',
  externalId: INSTANCE,
  ...(allocationKey ? { allocationKey } : {}),
  createdAt: '2026-12-16T00:00:00.000Z',
});

describe('Workspace ↔ hồ sơ nhiều dự án', () => {
  it('nghe sự kiện gỡ công việc của dự án phụ', () => {
    expect(WORKSPACE_PROCEDURE_EVENT_TYPES).toContain(PROCEDURE_WORKSPACE_LINK_REMOVED);
  });

  it('tạo công việc ở dự án chính và từng dự án phụ (mỗi dự án một công việc cùng trỏ một hồ sơ); giao lại không tạo trùng', async () => {
    const h = harness();
    await h.events.handle(T, PROCEDURE_WORKSPACE_LINK_REQUESTED, request('p-a'));
    await h.events.handle(T, PROCEDURE_WORKSPACE_LINK_REQUESTED, request('p-b', 'key-b'));
    await h.events.handle(T, PROCEDURE_WORKSPACE_LINK_REQUESTED, request('p-c', 'key-c'));
    // Giao lại (worker xử lý lại): công việc đã có thì chỉ báo lại mã kèm khoá dòng.
    await h.events.handle(T, PROCEDURE_WORKSPACE_LINK_REQUESTED, request('p-b', 'key-b'));
    await h.events.handle(T, PROCEDURE_WORKSPACE_LINK_REQUESTED, request('p-a'));
    expect(h.created).toEqual([{ projectId: 'p-a' }, { projectId: 'p-b', allocationKey: 'key-b' }, { projectId: 'p-c', allocationKey: 'key-c' }]);
    const replays = h.emitted.filter((event) => event.type === WORK_ITEM_PROCEDURE_LINKED);
    expect(replays.map((event) => [event.payload['workItemId'], event.payload['allocationKey']])).toEqual([
      ['wi-p-b', 'key-b'],
      ['wi-p-a', undefined],
    ]);
  });

  it('không tạo được công việc ở một dự án phụ: báo từ chối kèm khoá dòng, dự án khác không ảnh hưởng', async () => {
    const h = harness([], { failProject: 'p-b' });
    await h.events.handle(T, PROCEDURE_WORKSPACE_LINK_REQUESTED, request('p-a'));
    await h.events.handle(T, PROCEDURE_WORKSPACE_LINK_REQUESTED, request('p-b', 'key-b'));
    expect(h.emitted).toEqual([
      expect.objectContaining({ type: WORK_ITEM_PROCEDURE_LINK_REJECTED, payload: expect.objectContaining({ instanceId: INSTANCE, allocationKey: 'key-b' }) }),
    ]);
    expect(h.created).toEqual([{ projectId: 'p-a' }]);
  });

  it('hồ sơ hoàn tất / mở lại / huỷ hiệu lực: áp cho mọi công việc của hồ sơ', async () => {
    const h = harness([ref('p-a'), ref('p-b', 'key-b'), ref('p-c', 'key-c')]);
    await h.events.handle(T, PROCEDURE_INSTANCE_COMPLETED, { instanceId: INSTANCE, instanceCode: 'PR-1', status: 'completed' });
    expect(h.outcomes).toEqual([
      { workItemId: 'wi-p-a', kind: 'completed' },
      { workItemId: 'wi-p-b', kind: 'completed' },
      { workItemId: 'wi-p-c', kind: 'completed' },
    ]);
    await h.events.handle(T, PROCEDURE_INSTANCE_REOPENED, { instanceId: INSTANCE, instanceCode: 'PR-1', reason: 'Huỷ ghi sổ', reopenedBy: 'u' });
    expect(h.reopened).toEqual(['wi-p-a', 'wi-p-b', 'wi-p-c']);
    await h.events.handle(T, PROCEDURE_INSTANCE_REVERSED, {
      instanceId: INSTANCE,
      instanceCode: 'PR-1',
      workItemId: 'wi-p-a',
      reason: 'Sai',
      reversedBy: 'u',
      adjustmentRequested: false,
    });
    expect(h.reversed).toEqual(['wi-p-a', 'wi-p-b', 'wi-p-c']);
  });

  it('bỏ một dự án phụ: chỉ gỡ công việc ở dự án đó; xoá hồ sơ: gỡ mọi công việc', async () => {
    const h = harness([ref('p-a'), ref('p-b', 'key-b'), ref('p-c', 'key-c')]);
    await h.events.handle(T, PROCEDURE_WORKSPACE_LINK_REMOVED, {
      instanceId: INSTANCE,
      instanceCode: 'PR-1',
      allocationKey: 'key-c',
      projectId: 'p-c',
      removedBy: 'u',
    });
    expect(h.removed).toEqual(['wi-p-c']);
    await h.events.handle(T, PROCEDURE_INSTANCE_DELETED, { instanceId: INSTANCE, instanceCode: 'PR-1', reason: 'Nhập sai', deletedBy: 'u' });
    expect(h.removed).toEqual(['wi-p-c', 'wi-p-a', 'wi-p-b', 'wi-p-c']);
  });

  it('hồ sơ một dự án (không khoá dòng) chạy như cũ: chỉ một công việc', async () => {
    const h = harness([ref('p-a')]);
    await h.events.handle(T, PROCEDURE_INSTANCE_COMPLETED, { instanceId: INSTANCE, instanceCode: 'PR-1', status: 'completed' });
    expect(h.outcomes).toEqual([{ workItemId: 'wi-p-a', kind: 'completed' }]);
  });
});
