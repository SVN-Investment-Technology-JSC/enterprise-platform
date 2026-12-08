import {
  BLOCKED_REASON_MAX_LENGTH,
  type ProjectRole,
  type WorkItem,
  type WorkItemCompletionEvidence,
  type WorkItemStatus,
} from '@enterprise-platform/contracts-workspace';
import { ProjectService } from './project.service.js';
import type {
  ProcedureInstanceReplacer,
  ReplaceProcedureInstanceResult,
} from './procedure-instance-replacer.port.js';
import { WorkItemService } from './work-item.service.js';
import type { WorkspaceActor } from './workspace.application.js';
import { ProjectRoleService } from './project-role.service.js';
import type { WorkspaceStore } from './workspace-store.port.js';

/**
 * Store giả tối giản: chỉ hiện thực những nhánh mà các test dưới đây chạm
 * tới. Mục tiêu là kiểm luật nghiệp vụ, không kiểm SQL — phần SQL thuộc về
 * test tích hợp có cơ sở dữ liệu thật.
 */
function makeStore(options: {
  items: WorkItem[];
  roles: Record<string, ProjectRole>;
  dependencies?: { id: string; predecessorId: string; successorId: string; type: 'FS' | 'SS' }[];
}) {
  const calls: {
    changeStatus: { id: string; next: WorkItemStatus }[];
    evidence: WorkItemCompletionEvidence[];
    notes: (string | undefined)[];
    reasonUpdates: { id: string; reason: string }[];
  } = { changeStatus: [], evidence: [], notes: [], reasonUpdates: [] };
  const byId = new Map(options.items.map((item) => [item.id, item]));

  const store = {
    settings: { get: async () => undefined },
    project: {
      findById: async (_tenant: string, id: string) =>
        id === 'p1' ? ({ id: 'p1', code: 'DA-1', name: 'Dự án' } as never) : undefined,
      rollup: async () => [],
      updateProgress: async () => undefined,
    },
    member: {
      roleOf: async (_tenant: string, _projectId: string, userId: string) =>
        options.roles[userId],
    },
    procedureRequest: { listByProject: async () => [] },
    workItem: {
      findById: async (_tenant: string, id: string) => byId.get(id),
      listByProject: async () => options.items,
      progressRows: async () =>
        options.items.map((item) => ({
          id: item.id,
          parentId: item.parentId ?? null,
          status: item.status,
          progressPercent: item.progressPercent,
          estimateHours: item.estimateHours ?? null,
        })),
      openChildCount: async (_tenant: string, id: string) =>
        options.items.filter(
          (item) => item.parentId === id && item.status !== 'done' && item.status !== 'cancelled',
        ).length,
      applyProgress: async () => undefined,
      changeStatus: async (
        _tenant: string,
        id: string,
        _actor: string,
        next: WorkItemStatus,
        note?: string,
        _today?: string,
        evidence?: WorkItemCompletionEvidence,
      ) => {
        calls.changeStatus.push({ id, next });
        calls.notes.push(note);
        if (evidence) calls.evidence.push(evidence);
        // Như store thật: lý do vướng mắc chỉ giữ khi vào/ở `blocked`.
        return {
          ...(byId.get(id) as WorkItem),
          status: next,
          blockedReason: next === 'blocked' ? note : undefined,
        };
      },
      updateBlockedReason: async (_tenant: string, id: string, reason: string) => {
        calls.reasonUpdates.push({ id, reason });
        return { ...(byId.get(id) as WorkItem), blockedReason: reason };
      },
    },
    dependency: {
      listBySuccessor: async (_tenant: string, successorId: string) =>
        (options.dependencies ?? [])
          .filter((edge) => edge.successorId === successorId)
          .map((edge) => ({ ...edge, dependencyType: edge.type, projectId: 'p1' })),
      listByProject: async () => options.dependencies ?? [],
    },
  } as unknown as WorkspaceStore;

  return { store, calls };
}

function item(overrides: Partial<WorkItem> & { id: string }): WorkItem {
  return {
    projectId: 'p1',
    code: 'CV-001',
    title: 'Việc',
    itemType: 'task',
    executionType: 'manual',
    status: 'todo',
    priority: 'normal',
    progressPercent: 0,
    sortOrder: 0,
    depth: 0,
    createdBy: 'u-owner',
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
  };
}

const actorOf = (userId: string, isTenantAdmin = false): WorkspaceActor => ({
  tenantId: 't1',
  userId,
  displayName: userId,
  isTenantAdmin,
  canManage: false,
  canWriteTasks: true,
  canWriteDocuments: true,
  canDeleteDocuments: true,
});

function serviceFor(store: WorkspaceStore) {
  return new WorkItemService(store, new ProjectService(store));
}

describe('WorkItemService.changeStatus', () => {
  it('member không đổi được trạng thái việc của người khác', async () => {
    const { store } = makeStore({
      items: [item({ id: 'w1', assigneeUserId: 'u-other' })],
      roles: { 'u-member': 'member' },
    });
    await expect(
      serviceFor(store).changeStatus(actorOf('u-member'), 'w1', { status: 'in_progress' }),
    ).rejects.toMatchObject({ code: 'WORK_ITEM_ASSIGNEE_ONLY' });
  });

  it('manager đổi được trạng thái việc của người khác', async () => {
    const { store, calls } = makeStore({
      items: [item({ id: 'w1', assigneeUserId: 'u-other' })],
      roles: { 'u-mgr': 'manager' },
    });
    await serviceFor(store).changeStatus(actorOf('u-mgr'), 'w1', { status: 'in_progress' });
    expect(calls.changeStatus).toEqual([{ id: 'w1', next: 'in_progress' }]);
  });

  it('viewer bị chặn kể cả với việc gán cho chính mình', async () => {
    const { store } = makeStore({
      items: [item({ id: 'w1', assigneeUserId: 'u-view' })],
      roles: { 'u-view': 'viewer' },
    });
    await expect(
      serviceFor(store).changeStatus(actorOf('u-view'), 'w1', { status: 'in_progress' }),
    ).rejects.toMatchObject({ code: 'PROJECT_ROLE_FORBIDDEN' });
  });

  it('không nhảy thẳng từ todo sang done', async () => {
    const { store } = makeStore({
      items: [item({ id: 'w1', assigneeUserId: 'u1' })],
      roles: { u1: 'member' },
    });
    await expect(
      serviceFor(store).changeStatus(actorOf('u1'), 'w1', { status: 'done' }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('còn việc con chưa đóng thì không đóng được node cha', async () => {
    const { store } = makeStore({
      items: [
        item({ id: 'w1', status: 'in_progress', assigneeUserId: 'u1' }),
        item({ id: 'w2', parentId: 'w1', status: 'todo' }),
      ],
      roles: { u1: 'manager' },
    });
    await expect(
      serviceFor(store).changeStatus(actorOf('u1'), 'w1', { status: 'done' }),
    ).rejects.toMatchObject({ code: 'CHILD_INCOMPLETE' });
  });

  it('tiền nhiệm FS chưa xong thì chặn hoàn thành', async () => {
    const { store } = makeStore({
      items: [
        item({ id: 'w1', status: 'in_progress', assigneeUserId: 'u1' }),
        item({ id: 'w0', code: 'CV-000', status: 'in_progress' }),
      ],
      roles: { u1: 'manager' },
      dependencies: [{ id: 'd1', predecessorId: 'w0', successorId: 'w1', type: 'FS' }],
    });
    await expect(
      serviceFor(store).changeStatus(actorOf('u1'), 'w1', { status: 'done' }),
    ).rejects.toMatchObject({ code: 'DEPENDENCY_BLOCKED' });
  });

  it('tiền nhiệm kiểu SS chỉ cảnh báo lịch, không chặn', async () => {
    const { store, calls } = makeStore({
      items: [
        item({ id: 'w1', status: 'in_progress', assigneeUserId: 'u1' }),
        item({ id: 'w0', code: 'CV-000', status: 'in_progress' }),
      ],
      roles: { u1: 'manager' },
      dependencies: [{ id: 'd1', predecessorId: 'w0', successorId: 'w1', type: 'SS' }],
    });
    await serviceFor(store).changeStatus(actorOf('u1'), 'w1', { status: 'done' });
    expect(calls.changeStatus).toEqual([{ id: 'w1', next: 'done' }]);
  });

  it('mở lại việc đã done thì không kiểm việc con', async () => {
    const { store, calls } = makeStore({
      items: [
        item({ id: 'w1', status: 'done', assigneeUserId: 'u1' }),
        item({ id: 'w2', parentId: 'w1', status: 'todo' }),
      ],
      roles: { u1: 'manager' },
    });
    await serviceFor(store).changeStatus(actorOf('u1'), 'w1', { status: 'in_progress' });
    expect(calls.changeStatus).toEqual([{ id: 'w1', next: 'in_progress' }]);
  });

  describe('điều kiện hoàn thành', () => {
    const gated = (rule: 'all' | 'at_least' | 'none', minRequired?: number) =>
      item({
        id: 'w1',
        status: 'in_progress',
        assigneeUserId: 'u1',
        completion: {
          rule,
          minRequired,
          conditions: [
            { id: 'c1', label: 'Biên bản' },
            { id: 'c2', label: 'Hoá đơn' },
          ],
        },
      });

    it('chưa tích đủ thì chặn hoàn thành và không ghi gì', async () => {
      const { store, calls } = makeStore({ items: [gated('all')], roles: { u1: 'member' } });
      await expect(
        serviceFor(store).changeStatus(actorOf('u1'), 'w1', {
          status: 'done',
          confirmedConditionIds: ['c1'],
        }),
      ).rejects.toMatchObject({ code: 'COMPLETION_CONDITIONS_UNMET' });
      expect(calls.changeStatus).toEqual([]);
    });

    it('không gửi danh sách xác nhận thì coi như chưa tích gì', async () => {
      const { store } = makeStore({ items: [gated('at_least', 1)], roles: { u1: 'member' } });
      await expect(
        serviceFor(store).changeStatus(actorOf('u1'), 'w1', { status: 'done' }),
      ).rejects.toMatchObject({ code: 'COMPLETION_CONDITIONS_UNMET' });
    });

    it('tích đủ thì hoàn thành và ghi bằng chứng vào nhật ký', async () => {
      const { store, calls } = makeStore({ items: [gated('all')], roles: { u1: 'member' } });
      await serviceFor(store).changeStatus(actorOf('u1'), 'w1', {
        status: 'done',
        confirmedConditionIds: ['c1', 'c2'],
      });
      expect(calls.changeStatus).toEqual([{ id: 'w1', next: 'done' }]);
      expect(calls.evidence[0]?.conditions.map((condition) => condition.confirmed)).toEqual([true, true]);
    });

    it('chỉ cần một điều kiện khi đặt "ít nhất 1"', async () => {
      const { store, calls } = makeStore({ items: [gated('at_least', 1)], roles: { u1: 'member' } });
      await serviceFor(store).changeStatus(actorOf('u1'), 'w1', {
        status: 'done',
        confirmedConditionIds: ['c2'],
      });
      expect(calls.changeStatus).toEqual([{ id: 'w1', next: 'done' }]);
    });

    it('không bắt buộc điều kiện nào thì hoàn thành mà không cần tích', async () => {
      const { store, calls } = makeStore({ items: [gated('none')], roles: { u1: 'member' } });
      await serviceFor(store).changeStatus(actorOf('u1'), 'w1', { status: 'done' });
      expect(calls.changeStatus).toEqual([{ id: 'w1', next: 'done' }]);
    });

    it('chuyển sang trạng thái khác done thì không xét điều kiện', async () => {
      const { store, calls } = makeStore({ items: [gated('all')], roles: { u1: 'member' } });
      await serviceFor(store).changeStatus(actorOf('u1'), 'w1', { status: 'review' });
      expect(calls.changeStatus).toEqual([{ id: 'w1', next: 'review' }]);
    });

    it('manager cũng phải xác nhận, không được bỏ qua điều kiện', async () => {
      const { store } = makeStore({ items: [gated('all')], roles: { 'u-mgr': 'manager' } });
      await expect(
        serviceFor(store).changeStatus(actorOf('u-mgr'), 'w1', { status: 'done' }),
      ).rejects.toMatchObject({ code: 'COMPLETION_CONDITIONS_UNMET' });
    });
  });

  it('đặt lại đúng trạng thái đang có thì không ghi gì', async () => {
    const { store, calls } = makeStore({
      items: [item({ id: 'w1', status: 'todo', assigneeUserId: 'u1' })],
      roles: { u1: 'member' },
    });
    await serviceFor(store).changeStatus(actorOf('u1'), 'w1', { status: 'todo' });
    expect(calls.changeStatus).toEqual([]);
  });
});

describe('WorkItemService.changeStatus — vướng mắc', () => {
  const blockable = (overrides: Partial<WorkItem> = {}) =>
    makeStore({
      items: [item({ id: 'w1', status: 'in_progress', assigneeUserId: 'u1', ...overrides })],
      roles: { u1: 'member', 'u-other': 'member', 'u-mgr': 'manager', 'u-view': 'viewer' },
    });

  it('chuyển sang vướng mắc mà thiếu lý do thì bị từ chối', async () => {
    const { store, calls } = blockable();
    await expect(
      serviceFor(store).changeStatus(actorOf('u1'), 'w1', { status: 'blocked' }),
    ).rejects.toThrow(/lý do vướng mắc/);
    expect(calls.changeStatus).toEqual([]);
  });

  it('lý do chỉ toàn khoảng trắng bị từ chối', async () => {
    const { store, calls } = blockable();
    await expect(
      serviceFor(store).changeStatus(actorOf('u1'), 'w1', { status: 'blocked', note: '   \n ' }),
    ).rejects.toThrow(/lý do vướng mắc/);
    expect(calls.changeStatus).toEqual([]);
  });

  it('lý do quá dài bị từ chối, đúng giới hạn thì qua', async () => {
    const { store, calls } = blockable();
    await expect(
      serviceFor(store).changeStatus(actorOf('u1'), 'w1', {
        status: 'blocked',
        note: 'a'.repeat(BLOCKED_REASON_MAX_LENGTH + 1),
      }),
    ).rejects.toThrow(/không được dài quá/);
    await serviceFor(store).changeStatus(actorOf('u1'), 'w1', {
      status: 'blocked',
      note: 'a'.repeat(BLOCKED_REASON_MAX_LENGTH),
    });
    expect(calls.changeStatus).toEqual([{ id: 'w1', next: 'blocked' }]);
  });

  it('chuyển sang vướng mắc kèm lý do: lưu lý do đã cắt khoảng trắng, đi cùng dòng nhật ký', async () => {
    const { store, calls } = blockable();
    const updated = await serviceFor(store).changeStatus(actorOf('u1'), 'w1', {
      status: 'blocked',
      note: '  Chờ khách gửi bản vẽ  ',
    });
    expect(calls.notes).toEqual(['Chờ khách gửi bản vẽ']);
    expect(updated.blockedReason).toBe('Chờ khách gửi bản vẽ');
  });

  it('rời vướng mắc thì không còn lý do', async () => {
    const { store, calls } = blockable({ status: 'blocked', blockedReason: 'Chờ bản vẽ' });
    const updated = await serviceFor(store).changeStatus(actorOf('u1'), 'w1', {
      status: 'in_progress',
    });
    expect(calls.changeStatus).toEqual([{ id: 'w1', next: 'in_progress' }]);
    expect(updated.blockedReason).toBeUndefined();
  });

  it('đang vướng mắc, gửi lại blocked kèm lý do mới thì chỉ cập nhật lý do', async () => {
    const { store, calls } = blockable({ status: 'blocked', blockedReason: 'Chờ bản vẽ' });
    const updated = await serviceFor(store).changeStatus(actorOf('u1'), 'w1', {
      status: 'blocked',
      note: ' Chờ bản vẽ bản 2 ',
    });
    expect(calls.changeStatus).toEqual([]);
    expect(calls.reasonUpdates).toEqual([{ id: 'w1', reason: 'Chờ bản vẽ bản 2' }]);
    expect(updated.blockedReason).toBe('Chờ bản vẽ bản 2');
  });

  it('đang vướng mắc, gửi lại blocked cùng lý do hoặc không kèm lý do thì không ghi gì', async () => {
    const { store, calls } = blockable({ status: 'blocked', blockedReason: 'Chờ bản vẽ' });
    await serviceFor(store).changeStatus(actorOf('u1'), 'w1', { status: 'blocked' });
    await serviceFor(store).changeStatus(actorOf('u1'), 'w1', {
      status: 'blocked',
      note: 'Chờ bản vẽ',
    });
    expect(calls.changeStatus).toEqual([]);
    expect(calls.reasonUpdates).toEqual([]);
  });

  it('sửa lý do cũng bị giới hạn độ dài', async () => {
    const { store, calls } = blockable({ status: 'blocked', blockedReason: 'Chờ bản vẽ' });
    await expect(
      serviceFor(store).changeStatus(actorOf('u1'), 'w1', {
        status: 'blocked',
        note: 'a'.repeat(BLOCKED_REASON_MAX_LENGTH + 1),
      }),
    ).rejects.toThrow(/không được dài quá/);
    expect(calls.reasonUpdates).toEqual([]);
  });

  it('người không phải người thực hiện hay quản lý vẫn bị chặn, kể cả khi sửa lý do', async () => {
    const { store, calls } = blockable({ status: 'blocked', blockedReason: 'Chờ bản vẽ' });
    await expect(
      serviceFor(store).changeStatus(actorOf('u-other'), 'w1', {
        status: 'blocked',
        note: 'Lý do khác',
      }),
    ).rejects.toMatchObject({ code: 'WORK_ITEM_ASSIGNEE_ONLY' });
    await expect(
      serviceFor(store).changeStatus(actorOf('u-view'), 'w1', {
        status: 'blocked',
        note: 'Lý do khác',
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(calls.reasonUpdates).toEqual([]);
  });

  it('quản lý ghi được lý do vướng mắc thay người thực hiện', async () => {
    const { store, calls } = blockable();
    await serviceFor(store).changeStatus(actorOf('u-mgr'), 'w1', {
      status: 'blocked',
      note: 'Thiếu vật tư',
    });
    expect(calls.notes).toEqual(['Thiếu vật tư']);
  });
});

describe('WorkItemService — quyền truy cập dự án', () => {
  it('người ngoài dự án nhận 403 chứ không phải danh sách rỗng', async () => {
    const { store } = makeStore({ items: [], roles: {} });
    await expect(serviceFor(store).tree(actorOf('u-nguoi-la'), 'p1')).rejects.toMatchObject({
      code: 'PROJECT_FORBIDDEN',
      statusCode: 403,
    });
  });

  it('tenant-admin xem được dự án mình không tham gia', async () => {
    const { store } = makeStore({ items: [item({ id: 'w1' })], roles: {} });
    await expect(serviceFor(store).tree(actorOf('u-admin', true), 'p1')).resolves.toMatchObject({
      items: [{ id: 'w1' }],
    });
  });

  it('dự án không tồn tại thì 404, không phải 403', async () => {
    const { store } = makeStore({ items: [], roles: {} });
    await expect(serviceFor(store).tree(actorOf('u1'), 'khong-co')).rejects.toMatchObject({
      code: 'PROJECT_NOT_FOUND',
      statusCode: 404,
    });
  });
});

describe('WorkItemService.addDependency', () => {
  it('chặn cạnh tạo chu trình', async () => {
    const { store } = makeStore({
      items: [item({ id: 'w1' }), item({ id: 'w2', code: 'CV-002' })],
      roles: { u1: 'manager' },
      dependencies: [{ id: 'd1', predecessorId: 'w1', successorId: 'w2', type: 'FS' }],
    });
    await expect(
      serviceFor(store).addDependency(actorOf('u1'), 'w1', { predecessorId: 'w2' }),
    ).rejects.toMatchObject({ code: 'DEPENDENCY_CYCLE' });
  });

  it('member không đủ thẩm quyền thêm phụ thuộc', async () => {
    const { store } = makeStore({
      items: [item({ id: 'w1' }), item({ id: 'w2', code: 'CV-002' })],
      roles: { u1: 'member' },
    });
    await expect(
      serviceFor(store).addDependency(actorOf('u1'), 'w1', { predecessorId: 'w2' }),
    ).rejects.toMatchObject({ code: 'PROJECT_ROLE_FORBIDDEN' });
  });
});

describe('WorkItemService — giao việc', () => {
  function storeFor(roles: Record<string, ProjectRole>, items: WorkItem[] = []) {
    const created: unknown[] = [];
    const updated: unknown[] = [];
    const store = {
      project: {
        findById: async () => ({ id: 'p1', code: 'DA-1', name: 'Dự án' }),
        updateProgress: async () => undefined,
      },
      member: {
        roleOf: async (_tenant: string, _project: string, userId: string) => roles[userId],
      },
      workItem: {
        findById: async (_tenant: string, id: string) => items.find((entry) => entry.id === id),
        listByProject: async () => items,
        progressRows: async () => [],
        applyProgress: async () => undefined,
        create: async (_tenant: string, _actor: string, input: unknown) => {
          created.push(input);
          return { id: 'w-new' };
        },
        update: async (_tenant: string, _id: string, input: unknown) => {
          updated.push(input);
          return { id: 'w1' };
        },
      },
    } as unknown as WorkspaceStore;
    return { store, created, updated };
  }

  it('không giao được cho người ngoài dự án', async () => {
    const { store } = storeFor({ 'u-mgr': 'manager' });
    await expect(
      serviceFor(store).create(actorOf('u-mgr'), {
        projectId: 'p1',
        title: 'Việc',
        assigneeUserId: 'u-nguoi-ngoai',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('member tự nhận việc cho mình được', async () => {
    const { store, created } = storeFor({ 'u-mem': 'member' });
    await serviceFor(store).create(actorOf('u-mem'), {
      projectId: 'p1',
      title: 'Việc',
      assigneeUserId: 'u-mem',
    });
    expect(created).toHaveLength(1);
  });

  it('member không giao việc cho người khác', async () => {
    const { store } = storeFor({ 'u-mem': 'member', 'u-khac': 'member' });
    await expect(
      serviceFor(store).create(actorOf('u-mem'), {
        projectId: 'p1',
        title: 'Việc',
        assigneeUserId: 'u-khac',
      }),
    ).rejects.toMatchObject({ code: 'PROJECT_ROLE_FORBIDDEN' });
  });

  it('member sửa việc của mình nhưng không đẩy được nó sang người khác', async () => {
    const { store, updated } = storeFor(
      { 'u-mem': 'member', 'u-khac': 'member' },
      [item({ id: 'w1', assigneeUserId: 'u-mem' })],
    );
    await expect(
      serviceFor(store).update(actorOf('u-mem'), 'w1', { assigneeUserId: 'u-khac' }),
    ).rejects.toMatchObject({ code: 'PROJECT_ROLE_FORBIDDEN' });
    // Sửa tiêu đề thì vẫn được.
    await serviceFor(store).update(actorOf('u-mem'), 'w1', { title: 'Tên mới' });
    expect(updated).toHaveLength(1);
  });
});

describe('WorkItemService — giờ ước lượng', () => {
  function storeFor(items: WorkItem[] = []) {
    const created: unknown[] = [];
    const updated: unknown[] = [];
    const store = {
      project: {
        findById: async () => ({ id: 'p1', code: 'DA-1', name: 'Dự án' }),
        updateProgress: async () => undefined,
      },
      member: { roleOf: async () => 'manager' as ProjectRole },
      workItem: {
        findById: async (_tenant: string, id: string) => items.find((entry) => entry.id === id),
        listByProject: async () => items,
        progressRows: async () => [],
        applyProgress: async () => undefined,
        create: async (_tenant: string, _actor: string, input: unknown) => {
          created.push(input);
          return { id: 'w-new' };
        },
        update: async (_tenant: string, _id: string, input: unknown) => {
          updated.push(input);
          return { id: 'w1' };
        },
      },
    } as unknown as WorkspaceStore;
    return { store, created, updated };
  }
  const base = { projectId: 'p1', title: 'Việc' };

  it('tạo việc với giờ ước lượng lớn hơn 99.999,99 thì báo lỗi nhập liệu, không để Postgres tràn số', async () => {
    const { store, created } = storeFor();
    await expect(
      serviceFor(store).create(actorOf('u-mgr'), { ...base, estimateHours: 100000 }),
    ).rejects.toMatchObject({ code: 'VALIDATION', message: 'Giờ ước lượng tối đa là 99.999,99 giờ.' });
    expect(created).toHaveLength(0);
  });

  it('giờ ước lượng đúng mức tối đa vẫn được lưu', async () => {
    const { store, created } = storeFor();
    await serviceFor(store).create(actorOf('u-mgr'), { ...base, estimateHours: 99999.99 });
    expect(created).toHaveLength(1);
  });

  it('giờ ước lượng bằng 0, âm hoặc không phải số bị từ chối', async () => {
    const { store } = storeFor();
    for (const bad of [0, -1, Number.NaN]) {
      await expect(
        serviceFor(store).create(actorOf('u-mgr'), { ...base, estimateHours: bad }),
      ).rejects.toMatchObject({ code: 'VALIDATION' });
    }
  });

  it('sửa việc: giờ ước lượng quá lớn hoặc bằng 0 bị từ chối, bỏ giờ (null) thì được', async () => {
    const { store, updated } = storeFor([item({ id: 'w1', assigneeUserId: 'u-mgr' })]);
    const service = serviceFor(store);
    await expect(service.update(actorOf('u-mgr'), 'w1', { estimateHours: 1e9 })).rejects.toMatchObject({
      code: 'VALIDATION',
    });
    await expect(service.update(actorOf('u-mgr'), 'w1', { estimateHours: 0 })).rejects.toMatchObject({
      code: 'VALIDATION',
    });
    expect(updated).toHaveLength(0);
    await service.update(actorOf('u-mgr'), 'w1', { estimateHours: null });
    await service.update(actorOf('u-mgr'), 'w1', { estimateHours: 12.5 });
    expect(updated).toHaveLength(2);
  });
});

describe('WorkItemService — người thực hiện cùng và nhãn', () => {
  function storeFor(
    roles: Record<string, ProjectRole>,
    items: WorkItem[] = [],
    tags: { id: string; isActive: boolean }[] = [],
  ) {
    const created: Record<string, unknown>[] = [];
    const updated: Record<string, unknown>[] = [];
    const store = {
      project: {
        findById: async () => ({ id: 'p1', code: 'DA-1', name: 'Dự án' }),
        updateProgress: async () => undefined,
      },
      member: {
        roleOf: async (_tenant: string, _project: string, userId: string) => roles[userId],
        list: async () => Object.keys(roles).map((userId) => ({ userId, role: roles[userId] })),
      },
      tag: {
        findByIds: async (_tenant: string, ids: readonly string[]) =>
          tags.filter((tag) => ids.includes(tag.id)),
      },
      workItem: {
        findById: async (_tenant: string, id: string) => items.find((entry) => entry.id === id),
        listByProject: async () => items,
        progressRows: async () => [],
        applyProgress: async () => undefined,
        changeStatus: async (_tenant: string, id: string) => ({ id }),
        create: async (_tenant: string, _actor: string, input: Record<string, unknown>) => {
          created.push(input);
          return { id: 'w-new' };
        },
        update: async (_tenant: string, _id: string, input: Record<string, unknown>) => {
          updated.push(input);
          return { id: 'w1' };
        },
      },
      dependency: { listBySuccessor: async () => [] },
    } as unknown as WorkspaceStore;
    return { store, created, updated };
  }

  const TAG = '11111111-1111-4111-8111-111111111111';

  it('manager thêm người cùng làm; bỏ trùng và bỏ người phụ trách khỏi danh sách', async () => {
    const { store, created } = storeFor({ 'u-mgr': 'manager', 'u-a': 'member', 'u-b': 'member' });
    await serviceFor(store).create(actorOf('u-mgr'), {
      projectId: 'p1',
      title: 'Việc',
      assigneeUserId: 'u-a',
      participantUserIds: ['u-b', 'u-a', 'u-b'],
    });
    expect(created[0]?.['participantUserIds']).toEqual(['u-b']);
  });

  it('người cùng làm phải là thành viên dự án', async () => {
    const { store } = storeFor({ 'u-mgr': 'manager' });
    await expect(
      serviceFor(store).create(actorOf('u-mgr'), {
        projectId: 'p1',
        title: 'Việc',
        participantUserIds: ['u-nguoi-ngoai'],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('member không kéo người khác vào cùng làm', async () => {
    const { store } = storeFor({ 'u-mem': 'member', 'u-khac': 'member' });
    await expect(
      serviceFor(store).create(actorOf('u-mem'), {
        projectId: 'p1',
        title: 'Việc',
        assigneeUserId: 'u-mem',
        participantUserIds: ['u-khac'],
      }),
    ).rejects.toMatchObject({ code: 'PROJECT_ROLE_FORBIDDEN' });
  });

  it('người cùng làm sửa và đổi trạng thái được như người phụ trách', async () => {
    const { store, updated } = storeFor({ 'u-mem': 'member', 'u-chu': 'member' }, [
      item({ id: 'w1', assigneeUserId: 'u-chu', participantUserIds: ['u-mem'] }),
    ]);
    await serviceFor(store).update(actorOf('u-mem'), 'w1', { title: 'Tên mới' });
    expect(updated).toHaveLength(1);
    await expect(
      serviceFor(store).changeStatus(actorOf('u-mem'), 'w1', { status: 'in_progress' }),
    ).resolves.toBeDefined();
  });

  it('member tự rút khỏi việc được, nhưng không gỡ người khác', async () => {
    const items = [
      item({ id: 'w1', assigneeUserId: 'u-chu', participantUserIds: ['u-mem', 'u-khac'] }),
    ];
    const roles = { 'u-mem': 'member', 'u-chu': 'member', 'u-khac': 'member' } as const;
    const { store, updated } = storeFor(roles, items);
    await serviceFor(store).update(actorOf('u-mem'), 'w1', { participantUserIds: ['u-khac'] });
    expect(updated[0]?.['participantUserIds']).toEqual(['u-khac']);
    await expect(
      serviceFor(store).update(actorOf('u-mem'), 'w1', { participantUserIds: ['u-mem'] }),
    ).rejects.toMatchObject({ code: 'PROJECT_ROLE_FORBIDDEN' });
  });

  it('nhóm công việc không nhận người cùng làm', async () => {
    const { store } = storeFor({ 'u-mgr': 'manager', 'u-a': 'member' });
    await expect(
      serviceFor(store).create(actorOf('u-mgr'), {
        projectId: 'p1',
        title: 'Giai đoạn',
        itemType: 'phase',
        participantUserIds: ['u-a'],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('chỉ gắn được nhãn đang dùng', async () => {
    const { store, created } = storeFor({ 'u-mgr': 'manager' }, [], [{ id: TAG, isActive: true }]);
    await serviceFor(store).create(actorOf('u-mgr'), {
      projectId: 'p1',
      title: 'Việc',
      tagIds: [TAG, TAG],
    });
    expect(created[0]?.['tagIds']).toEqual([TAG]);
    await expect(
      serviceFor(store).create(actorOf('u-mgr'), {
        projectId: 'p1',
        title: 'Việc',
        tagIds: ['22222222-2222-4222-8222-222222222222'],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(
      serviceFor(store).create(actorOf('u-mgr'), { projectId: 'p1', title: 'Việc', tagIds: ['x'] }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });
});

describe('WorkItemService.requestProcedure', () => {
  const DEFINITION = '6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b';

  function storeFor(items: WorkItem[], refs: { moduleKey: string }[] = []) {
    const requested: { workItemId: string; definitionId: string }[] = [];
    const projects: { projectCode?: string; projectName?: string }[] = [];
    const { store } = makeStore({ items, roles: { u1: 'member' } });
    Object.assign(store, {
      externalRef: { listByEntity: async () => refs },
      procedureRequest: {
        listByProject: async () => [],
        request: async (
          _tenant: string,
          _actor: string,
          input: { workItemId: string; definitionId: string; projectCode?: string; projectName?: string },
        ) => {
          requested.push({ workItemId: input.workItemId, definitionId: input.definitionId });
          projects.push({ projectCode: input.projectCode, projectName: input.projectName });
          return { workItemId: input.workItemId, status: 'pending' } as never;
        },
      },
    });
    return { store, requested, projects };
  }

  it('việc tạo ở dạng thủ công vẫn mở được quy trình từ nút "Quy trình"', async () => {
    const { store, requested, projects } = storeFor([item({ id: 'w1', executionType: 'manual' })]);
    await serviceFor(store).requestProcedure(actorOf('u1'), 'w1', DEFINITION);
    expect(requested).toEqual([{ workItemId: 'w1', definitionId: DEFINITION }]);
    // Mã và tên dự án đi kèm yêu cầu để hồ sơ bên Quy trình biết mình thuộc dự án nào.
    expect(projects).toEqual([{ projectCode: 'DA-1', projectName: 'Dự án' }]);
  });

  it('việc đã hoàn thành vẫn mở được quy trình (ví dụ đề nghị thanh toán)', async () => {
    const { store, requested } = storeFor([item({ id: 'w1', status: 'done' })]);
    await serviceFor(store).requestProcedure(actorOf('u1'), 'w1', DEFINITION);
    expect(requested).toHaveLength(1);
  });

  it('nhóm công việc không chạy theo quy trình', async () => {
    const { store, requested } = storeFor([item({ id: 'w1', itemType: 'phase' })]);
    await expect(
      serviceFor(store).requestProcedure(actorOf('u1'), 'w1', DEFINITION),
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(requested).toEqual([]);
  });

  it('việc đã huỷ không mở quy trình', async () => {
    const { store, requested } = storeFor([item({ id: 'w1', status: 'cancelled' })]);
    await expect(
      serviceFor(store).requestProcedure(actorOf('u1'), 'w1', DEFINITION),
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(requested).toEqual([]);
  });

  it('việc đã có hồ sơ thì không mở thêm', async () => {
    const { store, requested } = storeFor(
      [item({ id: 'w1', executionType: 'procedure' })],
      [{ moduleKey: 'procedure-engine' }],
    );
    await expect(
      serviceFor(store).requestProcedure(actorOf('u1'), 'w1', DEFINITION),
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(requested).toEqual([]);
  });
});

describe('WorkItemService.changeProcedure', () => {
  const OLD_DEFINITION = '6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b';
  const NEW_DEFINITION = '7a2e3d4c-5b6f-4071-9b8c-0d1e2f3a4b5c';
  const OK_REPLY: ReplaceProcedureInstanceResult = {
    ok: true,
    instance: {
      id: 'inst-new',
      code: 'HS-002',
      title: 'Hồ sơ mới',
      status: 'running',
      definitionId: NEW_DEFINITION,
    },
    previous: { id: 'inst-old', code: 'HS-001' },
  };

  function setup(
    options: {
      items?: WorkItem[];
      roles?: Record<string, ProjectRole>;
      refs?: { moduleKey: string; externalId: string }[];
      replace?: ProcedureInstanceReplacer['replace'];
    } = {},
  ) {
    const items =
      options.items ?? [item({ id: 'w1', executionType: 'procedure', code: 'CV-009', title: 'Việc A' })];
    const { store } = makeStore({ items, roles: options.roles ?? { u1: 'member' } });
    const replaced: unknown[] = [];
    const swaps: unknown[] = [];
    const refs = options.refs ?? [{ moduleKey: 'procedure-engine', externalId: 'inst-old' }];
    Object.assign(store, {
      externalRef: { listByEntity: async () => refs },
      procedureRequest: {
        listByProject: async () => [
          { workItemId: 'w1', definitionId: OLD_DEFINITION, status: 'started', instanceId: 'inst-old' },
        ],
        replaceStarted: async (_tenant: string, input: { instanceId: string; definitionId: string }) => {
          swaps.push(input);
          return {
            workItemId: 'w1',
            definitionId: input.definitionId,
            status: 'started',
            instanceId: input.instanceId,
          } as never;
        },
      },
    });
    const replacer: ProcedureInstanceReplacer = {
      replace:
        options.replace ??
        (async (_tenant, input) => {
          replaced.push(input);
          return OK_REPLY;
        }),
    };
    const service = new WorkItemService(store, new ProjectService(store), undefined, undefined, replacer);
    return { service, replaced, swaps };
  }

  it('đổi thành công: gửi Quy trình rồi trỏ lại hồ sơ mới, trả yêu cầu đã cập nhật', async () => {
    const { service, replaced, swaps } = setup();
    const result = await service.changeProcedure(actorOf('u1'), 'w1', NEW_DEFINITION);
    expect(replaced).toEqual([
      expect.objectContaining({
        workItemId: 'w1',
        expectedInstanceId: 'inst-old',
        definitionId: NEW_DEFINITION,
        requestedBy: 'u1',
        workItemCode: 'CV-009',
        workItemTitle: 'Việc A',
        projectCode: 'DA-1',
      }),
    ]);
    expect(swaps).toEqual([
      expect.objectContaining({
        workItemId: 'w1',
        previousInstanceId: 'inst-old',
        instanceId: 'inst-new',
        instanceCode: 'HS-002',
        definitionId: NEW_DEFINITION,
      }),
    ]);
    expect(result).toMatchObject({ status: 'started', instanceId: 'inst-new', definitionId: NEW_DEFINITION });
  });

  it('công việc chưa có hồ sơ thì không đổi được', async () => {
    const { service, replaced } = setup({ refs: [] });
    await expect(service.changeProcedure(actorOf('u1'), 'w1', NEW_DEFINITION)).rejects.toMatchObject({
      statusCode: 400,
      message: 'Công việc chưa có hồ sơ quy trình.',
    });
    expect(replaced).toEqual([]);
  });

  it('chọn lại đúng quy trình hiện tại thì từ chối, không gọi Quy trình', async () => {
    const { service, replaced } = setup();
    await expect(service.changeProcedure(actorOf('u1'), 'w1', OLD_DEFINITION)).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(replaced).toEqual([]);
  });

  it('mã quy trình sai định dạng bị từ chối', async () => {
    const { service, replaced } = setup();
    await expect(service.changeProcedure(actorOf('u1'), 'w1', 'abc')).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(replaced).toEqual([]);
  });

  it('viewer không đổi được, member đổi được', async () => {
    const viewer = setup({ roles: { u1: 'viewer' } });
    await expect(
      viewer.service.changeProcedure(actorOf('u1'), 'w1', NEW_DEFINITION),
    ).rejects.toMatchObject({ code: 'PROJECT_ROLE_FORBIDDEN' });
    expect(viewer.replaced).toEqual([]);
    const member = setup({ roles: { u1: 'member' } });
    await expect(
      member.service.changeProcedure(actorOf('u1'), 'w1', NEW_DEFINITION),
    ).resolves.toBeDefined();
  });

  it.each([
    ['nhóm công việc', { itemType: 'phase' as const }],
    ['việc đã huỷ', { status: 'cancelled' as const }],
    [
      'việc đã huỷ hiệu lực',
      { reversal: { reason: 'x', reversedBy: 'u', reversedAt: '2026-09-01T00:00:00.000Z' } as never },
    ],
  ])('%s không đổi quy trình', async (_name, overrides) => {
    const { service, replaced } = setup({ items: [item({ id: 'w1', ...overrides })] });
    await expect(service.changeProcedure(actorOf('u1'), 'w1', NEW_DEFINITION)).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(replaced).toEqual([]);
  });

  it('Quy trình từ chối: báo đúng lý do và không đổi gì ở Workspace', async () => {
    const { service, swaps } = setup({
      replace: async () => ({ ok: false, reason: 'Hồ sơ đã được xử lý nên không đổi quy trình được.' }),
    });
    await expect(service.changeProcedure(actorOf('u1'), 'w1', NEW_DEFINITION)).rejects.toMatchObject({
      statusCode: 400,
      message: 'Hồ sơ đã được xử lý nên không đổi quy trình được.',
    });
    expect(swaps).toEqual([]);
  });

  it('lỗi hạ tầng từ Quy trình thành thông báo dễ hiểu (không lộ lỗi 500) và không đổi gì ở Workspace', async () => {
    const { service, swaps } = setup({
      replace: async () => {
        throw new Error('Quy trình không trả lời (503).');
      },
    });
    await expect(service.changeProcedure(actorOf('u1'), 'w1', NEW_DEFINITION)).rejects.toMatchObject({
      code: 'VALIDATION',
      message: 'Chưa nhận được phản hồi từ module Quy trình. Hãy tải lại trang để xem hồ sơ hiện tại rồi thử lại.',
    });
    expect(swaps).toEqual([]);
  });
});

describe('WorkItemService cổng liên kết quy trình', () => {
  const DEFINITION = '6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b';

  function setup(items: WorkItem[], procedureLink: Record<string, string>) {
    const { store } = makeStore({ items, roles: { u1: 'manager' } });
    Object.assign(store, {
      settings: {
        get: async (_tenant: string, key: string) => (key === 'procedure_link' ? procedureLink : undefined),
      },
      externalRef: { listByEntity: async () => [] },
      procedureRequest: { listByProject: async () => [], request: async () => ({ status: 'pending' }) as never },
    });
    return serviceFor(store);
  }

  it('block: chặn sửa tiến độ nhập tay và báo cáo tiến độ của việc chạy theo quy trình', async () => {
    const service = setup([item({ id: 'w1', executionType: 'procedure', status: 'in_progress' })], {
      manualProgressWhenLinked: 'block',
    });
    await expect(service.update(actorOf('u1'), 'w1', { manualProgressPercent: 40 })).rejects.toThrow(
      /hồ sơ quy trình/,
    );
    // `progressPercent` là đường kéo tiến độ từ hồ sơ về, không bị chặn bởi cài đặt này.
    await expect(service.reportProgress(actorOf('u1'), 'w1', { percent: 40 })).rejects.toThrow(/hồ sơ quy trình/);
  });

  it('block: việc thủ công không bị chặn', async () => {
    const service = setup([item({ id: 'w2', executionType: 'manual', status: 'in_progress' })], {
      manualProgressWhenLinked: 'block',
    });
    const outcome = await service.reportProgress(actorOf('u1'), 'w2', { percent: 40 }).then(
      () => '',
      (error: Error) => error.message,
    );
    expect(outcome).not.toMatch(/hồ sơ quy trình/);
  });

  it('open_only: không tạo hồ sơ cho việc đã hoàn thành', async () => {
    const service = setup([item({ id: 'w3', status: 'done' })], { startProcedureStatusGate: 'open_only' });
    await expect(service.requestProcedure(actorOf('u1'), 'w3', DEFINITION)).rejects.toThrow(/đã đóng/);
  });

  it('any: vẫn tạo hồ sơ cho việc đã hoàn thành', async () => {
    const service = setup([item({ id: 'w4', status: 'done' })], { startProcedureStatusGate: 'any' });
    await expect(service.requestProcedure(actorOf('u1'), 'w4', DEFINITION)).resolves.toBeDefined();
  });

  it('open_only: không đổi quy trình của việc đã hoàn thành', async () => {
    const service = setup([item({ id: 'w5', status: 'done' })], { changeProcedureStatusGate: 'open_only' });
    await expect(service.changeProcedure(actorOf('u1'), 'w5', DEFINITION)).rejects.toThrow(/đã đóng/);
  });
});


describe('WorkItemService — quyền "xem tất cả công việc của dự án" (work_item.view_all_items)', () => {
  /** Vai tuỳ chỉnh: chỉ "Xem dự án liên quan", có hoặc không có quyền tuỳ chọn. */
  function withCustomRoles(extra: boolean) {
    const base = makeStore({
      items: [
        item({ id: 'cha', code: 'CV-1', assigneeUserId: 'u-khac' }),
        item({ id: 'con', code: 'CV-2', parentId: 'cha', depth: 1, assigneeUserId: 'u-khac' }),
        item({ id: 'chau', code: 'CV-3', parentId: 'con', depth: 2, assigneeUserId: 'u-khac' }),
        item({ id: 'cua-toi', code: 'CV-4', assigneeUserId: 'u-qa' }),
      ],
      roles: { 'u-qa': 'custom_qa' as never, 'u-ngoai': undefined as never },
    });
    const store = {
      ...base.store,
      roleDefinition: {
        list: async () => [
          {
            key: 'custom_qa',
            name: 'Kiểm soát',
            permissions: extra ? ['project.view_related', 'work_item.view_all_items'] : ['project.view_related'],
            isSystem: false,
            sortOrder: 9,
            memberCount: 1,
          },
        ],
      },
    } as unknown as WorkspaceStore;
    const roles = new ProjectRoleService(store);
    return new WorkItemService(store, new ProjectService(store, undefined, roles));
  }

  it('mặc định tắt: vai chỉ "liên quan" chỉ thấy việc của mình (không đổi hành vi hiện có)', async () => {
    const tree = await withCustomRoles(false).tree(actorOf('u-qa'), 'p1');
    expect(tree.items.map((node) => node.id)).toEqual(['cua-toi']);
    await expect(withCustomRoles(false).detail(actorOf('u-qa'), 'chau')).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it('bật quyền: thấy MỌI việc của dự án, mọi cấp, kể cả không giao cho mình', async () => {
    const tree = await withCustomRoles(true).tree(actorOf('u-qa'), 'p1');
    expect(tree.items.map((node) => node.id).sort()).toEqual(['chau', 'con', 'cha', 'cua-toi'].sort());
    await expect(withCustomRoles(true).detail(actorOf('u-qa'), 'chau')).resolves.toMatchObject({ id: 'chau' });
  });

  it('chỉ XEM: có quyền nhưng vẫn không đổi trạng thái được việc của người khác', async () => {
    await expect(
      withCustomRoles(true).changeStatus(actorOf('u-qa'), 'chau', { status: 'in_progress' }),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('người ngoài dự án vẫn 403 dù vai trong dự án khác có quyền', async () => {
    await expect(withCustomRoles(true).tree(actorOf('u-ngoai'), 'p1')).rejects.toMatchObject({
      statusCode: 403,
    });
  });
});
