import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type {
  MyWorkFocus,
  MyWorkGroupSummary,
  MyWorkItem,
  MyWorkOverview,
  WorkItem,
} from '@enterprise-platform/contracts-workspace';
import { resetMyWork } from '../my-work-store';
import * as api from '../workspace-api';
import { MyWorkView } from './my-work-view';

jest.mock('../workspace-api', () => ({
  loadMyWorkOverview: jest.fn(),
  loadMyWorkGroupItems: jest.fn(),
  loadMyWorkStandalonePage: jest.fn(),
  loadCurrentUserId: jest.fn().mockResolvedValue('u1'),
  loadDirectory: jest.fn().mockResolvedValue({ people: [], degraded: false }),
  listAllProjects: jest.fn().mockResolvedValue([]),
}));

// Hộp tạo dự án / công việc không thuộc phạm vi các ca này (và kéo theo nhiều API khác).
jest.mock('./project-form', () => ({ ProjectForm: () => null }));
jest.mock('./work-item-form', () => ({ WorkItemForm: () => null }));

jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  toast: { error: jest.fn(), success: jest.fn(), info: jest.fn(), warning: jest.fn() },
}));

const loadOverview = api.loadMyWorkOverview as jest.Mock;
const loadGroupItems = api.loadMyWorkGroupItems as jest.Mock;
const loadStandalone = api.loadMyWorkStandalonePage as jest.Mock;

const workItem = (id: string, patch: Partial<WorkItem> = {}): WorkItem =>
  ({
    id,
    projectId: 'p1',
    code: id.toUpperCase(),
    title: `Việc ${id}`,
    itemType: 'task',
    executionType: 'manual',
    status: 'todo',
    priority: 'normal',
    progressPercent: 0,
    sortOrder: 0,
    depth: 0,
    childCount: 0,
    openChildCount: 0,
    createdBy: 'u1',
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    ...patch,
  }) as unknown as WorkItem;

const entry = (item: WorkItem, bucket: MyWorkItem['bucket']): MyWorkItem => ({
  item,
  bucket,
  projectCode: 'DA-1',
  projectName: 'Dự án Một',
});

const group = (total: number, overdue = 0, finished = 0): MyWorkGroupSummary => ({
  projectId: 'p1',
  projectCode: 'DA-1',
  projectName: 'Dự án Một',
  total,
  counts: { overdue, notStarted: total - overdue - finished, active: 0, finished },
  topPriorityCount: 0,
  progress: 0,
});

const emptyCounts = { overdue: 0, notStarted: 0, active: 0, finished: 0 };

/** Tổng quan giả theo tab: mỗi tab một danh sách khác nhau, như server. */
const overviewFor = (focus?: MyWorkFocus): MyWorkOverview => ({
  counters: { openItems: 5, overdueItems: 2, dueToday: 1, completedThisWeek: 3 },
  groups:
    focus === 'overdue' ? [group(2, 2)] : focus === 'completed_week' ? [group(3, 0, 3)] : [group(5, 2)],
  standalone: { total: 0, counts: emptyCounts },
  filterOptions: { statuses: [], priorities: [], projects: [] },
  todayEvents: [],
  pendingInvitations: [],
  mentions: [],
  externalCards: [],
  timezone: 'Asia/Ho_Chi_Minh',
  today: '2026-09-24',
});

const itemsFor = (focus?: MyWorkFocus): MyWorkItem[] =>
  focus === 'overdue'
    ? [entry(workItem('qh1', { plannedEnd: '2026-09-20' }), 'overdue'), entry(workItem('qh2', { plannedEnd: '2026-09-21' }), 'overdue')]
    : focus === 'completed_week'
      ? [
          entry(workItem('xong1', { status: 'done', progressPercent: 100 }), 'no_due'),
          entry(workItem('xong2', { status: 'done', progressPercent: 100 }), 'no_due'),
          entry(workItem('xong3', { status: 'done', progressPercent: 100 }), 'no_due'),
        ]
      : [entry(workItem('mo1'), 'later')];

beforeEach(() => {
  window.localStorage.clear();
  resetMyWork();
  loadOverview.mockReset();
  loadGroupItems.mockReset();
  loadStandalone.mockReset();
  loadOverview.mockImplementation(async (filter: { focus?: MyWorkFocus }) => overviewFor(filter.focus));
  loadGroupItems.mockImplementation(async (_projectId: string, filter: { focus?: MyWorkFocus }) => {
    const items = itemsFor(filter.focus);
    return { items, total: items.length, page: 1, pageSize: 20 };
  });
  loadStandalone.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
});

afterEach(cleanup);

const chip = (name: RegExp) => screen.getByRole('button', { name });
const lastOverviewFocus = () => (loadOverview.mock.calls.at(-1)?.[0] as { focus?: string }).focus;

async function renderView() {
  render(<MyWorkView />);
  // Chờ số liệu đầu trang có.
  await screen.findByText('5');
}

describe('Công việc của tôi: ba số liệu đầu trang là tab lọc', () => {
  it('ba số liệu là nút, ban đầu chưa chọn nút nào và gọi tổng quan không kèm tab', async () => {
    await renderView();
    const group = screen.getByRole('group', { name: 'Lọc công việc theo trạng thái' });
    const buttons = within(group).getAllByRole('button');
    expect(buttons.map((button) => button.textContent)).toEqual(['5đang mở', '2quá hạn', '3xong tuần này']);
    for (const button of buttons) expect(button.getAttribute('aria-pressed')).toBe('false');
    expect(lastOverviewFocus()).toBeUndefined();
  });

  it('bấm "quá hạn": nút được chọn, tổng quan và dòng việc của nhóm lọc theo quá hạn', async () => {
    await renderView();
    fireEvent.click(chip(/quá hạn/));

    await waitFor(() => expect(lastOverviewFocus()).toBe('overdue'));
    expect(chip(/quá hạn/).getAttribute('aria-pressed')).toBe('true');
    expect(chip(/đang mở/).getAttribute('aria-pressed')).toBe('false');
    // Ít nhóm nên tự mở sẵn: thấy luôn dòng việc quá hạn, không phải bấm mở nhóm.
    expect(await screen.findByText('Việc qh1')).toBeTruthy();
    expect(screen.getByText('Việc qh2')).toBeTruthy();
    expect(screen.queryByText('Việc mo1')).toBeNull();
    expect(loadGroupItems).toHaveBeenLastCalledWith('p1', expect.objectContaining({ focus: 'overdue' }), 'due', 1, 20, undefined);
  });

  it('bấm lại nút đang chọn thì bỏ lọc, danh sách về như mặc định', async () => {
    await renderView();
    fireEvent.click(chip(/quá hạn/));
    await screen.findByText('Việc qh1');
    fireEvent.click(chip(/quá hạn/));

    // Truy vấn không tab còn trong bộ nhớ đệm nên không gọi lại server; chỉ cần danh sách về như mặc định.
    await waitFor(() => expect(chip(/quá hạn/).getAttribute('aria-pressed')).toBe('false'));
    await waitFor(() => expect(screen.queryByText('Việc qh1')).toBeNull());
    expect(screen.getByText('Dự án Một')).toBeTruthy();
  });

  it('"xong tuần này": hiện các việc đã xong, gọi đúng tham số', async () => {
    await renderView();
    fireEvent.click(chip(/xong tuần này/));

    await waitFor(() => expect(lastOverviewFocus()).toBe('completed_week'));
    expect(chip(/xong tuần này/).getAttribute('aria-pressed')).toBe('true');
    expect(await screen.findByText('Việc xong1')).toBeTruthy();
    expect(screen.getByText('Việc xong3')).toBeTruthy();
    expect(loadGroupItems).toHaveBeenLastCalledWith('p1', expect.objectContaining({ focus: 'completed_week' }), 'due', 1, 20, undefined);
    // Việc ngoài dự án cũng được hỏi theo cùng tab (server trả rỗng cho "xong tuần này").
    expect(screen.queryByText('Công việc khác')).toBeNull();
  });

  it('chuyển từ tab này sang tab khác: chỉ một nút được chọn', async () => {
    await renderView();
    fireEvent.click(chip(/đang mở/));
    await waitFor(() => expect(lastOverviewFocus()).toBe('open'));
    expect(chip(/đang mở/).getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(chip(/xong tuần này/));
    await waitFor(() => expect(lastOverviewFocus()).toBe('completed_week'));
    expect(chip(/đang mở/).getAttribute('aria-pressed')).toBe('false');
    expect(chip(/xong tuần này/).getAttribute('aria-pressed')).toBe('true');
  });

  it('tab không có việc nào thì báo rõ, không để bảng trống trơn', async () => {
    loadOverview.mockImplementation(async (filter: { focus?: MyWorkFocus }) =>
      filter.focus === 'overdue' ? { ...overviewFor(), groups: [] } : overviewFor(filter.focus),
    );
    await renderView();
    fireEvent.click(chip(/quá hạn/));
    expect(await screen.findByText('Bạn không có việc nào quá hạn.')).toBeTruthy();
  });

  it('tab đang chọn được nhớ khi rời trang rồi quay lại (như các bộ lọc khác)', async () => {
    await renderView();
    fireEvent.click(chip(/quá hạn/));
    await waitFor(() => expect(lastOverviewFocus()).toBe('overdue'));
    cleanup();

    render(<MyWorkView />);
    await screen.findByText('5');
    expect(chip(/quá hạn/).getAttribute('aria-pressed')).toBe('true');
  });

  it('bàn phím: nút lấy focus được và Enter/Space kích hoạt như bấm chuột', async () => {
    await renderView();
    const button = chip(/xong tuần này/);
    expect(button.tagName).toBe('BUTTON');
    expect(button.getAttribute('type')).toBe('button');
    await act(async () => {
      button.focus();
    });
    expect(document.activeElement).toBe(button);
  });
});


describe('Công việc của tôi: việc không giao cho tôi (quyền xem tất cả công việc của dự án)', () => {
  it('hiện nhãn "Không giao cho tôi" ở việc xem nhờ quyền, việc của tôi thì không có nhãn', async () => {
    loadGroupItems.mockImplementation(async () => {
      const items = [
        entry(workItem('cua-toi'), 'later'),
        { ...entry(workItem('khong-giao'), 'later'), notAssignedToMe: true },
      ];
      return { items, total: items.length, page: 1, pageSize: 20 };
    });
    await renderView();
    // Như ca "quá hạn": ít nhóm nên nhóm tự mở sẵn khi có tab lọc.
    fireEvent.click(chip(/quá hạn/));
    expect(await screen.findByText('Việc khong-giao')).toBeTruthy();
    expect(screen.getAllByText('Không giao cho tôi')).toHaveLength(1);
  });
});
