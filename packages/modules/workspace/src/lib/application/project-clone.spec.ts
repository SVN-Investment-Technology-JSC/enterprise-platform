import type { CreateWorkItemRequest, Project, ProjectMember, WorkItem } from '@enterprise-platform/contracts-workspace';
import { cloneProject, cloneWorkItem, copyableItems, daysBetween, membersForClone, shiftDate } from './project-clone.js';
import type { ProjectService } from './project.service.js';
import type { WorkItemService } from './work-item.service.js';
import type { WorkspaceActor } from './workspace.application.js';

const actor: WorkspaceActor = {
  tenantId: 't1',
  userId: 'u-me',
  displayName: 'Tôi',
  isTenantAdmin: true,
  canManage: true,
  canWriteTasks: true,
  canWriteDocuments: true,
  canDeleteDocuments: true,
};

function item(id: string, extra: Partial<WorkItem> = {}): WorkItem {
  return {
    id,
    projectId: 'p-src',
    code: id.toUpperCase(),
    title: `Việc ${id}`,
    itemType: 'task',
    executionType: 'manual',
    status: 'in_progress',
    priority: 'normal',
    progressPercent: 40,
    sortOrder: 0,
    depth: 0,
    createdBy: 'u-x',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...extra,
  } as WorkItem;
}

const sourceProject = {
  id: 'p-src',
  code: 'DA-001',
  name: 'Dự án mẫu',
  description: 'Mô tả',
  status: 'active',
  ownerUserId: 'u-owner',
  orgUnitId: 'org-1',
  customerId: 'kh-1',
  projectType: 'Thi công',
  tagIds: ['tag-1'],
  startDate: '2026-03-01',
  endDate: '2026-06-30',
  progressPercent: 55,
  progressMethod: 'weighted_weight',
} as unknown as Project;

function fakes(options: { items?: WorkItem[]; failTitle?: string; membersFail?: boolean; viewAll?: boolean; checklist?: string[] } = {}) {
  const created: (CreateWorkItemRequest & { id: string })[] = [];
  const projectInputs: Record<string, unknown>[] = [];
  const setMembersCalls: { userId: string; role: string }[][] = [];
  const treeItems = options.items ?? [];
  const projects = {
    access: async () => ({
      project: sourceProject,
      role: options.viewAll === false ? 'member' : 'owner',
      isTenantAdmin: options.viewAll !== false,
      permissions: options.viewAll === false ? ['project.view_related'] : undefined,
    }),
    create: async (_a: WorkspaceActor, input: Record<string, unknown>) => {
      projectInputs.push(input);
      return { ...sourceProject, id: 'p-new', code: 'DA-002', name: String(input['name']) };
    },
    members: async (): Promise<ProjectMember[]> => [
      { id: 'm1', projectId: 'p-src', userId: 'u-owner', role: 'owner', joinedAt: '' },
      { id: 'm2', projectId: 'p-src', userId: 'u-me', role: 'manager', joinedAt: '' },
      { id: 'm3', projectId: 'p-src', userId: 'u-a', role: 'member', joinedAt: '' },
      { id: 'm4', projectId: 'p-src', userId: 'u-b', role: 'viewer', joinedAt: '' },
    ],
    setMembers: async (_a: WorkspaceActor, _id: string, input: { members: { userId: string; role: string }[] }) => {
      if (options.membersFail) throw new Error('không tìm thấy người');
      setMembersCalls.push(input.members);
      return [];
    },
    applyAutoUnits: async () => undefined,
  } as unknown as ProjectService;
  const workItems = {
    tree: async () => ({ items: treeItems }),
    checklist: async () => (options.checklist ?? []).map((title, index) => ({ id: `c${index}`, workItemId: 'x', title, done: index === 0, sortOrder: index })),
    detail: async (_a: WorkspaceActor, id: string) => {
      const made = created.find((entry) => entry.id === id);
      if (made) return { ...item(id), title: made.title, projectId: made.projectId, parentId: made.parentId } as WorkItem;
      return treeItems.find((entry) => entry.id === id) ?? item(id);
    },
    create: async (_a: WorkspaceActor, input: CreateWorkItemRequest) => {
      if (options.failTitle && input.title === options.failTitle) throw new Error('lỗi');
      const id = `n${created.length + 1}`;
      created.push({ ...input, id });
      return { id } as WorkItem;
    },
  } as unknown as WorkItemService;
  return { projects, workItems, created, projectInputs, setMembersCalls };
}

describe('ngày', () => {
  it('daysBetween và shiftDate dời đúng, giữ nguyên dạng', () => {
    expect(daysBetween('2026-03-01', '2026-03-11')).toBe(10);
    expect(daysBetween('2026-03-11', '2026-03-01')).toBe(-10);
    expect(shiftDate('2026-03-01', 10)).toBe('2026-03-11');
    expect(shiftDate('2026-12-30', 3)).toBe('2027-01-02');
    expect(shiftDate('2026-03-01T08:30:00.000Z', 1)).toBe('2026-03-02T08:30:00.000Z');
    expect(shiftDate(undefined, 5)).toBeUndefined();
    expect(shiftDate('2026-03-01', 0)).toBe('2026-03-01');
  });
});

describe('copyableItems', () => {
  it('bỏ việc đã huỷ cùng toàn bộ nhánh con', () => {
    const items = [
      item('a'),
      item('b', { parentId: 'a', depth: 1 }),
      item('c', { parentId: 'b', depth: 2 }),
      item('d', { parentId: 'a', depth: 1, status: 'cancelled' }),
      item('e', { parentId: 'd', depth: 2 }),
      item('f', { reversal: { reversedAt: 'x' } as never }),
    ];
    const plan = copyableItems(items, new Set(['a', 'f']));
    expect(plan.copy.map((entry) => entry.id)).toEqual(['a', 'b', 'c']);
    expect(plan.skipped).toBe(3); // d, e và f
  });
});

describe('membersForClone', () => {
  it('người gọi là chủ nhiệm, chủ nhiệm cũ thành quản lý, vai khác giữ, không trùng người gọi', () => {
    const members = membersForClone(
      [
        { id: '1', projectId: 'p', userId: 'u-owner', role: 'owner', joinedAt: '' },
        { id: '2', projectId: 'p', userId: 'u-me', role: 'manager', joinedAt: '' },
        { id: '3', projectId: 'p', userId: 'u-a', role: 'member', joinedAt: '' },
      ],
      'u-me',
    );
    expect(members).toEqual([
      { userId: 'u-me', role: 'owner' },
      { userId: 'u-owner', role: 'manager' },
      { userId: 'u-a', role: 'member' },
    ]);
  });
});

describe('cloneProject', () => {
  const tree = [
    item('a', {
      sortOrder: 0,
      assigneeUserId: 'u-a',
      participantUserIds: ['u-b'],
      plannedStart: '2026-03-01',
      plannedEnd: '2026-03-10',
      tagIds: ['tag-1'],
      weight: 3,
      executionType: 'procedure',
      status: 'done',
      progressPercent: 100,
    }),
    item('b', { parentId: 'a', depth: 1, sortOrder: 1, progressMethod: 'checklist', description: 'Mô tả b' }),
    item('c', { parentId: 'a', depth: 1, sortOrder: 0 }),
    item('x', { sortOrder: 1, status: 'cancelled' }),
  ];

  it('chép thông tin chung, không chép khách hàng, đặt tên bản sao, tắt việc tạo sẵn', async () => {
    const { projects, workItems, projectInputs } = fakes({ items: tree });
    const result = await cloneProject(projects, workItems, actor, 'p-src', {});
    expect(result.project.id).toBe('p-new');
    expect(projectInputs[0]).toMatchObject({
      name: 'Dự án mẫu (bản sao)',
      description: 'Mô tả',
      orgUnitId: 'org-1',
      projectType: 'Thi công',
      tagIds: ['tag-1'],
      startDate: '2026-03-01',
      endDate: '2026-06-30',
      progressMethod: 'weighted_weight',
      initialTasks: [],
    });
    expect(projectInputs[0]).not.toHaveProperty('customerId');
    expect(projectInputs[0]).not.toHaveProperty('code');
  });

  it('chép cây cha trước con, giữ thứ tự anh em, việc theo quy trình thành thủ công, không mang dữ liệu tiến hành', async () => {
    const { projects, workItems, created } = fakes({ items: tree, checklist: ['Bước 1', 'Bước 2'] });
    const result = await cloneProject(projects, workItems, actor, 'p-src', {});
    expect(created.map((entry) => entry.title)).toEqual(['Việc a', 'Việc c', 'Việc b']);
    expect(created[0]).toMatchObject({ projectId: 'p-new', executionType: 'manual', weight: 3, tagIds: ['tag-1'] });
    expect(created[0]).not.toHaveProperty('assigneeUserId');
    expect(created[0]).not.toHaveProperty('participantUserIds');
    expect(created[1]?.parentId).toBe('n1');
    expect(created[2]?.parentId).toBe('n1');
    expect(created[2]?.checklistTitles).toEqual(['Bước 1', 'Bước 2']);
    expect(result.tasks).toEqual({ created: 3, skipped: 1, failed: 0 });
  });

  it('keepAssignees giữ người phụ trách và người cùng thực hiện', async () => {
    const { projects, workItems, created } = fakes({ items: tree });
    await cloneProject(projects, workItems, actor, 'p-src', { keepAssignees: true });
    expect(created[0]).toMatchObject({ assigneeUserId: 'u-a', participantUserIds: ['u-b'] });
  });

  it('startDate mới dời ngày dự án và công việc theo cùng khoảng chênh', async () => {
    const { projects, workItems, created, projectInputs } = fakes({ items: tree });
    await cloneProject(projects, workItems, actor, 'p-src', { startDate: '2026-04-01' });
    expect(projectInputs[0]).toMatchObject({ startDate: '2026-04-01', endDate: '2026-07-31' });
    expect(created[0]).toMatchObject({ plannedStart: '2026-04-01', plannedEnd: '2026-04-10' });
  });

  it('chép thành viên: người gọi là chủ nhiệm, chủ nhiệm cũ thành quản lý', async () => {
    const { projects, workItems, setMembersCalls } = fakes({ items: tree });
    const result = await cloneProject(projects, workItems, actor, 'p-src', {});
    expect(setMembersCalls[0]).toEqual([
      { userId: 'u-me', role: 'owner' },
      { userId: 'u-owner', role: 'manager' },
      { userId: 'u-a', role: 'member' },
      { userId: 'u-b', role: 'viewer' },
    ]);
    expect(result.members).toEqual({ copied: 3, failed: false });
  });

  it('không chép thành viên khi tắt; lỗi chép thành viên không làm mất dự án mới', async () => {
    const off = fakes({ items: tree });
    const a = await cloneProject(off.projects, off.workItems, actor, 'p-src', { copyMembers: false });
    expect(off.setMembersCalls).toEqual([]);
    expect(a.members).toBeUndefined();
    const bad = fakes({ items: tree, membersFail: true });
    const b = await cloneProject(bad.projects, bad.workItems, actor, 'p-src', {});
    expect(b.project.id).toBe('p-new');
    expect(b.members).toEqual({ copied: 0, failed: true });
  });

  it('copyTasks=false chỉ tạo dự án', async () => {
    const { projects, workItems, created } = fakes({ items: tree });
    const result = await cloneProject(projects, workItems, actor, 'p-src', { copyTasks: false });
    expect(created).toEqual([]);
    expect(result.tasks).toEqual({ created: 0, skipped: 0, failed: 0 });
  });

  it('một việc lỗi thì bỏ nhánh con của nó, các việc khác vẫn được tạo', async () => {
    const { projects, workItems, created } = fakes({ items: tree, failTitle: 'Việc a' });
    const result = await cloneProject(projects, workItems, actor, 'p-src', {});
    expect(created).toEqual([]);
    expect(result.tasks).toEqual({ created: 0, skipped: 1, failed: 3 });
    expect(result.project.id).toBe('p-new');
  });

  it('người chỉ xem được một phần công việc bị từ chối TRƯỚC khi tạo dự án', async () => {
    const { projects, workItems, projectInputs } = fakes({ items: tree, viewAll: false });
    await expect(cloneProject(projects, workItems, actor, 'p-src', {})).rejects.toThrow('một phần công việc');
    expect(projectInputs).toEqual([]);
  });

  it('dời ngày khi dự án gốc chưa có ngày bắt đầu bị từ chối', async () => {
    const { projects, workItems } = fakes({ items: tree });
    (projects as unknown as { access: () => Promise<unknown> }).access = async () => ({
      project: { ...sourceProject, startDate: undefined },
      role: 'owner',
      isTenantAdmin: true,
    });
    await expect(cloneProject(projects, workItems, actor, 'p-src', { startDate: '2026-04-01' })).rejects.toThrow('chưa có ngày bắt đầu');
  });
});

describe('cloneWorkItem', () => {
  const tree = [
    item('a', { parentId: 'root', depth: 1, plannedStart: '2026-03-01', plannedEnd: '2026-03-05', sortOrder: 2 }),
    item('b', { parentId: 'a', depth: 2, sortOrder: 0 }),
    item('c', { parentId: 'a', depth: 2, sortOrder: 1, status: 'cancelled' }),
  ];

  it('nhân bản kèm việc con ngay dưới cùng cha, bản sao đặt tên "(bản sao)", bỏ việc đã huỷ', async () => {
    const { workItems, created } = fakes({ items: tree });
    const result = await cloneWorkItem(workItems, actor, 'a', {});
    expect(created.map((entry) => entry.title)).toEqual(['Việc a (bản sao)', 'Việc b']);
    expect(created[0]).toMatchObject({ projectId: 'p-src', parentId: 'root' });
    expect(created[1]?.parentId).toBe('n1');
    expect(result).toMatchObject({ created: 2, skipped: 1, failed: 0 });
  });

  it('includeChildren=false chỉ chép chính việc đó; shiftDays dời ngày; tên tuỳ chọn', async () => {
    const { workItems, created } = fakes({ items: tree });
    await cloneWorkItem(workItems, actor, 'a', { includeChildren: false, shiftDays: 7, title: 'Giai đoạn 2' });
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ title: 'Giai đoạn 2', plannedStart: '2026-03-08', plannedEnd: '2026-03-12' });
  });

  it('việc đã huỷ không nhân bản được; số ngày dời quá lớn bị từ chối', async () => {
    const { workItems } = fakes({ items: tree });
    await expect(cloneWorkItem(workItems, actor, 'c', {})).rejects.toThrow('đã huỷ');
    await expect(cloneWorkItem(workItems, actor, 'a', { shiftDays: 99999 })).rejects.toThrow('không hợp lệ');
  });
});
