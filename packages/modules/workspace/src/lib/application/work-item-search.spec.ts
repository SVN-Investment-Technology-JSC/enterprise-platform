import type { WorkItem } from '@enterprise-platform/contracts-workspace';
import type { ProjectService } from './project.service.js';
import { WorkItemService } from './work-item.service.js';
import type { WorkspaceActor } from './workspace.application.js';
import type { WorkspaceStore } from './workspace-store.port.js';

const actor = { tenantId: 't1', userId: 'me' } as WorkspaceActor;
const item = (code: string, patch: Partial<WorkItem> = {}) =>
  ({ id: code, code, title: code, status: 'todo', assigneeUserId: 'other', ...patch }) as WorkItem;

function serviceWith(codes: readonly string[], items: readonly WorkItem[], permissions = ['project.view_all'], total = codes.length) {
  const projects = {
    list: async () => ({ items: codes.map((code) => ({ id: code, code, name: `Dự án ${code}` })), total }),
    access: async () => ({ role: 'member', permissions }),
  } as unknown as ProjectService;
  const store = {
    workItem: { listByProject: async () => items },
    procedureRequest: { listByProject: async () => [] },
  } as unknown as WorkspaceStore;
  return new WorkItemService(store, projects);
}

const codesOf = (rows: readonly WorkItem[]) => rows.map((row) => row.code);

describe('WorkItemService.search', () => {
  const items = [
    item('late', { plannedEnd: '2020-01-01' }),
    item('late-done', { plannedEnd: '2020-01-01', status: 'done' }),
    item('stuck', { status: 'blocked' }),
  ];

  it('lọc việc quá hạn, đang vướng, chưa xong; không lọc thì trả mọi việc kèm tên dự án', async () => {
    const service = serviceWith(['DA-1'], items);
    expect(codesOf(await service.search(actor, { project: 'DA', state: 'overdue' }))).toEqual(['late']);
    expect(codesOf(await service.search(actor, { project: 'DA', state: 'blocked' }))).toEqual(['stuck']);
    expect(codesOf(await service.search(actor, { project: 'DA', state: 'open' }))).toEqual(['late', 'stuck']);
    const all = await service.search(actor, { project: 'DA' });
    expect(all).toHaveLength(3);
    expect(all[0]).toMatchObject({ projectCode: 'DA-1', projectName: 'Dự án DA-1' });
  });

  it('người chỉ xem được việc liên quan thì không thấy việc của người khác', async () => {
    const service = serviceWith(['DA-1'], [item('mine', { assigneeUserId: 'me' }), item('theirs')], []);
    expect(codesOf(await service.search(actor, { project: 'DA' }))).toEqual(['mine']);
  });

  it('gõ đúng mã thì chỉ lấy dự án đó; từ khoá khớp quá nhiều dự án thì báo lỗi', async () => {
    const exact = await serviceWith(['DA-1', 'DA-10'], items, undefined, 50).search(actor, { project: 'da-1' });
    expect(new Set(exact.map((row) => row.projectCode))).toEqual(new Set(['DA-1']));
    await expect(serviceWith(['DA-1'], items, undefined, 50).search(actor, { project: 'DA' })).rejects.toThrow('Có 50 dự án khớp');
    await expect(serviceWith([], []).search(actor, {})).rejects.toThrow('Dự án không được để trống');
  });
});
