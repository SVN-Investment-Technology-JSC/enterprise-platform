import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CustomerSummary, ProjectSummary } from '@enterprise-platform/contracts-workspace';
import { cloneProject, listAllProjects, listProjectReportGroups } from '../workspace-api';
import { ProjectsListView } from './projects-list-view';

jest.mock('../workspace-api', () => ({
  listAllProjects: jest.fn(),
  listProjects: jest.fn().mockResolvedValue({ items: [], total: 0 }),
  listCustomers: jest.fn(),
  listProjectTypes: jest.fn().mockResolvedValue({ items: [] }),
  listProjectGroups: jest.fn().mockResolvedValue({ items: [], canEdit: false }),
  listTags: jest.fn().mockResolvedValue({ items: [] }),
  loadDirectory: jest.fn().mockResolvedValue({ people: [], degraded: false }),
  loadMyWorkProjectLoad: jest.fn().mockResolvedValue({ items: [] }),
  listProjectReportGroups: jest.fn(),
  listMembers: jest.fn().mockResolvedValue({ items: [] }),
  cloneProject: jest.fn(),
}));

jest.mock('./project-form', () => ({ ProjectForm: () => null }));

jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  toast: { error: jest.fn(), success: jest.fn(), info: jest.fn(), warning: jest.fn() },
}));

const listCustomersMock = jest.requireMock('../workspace-api').listCustomers as jest.Mock;
const listAll = listAllProjects as jest.Mock;
const clone = cloneProject as jest.Mock;

const project = (patch: Partial<ProjectSummary>): ProjectSummary =>
  ({
    id: 'p-1',
    code: 'DA-001',
    name: 'Trạm biến áp 110kV',
    status: 'active',
    ownerUserId: 'u-1',
    createdBy: 'u-1',
    progressPercent: 0,
    progressMethod: 'avg_tasks',
    metadata: {},
    createdAt: '2026-10-23T02:17:00.000Z',
    updatedAt: '2026-10-23T02:17:00.000Z',
    totalItems: 0,
    closedItems: 0,
    overdueItems: 0,
    startDate: '2026-03-01',
    ...patch,
  }) as unknown as ProjectSummary;

async function renderList(onOpenProject = jest.fn()) {
  render(<ProjectsListView onOpenProject={onOpenProject} />);
  fireEvent.click(screen.getByRole('tab', { name: /^Tất cả/ }));
  await screen.findByText('Trạm biến áp 110kV');
  return onOpenProject;
}

beforeEach(() => {
  window.localStorage.clear();
  listCustomersMock.mockResolvedValue([] as CustomerSummary[]);
  listAll.mockResolvedValue([project({})]);
  (listProjectReportGroups as jest.Mock).mockResolvedValue({ items: [], canEdit: false });
  clone.mockReset();
});

afterEach(cleanup);

describe('menu chuột phải của dòng dự án: Nhân bản', () => {
  it('có mục "Nhân bản dự án…", chọn thì mở hộp thoại; xác nhận gọi API rồi mở dự án mới', async () => {
    clone.mockResolvedValue({
      project: { id: 'p-2', code: 'DA-002' },
      tasks: { created: 5, skipped: 0, failed: 0 },
      members: { copied: 2, failed: false },
    });
    const onOpenProject = await renderList();
    fireEvent.contextMenu(screen.getByText('Trạm biến áp 110kV'), { button: 2, clientX: 10, clientY: 10 });
    fireEvent.click(await screen.findByText('Nhân bản dự án…'));

    expect((await screen.findByLabelText('Tên dự án mới') as HTMLInputElement).value).toBe('Trạm biến áp 110kV (bản sao)');
    fireEvent.click(screen.getByRole('button', { name: 'Nhân bản' }));
    await waitFor(() =>
      expect(clone).toHaveBeenCalledWith('p-1', {
        name: 'Trạm biến áp 110kV (bản sao)',
        copyTasks: true,
        copyMembers: true,
        keepAssignees: false,
      }),
    );
    await waitFor(() => expect(onOpenProject).toHaveBeenCalledWith('p-2'));
  });

  it('dự án đã lưu trữ cũng có mục Nhân bản', async () => {
    listAll.mockResolvedValue([project({ archivedAt: '2026-11-01T00:00:00.000Z', status: 'completed' })]);
    await renderList();
    fireEvent.contextMenu(screen.getByText('Trạm biến áp 110kV'), { button: 2, clientX: 10, clientY: 10 });
    expect(await screen.findByText('Nhân bản dự án…')).toBeTruthy();
    expect(screen.getByText('Mở lưu trữ…')).toBeTruthy();
  });
});
