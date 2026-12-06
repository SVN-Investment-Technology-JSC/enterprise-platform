import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ProjectSummary, WorkItem } from '@enterprise-platform/contracts-workspace';
import type { AssistantSummaryProps } from '@enterprise-platform/feature-module-shell';
import * as api from '../workspace-api';
import { ProjectsListView } from './projects-list-view';
import { QUICK_PANEL_WIDTH_KEY } from './use-quick-project';
import { buildQuickWorkRows, sortQuickWorkItems } from './project-quick-panel';

jest.mock('../workspace-api', () => ({
  listAllProjects: jest.fn(),
  listProjects: jest.fn().mockResolvedValue({ items: [], total: 0 }),
  listCustomers: jest.fn().mockResolvedValue([]),
  listProjectTypes: jest.fn().mockResolvedValue({ items: [] }),
  listProjectGroups: jest.fn().mockResolvedValue({ items: [], canEdit: false }),
  listTags: jest.fn().mockResolvedValue({ items: [] }),
  loadDirectory: jest.fn().mockResolvedValue({ people: [], degraded: false }),
  listProjectReportGroups: jest.fn().mockResolvedValue({ items: [], canEdit: false }),
  listProjectRoles: jest.fn().mockResolvedValue({ items: [], canEdit: false }),
  listMembers: jest.fn().mockResolvedValue({ items: [] }),
  getProject: jest.fn(),
  listWorkItems: jest.fn(),
  listProjectActivity: jest.fn().mockResolvedValue({ items: [] }),
  listProjectDependencies: jest.fn().mockResolvedValue({ items: [] }),
  listProjectExternalReferences: jest.fn().mockResolvedValue({ items: [], degraded: false }),
  loadCurrentUserId: jest.fn().mockResolvedValue('u-1'),
  getWorkItem: jest.fn(),
  changeWorkItemStatus: jest.fn(),
  updateWorkItem: jest.fn(),
  updateProject: jest.fn(),
  loadUnread: jest.fn(),
  loadProjectArchiveSettings: jest.fn().mockResolvedValue({ chatOnArchived: 'block' }),
  listDocuments: jest.fn().mockResolvedValue({ items: [] }),
  listFolders: jest.fn().mockResolvedValue({ items: [] }),
  loadChatThread: jest.fn().mockResolvedValue({ messages: [], hasMore: false }),
  loadProjectChatTimeline: jest.fn(),
  sendChatMessage: jest.fn(),
}));
let mockAssistant = false;
jest.mock('@enterprise-platform/feature-module-shell', () => ({
  ...jest.requireActual('@enterprise-platform/feature-module-shell'),
  loadAssistantEnabled: () => Promise.resolve(mockAssistant),
  AssistantSummary: ({ subject, notes, onOpenNote }: AssistantSummaryProps) => (
    <section aria-label={`Tóm tắt ${subject}`}>
      {notes.map((note, index) => (
        <button key={index} type="button" onClick={() => onOpenNote?.(index)}>
          {note.text}
        </button>
      ))}
    </section>
  ),
}));

// Các form và khối nặng của khung không thuộc phạm vi các ca này (và kéo theo nhiều API khác).
jest.mock('./project-form', () => ({ ProjectForm: () => null }));
jest.mock('./work-item-form', () => ({
  WorkItemForm: ({ open }: { open: boolean }) => (open ? <div role="form" aria-label="Thêm công việc" /> : null),
}));
jest.mock('./document-panel', () => ({
  DocumentPanel: () => <p>Danh sách tài liệu</p>,
  // Hộp tải tệp của khung trao đổi: chỉ dựng khi bấm tải lên.
  UploadDialog: () => null,
}));
jest.mock('./tab-finance', () => ({ TabFinance: () => <p>Sổ chi phí</p> }));
// Lịch chọn ngày (antd) không chạy được trong jsdom: thay bằng ô nhập đơn giản, vẫn đi qua DateChip của khung.
jest.mock('./inline-cells', () => ({
  ...jest.requireActual('./inline-cells'),
  DateChip: ({ label, value, onChange }: { label: string; value?: string; onChange: (value: string) => void }) => (
    <input aria-label={label} value={value ?? ''} onChange={(event) => onChange(event.target.value)} />
  ),
}));
jest.mock('./members-dialog', () => ({ MembersDialog: () => null }));
// Các khối bên trong hộp chi tiết công việc của trang dự án (dùng lại nguyên): thay bằng bản rút gọn, chỉ đánh dấu có mặt.
jest.mock('./tab-overview', () => ({
  // Giữ đúng điểm nối của tab Trao đổi: số chưa đọc trên tab và phần trao đổi do khung truyền vào.
  TabOverview: ({
    selected,
    renderChat,
    chatUnread,
    tabRequest,
  }: {
    selected?: { code: string };
    renderChat?: () => unknown;
    chatUnread?: number;
    tabRequest?: string;
  }) => (
    <div>
      <p>Chi tiết và lịch sử tiến độ của {selected?.code}</p>
      <p>Tab Trao đổi · chưa đọc {chatUnread ?? 0}</p>
      {tabRequest ? <p>Mở thẳng tab {tabRequest}</p> : null}
      {renderChat ? (renderChat() as never) : null}
    </div>
  ),
}));
// Trao đổi của cả dự án dùng lại nguyên TabChats của trang dự án: ở đây chỉ ghi lại props để kiểm điểm nối.
const tabChatsProps: Array<Record<string, unknown>> = [];
jest.mock('./tab-chats', () => ({
  TabChats: (props: Record<string, unknown>) => {
    tabChatsProps.push(props);
    return <p>Dòng thời gian trao đổi của {String(props.projectId)}</p>;
  },
}));
jest.mock('./checklist-panel', () => ({ ChecklistPanel: () => <p>Checklist của công việc</p> }));

jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  toast: { error: jest.fn(), success: jest.fn(), info: jest.fn(), warning: jest.fn(), dismiss: jest.fn() },
}));

const mocked = api as jest.Mocked<typeof api>;

const project = (patch: Partial<ProjectSummary>): ProjectSummary =>
  ({
    id: 'p-1',
    code: 'DA-001',
    name: 'Dự án Alpha',
    status: 'active',
    ownerUserId: 'u-1',
    createdBy: 'u-1',
    progressPercent: 40,
    progressMethod: 'avg_tasks',
    metadata: {},
    createdAt: '2026-10-23T02:17:00.000Z',
    updatedAt: '2026-10-23T02:17:00.000Z',
    totalItems: 0,
    closedItems: 0,
    overdueItems: 0,
    myRole: 'owner',
    myPermissions: ['project.update_all', 'project.update_status', 'project.manage_members', 'work_item.cancel'],
    ...patch,
  }) as unknown as ProjectSummary;

const workItem = (patch: Partial<WorkItem>): WorkItem =>
  ({
    id: 'w-1',
    projectId: 'p-1',
    code: 'CV-1',
    title: 'Khảo sát hiện trường',
    itemType: 'task',
    executionType: 'manual',
    status: 'in_progress',
    priority: 'normal',
    progressPercent: 0,
    sortOrder: 1,
    depth: 0,
    createdBy: 'u-1',
    createdAt: '2026-10-23T02:17:00.000Z',
    updatedAt: '2026-10-24T02:17:00.000Z',
    assigneeUserId: 'u-1',
    ...patch,
  }) as unknown as WorkItem;

const ALPHA = project({});
const BETA = project({ id: 'p-2', code: 'DA-002', name: 'Dự án Beta' });

async function renderList(onOpenProject = jest.fn(), onOpenWorkItem?: jest.Mock) {
  render(<ProjectsListView onOpenProject={onOpenProject} onOpenWorkItem={onOpenWorkItem} />);
  // Tab "Tất cả" để thấy thẳng dòng dự án (các tab khác gom nhóm và mới vào thì thu gọn).
  fireEvent.click(screen.getByRole('tab', { name: 'Tất cả' }));
  await screen.findByText('Dự án Beta', { selector: 'span' });
  return onOpenProject;
}

/** Dòng của một dự án trong bảng danh sách. */
const rowOf = (name: string) => screen.getByText(name, { selector: 'span' }).closest('tr') as HTMLElement;
/** Ô STT của dòng: bấm vào chỗ không phải nút / ô chọn. */
const plainCellOf = (name: string) => within(rowOf(name)).getAllByRole('cell')[1] as HTMLElement;
const panel = () => screen.queryByRole('complementary', { name: /Xem nhanh dự án/ });

beforeAll(() => {
  // Mở toàn trang đánh dấu "vừa xem"; lần vẽ sau danh sách cuộn tới dòng đó bằng hai API jsdom chưa có.
  const globals = globalThis as { CSS?: { escape?: (value: string) => string } };
  globals.CSS ??= {};
  globals.CSS.escape ??= (value: string) => value;
  Element.prototype.scrollIntoView ??= jest.fn();
});

beforeEach(() => {
  tabChatsProps.length = 0;
  mockAssistant = false;
  mocked.loadUnread.mockResolvedValue({ byNode: { 'p-1': 1, 'w-1': 2 }, rolledUp: { 'w-1': 2 }, total: 3 });
  mocked.sendChatMessage.mockResolvedValue({ droppedMentions: [] } as never);
  window.localStorage.clear();
  window.history.replaceState(null, '', '/workspace#projects');
  mocked.listAllProjects.mockResolvedValue([ALPHA, BETA]);
  mocked.getProject.mockImplementation(async (id: string) => (id === 'p-2' ? BETA : ALPHA));
  mocked.listWorkItems.mockResolvedValue({ items: [workItem({})], procedureRequests: [] } as never);
  mocked.getWorkItem.mockResolvedValue(workItem({}));
  mocked.changeWorkItemStatus.mockResolvedValue(workItem({ status: 'done' }));
});

afterEach(cleanup);

describe('khung xem nhanh dự án (Split Workspace)', () => {
  it('bấm một dòng mở khung bên cạnh, không rời trang danh sách, ghi ?quick= lên đường dẫn', async () => {
    const onOpenProject = await renderList();
    fireEvent.click(plainCellOf('Dự án Alpha'));

    const aside = await screen.findByRole('complementary', { name: /Xem nhanh dự án Dự án Alpha/ });
    expect(within(aside).getByRole('heading', { name: 'Dự án Alpha' })).toBeTruthy();
    expect(within(aside).getByText('Mã: DA-001')).toBeTruthy();
    expect(onOpenProject).not.toHaveBeenCalled();
    expect(new URLSearchParams(window.location.search).get('quick')).toBe('p-1');
    // Dòng đang xem được đánh dấu; danh sách vẫn ở đó.
    expect(rowOf('Dự án Alpha').getAttribute('aria-current')).toBe('true');
    expect(rowOf('Dự án Beta')).toBeTruthy();
    // Tổng quan: thẻ số và khối Công việc (cả cây, cuộn trong khối).
    await within(aside).findByRole('list', { name: 'Công việc của dự án' });
    expect(within(aside).getByText('Đang thực hiện')).toBeTruthy();
    expect(within(aside).getByText('Khảo sát hiện trường')).toBeTruthy();
  });

  it('công ty chưa bật Trợ lý thì không đọc trao đổi của dự án', async () => {
    await renderList();
    fireEvent.click(plainCellOf('Dự án Alpha'));
    const aside = await screen.findByRole('complementary', { name: /Dự án Alpha/ });
    await within(aside).findByRole('list', { name: 'Công việc của dự án' });
    expect(within(aside).queryByRole('region', { name: /Tóm tắt/ })).toBeNull();
    expect(mocked.loadProjectChatTimeline).not.toHaveBeenCalled();
  });

  it('Trợ lý đọc tin trao đổi và lý do vướng theo thứ tự thời gian; bấm căn cứ mở đúng trao đổi', async () => {
    mockAssistant = true;
    mocked.getProject.mockResolvedValue(project({ finance: { contractValue: 987_654 } as never }));
    mocked.listWorkItems.mockResolvedValue({
      items: [
        workItem({ status: 'done', actualEnd: '2026-01-05' }),
        workItem({ id: 'w-2', code: 'CV-2', title: 'Nghiệm thu', status: 'blocked', blockedReason: 'chờ bản vẽ', statusChangedAt: '2026-10-25T02:00:00.000Z' }),
        workItem({ id: 'w-3', code: 'CV-3', title: 'Bàn giao', status: 'done', actualEnd: new Date().toLocaleDateString('sv-SE') }),
      ],
      procedureRequests: [],
    } as never);
    const message = (body: string, createdAt: string) => ({ body, createdAt, createdBy: 'u-1' });
    mocked.loadProjectChatTimeline.mockResolvedValue({
      items: [
        { entityType: 'work_item', entityId: 'w-1', message: message('đã đo xong', '2026-10-24T02:00:00.000Z') },
        { entityType: 'work_item', entityId: 'w-1', message: message(' ', '2026-10-24T03:00:00.000Z') },
        { entityType: 'project', entityId: 'p-1', message: message('Họp chốt tiến độ', '2026-10-26T02:00:00.000Z') },
      ],
      hasMore: false,
    } as never);
    await renderList();
    fireEvent.click(plainCellOf('Dự án Alpha'));
    const summary = await screen.findByRole('region', { name: 'Tóm tắt Dự án Alpha' });
    expect(within(summary).getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Khảo sát hiện trường: đã đo xong',
      'Nghiệm thu: đang vướng, chờ bản vẽ',
      'Họp chốt tiến độ',
    ]);
    const aside = screen.getByRole('complementary', { name: /Dự án Alpha/ });
    expect(within(aside).getByText('Đã hoàn thành 2 · tuần này 1')).toBeTruthy();

    fireEvent.click(within(summary).getByText('Nghiệm thu: đang vướng, chờ bản vẽ'));
    expect(await screen.findByText('Chi tiết và lịch sử tiến độ của CV-2')).toBeTruthy();
    expect(screen.getByText(/Mở thẳng tab/)).toBeTruthy();

    fireEvent.click(within(summary).getByText('Họp chốt tiến độ'));
    expect(within(aside).getByRole('tab', { name: /Trao đổi/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('chọn dự án khác thì khung đổi theo; mũi tên lên / xuống chuyển dự án', async () => {
    await renderList();
    fireEvent.click(plainCellOf('Dự án Alpha'));
    await screen.findByRole('complementary', { name: /Dự án Alpha/ });

    fireEvent.click(plainCellOf('Dự án Beta'));
    const aside = await screen.findByRole('complementary', { name: /Xem nhanh dự án Dự án Beta/ });
    expect(within(aside).getByText('Mã: DA-002')).toBeTruthy();
    expect(rowOf('Dự án Beta').getAttribute('aria-current')).toBe('true');
    expect(rowOf('Dự án Alpha').getAttribute('aria-current')).toBeNull();

    fireEvent.keyDown(document.body, { key: 'ArrowUp' });
    await screen.findByRole('complementary', { name: /Xem nhanh dự án Dự án Alpha/ });
    expect(new URLSearchParams(window.location.search).get('quick')).toBe('p-1');
  });

  it('nút "Mở toàn trang", bấm đúp dòng hay bấm đúp tên dự án đều vào trang chi tiết đầy đủ', async () => {
    const onOpenProject = await renderList();
    fireEvent.click(plainCellOf('Dự án Alpha'));
    const aside = await screen.findByRole('complementary', { name: /Dự án Alpha/ });

    fireEvent.click(within(aside).getByRole('button', { name: 'Mở toàn trang' }));
    expect(onOpenProject).toHaveBeenLastCalledWith('p-1');

    fireEvent.doubleClick(plainCellOf('Dự án Beta'));
    expect(onOpenProject).toHaveBeenLastCalledWith('p-2');

    onOpenProject.mockClear();
    fireEvent.doubleClick(screen.getByText('Dự án Beta', { selector: 'span' }));
    expect(onOpenProject).toHaveBeenCalledWith('p-2');
  });

  it('bấm một lần vào tên dự án mở khung xem nhanh, không rời danh sách', async () => {
    const onOpenProject = await renderList();
    fireEvent.click(screen.getByText('Dự án Alpha', { selector: 'span' }));
    expect(await screen.findByRole('complementary', { name: /Dự án Alpha/ })).toBeTruthy();
    expect(onOpenProject).not.toHaveBeenCalled();
  });

  it('đóng bằng nút X hoặc phím Esc; đường dẫn bỏ ?quick=', async () => {
    await renderList();
    fireEvent.click(plainCellOf('Dự án Alpha'));
    const aside = await screen.findByRole('complementary', { name: /Dự án Alpha/ });
    fireEvent.click(within(aside).getByRole('button', { name: 'Đóng khung xem nhanh' }));
    expect(panel()).toBeNull();
    expect(new URLSearchParams(window.location.search).get('quick')).toBeNull();

    fireEvent.click(plainCellOf('Dự án Beta'));
    await screen.findByRole('complementary', { name: /Dự án Beta/ });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(panel()).toBeNull();
  });

  it('tải lại trang có ?quick= thì mở lại đúng dự án; giá trị lạ bị bỏ qua', async () => {
    window.history.replaceState(null, '', '/workspace?quick=p-2#projects');
    await renderList();
    expect(await screen.findByRole('complementary', { name: /Xem nhanh dự án Dự án Beta/ })).toBeTruthy();
    cleanup();

    window.history.replaceState(null, '', '/workspace?quick=%3Cscript%3E#projects');
    await renderList();
    expect(panel()).toBeNull();
  });

  it('tích hoàn thành nhanh dùng đúng hộp xác nhận hoàn thành của trang dự án, rồi tải lại khung', async () => {
    await renderList();
    fireEvent.click(plainCellOf('Dự án Alpha'));
    const aside = await screen.findByRole('complementary', { name: /Dự án Alpha/ });
    const box = await within(aside).findByRole('checkbox', { name: 'Hoàn thành CV-1' });
    await waitFor(() => expect((box as HTMLInputElement).disabled).toBe(false));
    fireEvent.click(box);

    expect(await screen.findByText('Bạn có chắc chắn muốn hoàn thành công việc này?')).toBeTruthy();
    const confirm = await screen.findByRole('button', { name: 'Hoàn thành công việc' });
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
    const loadsBefore = mocked.getProject.mock.calls.length;
    await act(async () => {
      fireEvent.click(confirm);
    });
    await waitFor(() =>
      expect(mocked.changeWorkItemStatus).toHaveBeenCalledWith('w-1', { status: 'done', confirmedConditionIds: [] }),
    );
    await waitFor(() => expect(mocked.getProject.mock.calls.length).toBeGreaterThan(loadsBefore));
  });

  it('chip trạng thái ở khối "Công việc" của Tổng quan đổi trạng thái ngay tại chỗ (đúng bước chuyển hợp lệ)', async () => {
    mocked.listWorkItems.mockResolvedValue({
      items: [workItem({ id: 'w-3', code: 'CV-2', title: 'Nghiệm thu', status: 'todo', sortOrder: 2 })],
      procedureRequests: [],
    } as never);
    mocked.changeWorkItemStatus.mockResolvedValue(workItem({ id: 'w-3', status: 'in_progress' }));
    await renderList();
    fireEvent.click(plainCellOf('Dự án Alpha'));
    const aside = await screen.findByRole('complementary', { name: /Dự án Alpha/ });
    const chip = await within(aside).findByRole('group', { name: 'Trạng thái của CV-2' });
    fireEvent.click(chip.querySelector('input') as HTMLElement);
    fireEvent.click(await screen.findByText('Đang làm', { selector: 'span' }));
    await waitFor(() => expect(mocked.changeWorkItemStatus).toHaveBeenCalledWith('w-3', { status: 'in_progress' }));
  });

  it('đặt hạn nhanh ở khối "Công việc" của Tổng quan gọi cập nhật công việc rồi tải lại khung', async () => {
    mocked.listWorkItems.mockResolvedValue({
      items: [workItem({ id: 'w-3', code: 'CV-2', title: 'Nghiệm thu', status: 'in_progress', sortOrder: 2, plannedEnd: undefined })],
      procedureRequests: [],
    } as never);
    mocked.updateWorkItem.mockResolvedValue(workItem({ id: 'w-3' }));
    await renderList();
    fireEvent.click(plainCellOf('Dự án Alpha'));
    const aside = await screen.findByRole('complementary', { name: /Dự án Alpha/ });
    const input = await within(aside).findByLabelText('Hạn của CV-2');
    const loadsBefore = mocked.getProject.mock.calls.length;
    fireEvent.change(input, { target: { value: '2026-12-05' } });
    await waitFor(() => expect(mocked.updateWorkItem).toHaveBeenCalledWith('w-3', { plannedEnd: '2026-12-05' }));
    await waitFor(() => expect(mocked.getProject.mock.calls.length).toBeGreaterThan(loadsBefore));
  });

  it('tab Chi phí chỉ có khi server gửi số liệu tài chính; không bịa tab trống', async () => {
    await renderList();
    fireEvent.click(plainCellOf('Dự án Alpha'));
    const aside = await screen.findByRole('complementary', { name: /Dự án Alpha/ });
    await within(aside).findByRole('list', { name: 'Công việc của dự án' });
    const tabs = within(aside)
      .getAllByRole('tab')
      .map((tab) => tab.textContent?.replace(/\d+$/, ''));
    expect(tabs).toEqual(['Tổng quan', 'Công việc', 'Trao đổi', 'Tài liệu', 'Nhật ký', 'Thành viên']);

    mocked.getProject.mockResolvedValue(project({ finance: { contractValue: 10_000 } as never }));
    fireEvent.click(plainCellOf('Dự án Beta'));
    fireEvent.click(plainCellOf('Dự án Alpha'));
    await waitFor(() => expect(within(aside).getByRole('tab', { name: 'Chi phí' })).toBeTruthy());
    expect(within(aside).getByText('10.000 ₫')).toBeTruthy();
    // Tab Chi phí dùng lại TabFinance, bọc trong khung xếp lại thẻ số theo bề ngang khung.
    fireEvent.click(within(aside).getByRole('tab', { name: 'Chi phí' }));
    expect(within(aside).getByText('Sổ chi phí').parentElement?.className).toContain('finFrame');
  });

  const TREE = [
    workItem({}),
    workItem({ id: 'w-2', code: 'CV-1.1', title: 'Việc con', parentId: 'w-1', depth: 1, sortOrder: 1 }),
    workItem({ id: 'w-4', code: 'CV-1.1.1', title: 'Việc cháu', parentId: 'w-2', depth: 2, sortOrder: 1 }),
    workItem({ id: 'w-3', code: 'CV-2', title: 'Nghiệm thu', status: 'todo', sortOrder: 2, plannedEnd: '2026-12-31' }),
    workItem({ id: 'g-1', code: 'NH-1', title: 'Giai đoạn chuẩn bị', itemType: 'phase', sortOrder: 3 }),
  ];

  const openWorkTab = async () => {
    mocked.listWorkItems.mockResolvedValue({ items: TREE, procedureRequests: [] } as never);
    await renderList();
    fireEvent.click(plainCellOf('Dự án Alpha'));
    const aside = await screen.findByRole('complementary', { name: /Dự án Alpha/ });
    await within(aside).findByRole('list', { name: 'Công việc của dự án' });
    fireEvent.click(within(aside).getByRole('tab', { name: /Công việc/ }));
    return { aside, table: within(aside).getByRole('table', { name: 'Cây công việc của dự án' }) };
  };

  it('tab Công việc là cây: mặc định mở cấp 1, thu / mở nhánh và nhớ theo dự án; nhóm công việc không sửa trạng thái', async () => {
    const { aside, table } = await openWorkTab();
    expect(within(aside).getByText('4 công việc (gồm cả việc con) · 1 nhóm công việc')).toBeTruthy();
    expect(within(table).getAllByRole('columnheader').map((th) => th.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining('Mã'), expect.stringContaining('Người phụ trách')]),
    );
    // Cấp 1 mở sẵn: thấy việc con, chưa thấy việc cháu.
    expect(within(table).getByText('Việc con')).toBeTruthy();
    expect(within(table).queryByText('Việc cháu')).toBeNull();
    // Việc con cũng có ô hạn và chip trạng thái nhanh.
    expect(within(table).getByLabelText('Hạn của CV-1.1')).toBeTruthy();
    expect(within(table).getByRole('group', { name: 'Trạng thái của CV-1.1' })).toBeTruthy();
    expect((within(table).getByLabelText('Hạn của CV-2') as HTMLInputElement).value).toBe('2026-12-31');
    // Nhóm công việc: dòng nhóm, không có chip trạng thái sửa được.
    expect(within(table).getByText('Giai đoạn chuẩn bị')).toBeTruthy();
    expect(within(table).queryByRole('group', { name: 'Trạng thái của NH-1' })).toBeNull();

    fireEvent.click(within(table).getByRole('button', { name: 'Mở 1 việc con của CV-1.1' }));
    expect(within(table).getByText('Việc cháu')).toBeTruthy();
    fireEvent.click(within(table).getByRole('button', { name: 'Thu gọn 1 việc con của CV-1' }));
    expect(within(table).queryByText('Việc con')).toBeNull();
    const saved = JSON.parse(window.localStorage.getItem('workspace.projects-quick-panel.tree.p-1') ?? '[]') as string[];
    expect(saved).toEqual(['w-2']);

    fireEvent.click(within(aside).getByRole('button', { name: /Thêm công việc/ }));
    expect(screen.getByRole('form', { name: 'Thêm công việc' })).toBeTruthy();
  });

  it('bấm một công việc mở hộp chi tiết ngay trong khung; đổi trạng thái, mở việc con, mở ở trang dự án, đóng bằng X / Esc', async () => {
    const onOpenWorkItem = jest.fn();
    mocked.listWorkItems.mockResolvedValue({ items: TREE, procedureRequests: [] } as never);
    const onOpenProject = await renderList(jest.fn(), onOpenWorkItem);
    fireEvent.click(plainCellOf('Dự án Alpha'));
    const aside = await screen.findByRole('complementary', { name: /Dự án Alpha/ });
    // Tổng quan: việc có việc con hiện nhãn "n việc con"; bấm tên mở hộp.
    await within(aside).findByRole('list', { name: 'Công việc của dự án' });
    expect(within(aside).getAllByText('1 việc con').length).toBeGreaterThan(0);
    fireEvent.click(within(aside).getByRole('button', { name: /CV-1 Khảo sát hiện trường/ }));

    const dialog = await screen.findByRole('dialog', { name: 'CV-1 · Khảo sát hiện trường' });
    expect(onOpenProject).not.toHaveBeenCalled();
    expect(panel()).toBeTruthy();
    expect(within(dialog).getByText('Chi tiết và lịch sử tiến độ của CV-1')).toBeTruthy();
    expect(within(dialog).getByText('Công việc con')).toBeTruthy();

    // Đổi trạng thái ngay trong hộp: dùng đúng luồng đổi trạng thái của khung.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Hoàn thành' }));
    expect(await screen.findByText('Bạn có chắc chắn muốn hoàn thành công việc này?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Không' }));

    // Việc con mở trong cùng hộp.
    fireEvent.click(within(dialog).getByRole('button', { name: /CV-1\.1/ }));
    await screen.findByRole('dialog', { name: 'CV-1.1 · Việc con' });

    fireEvent.click(screen.getByRole('button', { name: /Mở trong trang dự án/ }));
    expect(onOpenWorkItem).toHaveBeenCalledWith('p-1', 'w-2');

    fireEvent.click(within(screen.getByRole('dialog', { name: 'CV-1.1 · Việc con' })).getByRole('button', { name: 'Đóng' }));
    expect(screen.queryByRole('dialog', { name: /CV-1\.1/ })).toBeNull();
    expect(panel()).toBeTruthy();

    // Bấm vào dòng ở tab Công việc cũng mở hộp; Esc đóng hộp mà khung vẫn mở.
    fireEvent.click(within(aside).getByRole('tab', { name: /Công việc/ }));
    const table = within(aside).getByRole('table', { name: 'Cây công việc của dự án' });
    fireEvent.click(within(table).getByText('CV-2'));
    await screen.findByRole('dialog', { name: 'CV-2 · Nghiệm thu' });
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'CV-2 · Nghiệm thu' })).toBeNull());
    expect(panel()).toBeTruthy();
  });

  it('Tổng quan: khối "Công việc (n)" liệt kê cả cây theo thứ tự cây, thu / mở nhánh, không còn link sang tab khác', async () => {
    mocked.listWorkItems.mockResolvedValue({ items: TREE, procedureRequests: [] } as never);
    await renderList();
    fireEvent.click(plainCellOf('Dự án Alpha'));
    const aside = await screen.findByRole('complementary', { name: /Dự án Alpha/ });
    const list = await within(aside).findByRole('list', { name: 'Công việc của dự án' });
    expect(within(aside).getByRole('heading', { name: 'Công việc (4)' })).toBeTruthy();
    expect(within(aside).queryByText(/Xem tất cả công việc/)).toBeNull();
    // Thứ tự cây: việc cha, việc con (cấp 1 mở sẵn), rồi việc cấp trên kế tiếp và nhóm công việc.
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((row) => row.querySelector('button:not([aria-expanded])')?.textContent?.split(' ')[0]),
    ).toEqual(['CV-1', 'CV-1.1', 'CV-2', 'NH-1']);
    // Nhánh đang thu hiện "n việc con"; mở ra thì thấy việc cháu.
    expect(within(list).getByText('1 việc con')).toBeTruthy();
    fireEvent.click(within(list).getByRole('button', { name: 'Mở 1 việc con của CV-1.1' }));
    expect(within(list).getByText(/Việc cháu/)).toBeTruthy();
    // Nhóm công việc không có ô tích hoàn thành.
    expect(within(list).queryByRole('checkbox', { name: /NH-1/ })).toBeNull();
  });

  it('Tổng quan: dự án nhiều việc hiện từng đợt 60 dòng với nút "Hiện thêm"', async () => {
    const many = Array.from({ length: 75 }, (_, index) =>
      workItem({ id: `m-${index}`, code: `CV-${index + 1}`, title: `Việc số ${index + 1}`, sortOrder: index }),
    );
    mocked.listWorkItems.mockResolvedValue({ items: many, procedureRequests: [] } as never);
    await renderList();
    fireEvent.click(plainCellOf('Dự án Alpha'));
    const aside = await screen.findByRole('complementary', { name: /Dự án Alpha/ });
    const list = await within(aside).findByRole('list', { name: 'Công việc của dự án' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(60);
    fireEvent.click(within(aside).getByRole('button', { name: 'Hiện thêm (còn 15 dòng)' }));
    expect(within(list).getAllByRole('listitem')).toHaveLength(75);
    expect(within(aside).queryByRole('button', { name: /Hiện thêm/ })).toBeNull();
  });

  it('tab Trao đổi: kênh chung của dự án (đọc + gửi) và phần trao đổi các công việc; chỉ dựng khi mở tab', async () => {
    mocked.listDocuments.mockClear();
    mocked.listFolders.mockClear();
    mocked.loadChatThread.mockClear();
    mocked.sendChatMessage.mockClear();
    await renderList();
    fireEvent.click(plainCellOf('Dự án Alpha'));
    const aside = await screen.findByRole('complementary', { name: /Dự án Alpha/ });
    const chatTab = await within(aside).findByRole('tab', { name: /^Trao đổi/ });
    await waitFor(() => expect(chatTab.textContent).toBe('Trao đổi3'));
    expect(mocked.loadChatThread).not.toHaveBeenCalled();
    expect(mocked.listDocuments).not.toHaveBeenCalled();

    fireEvent.click(chatTab);
    // Mặc định là kênh chung của dự án: tải đúng luồng `project`, có ô soạn tin.
    const projectSwitch = within(aside).getByRole('button', { name: /Chung của dự án/ });
    expect(projectSwitch.getAttribute('aria-pressed')).toBe('true');
    expect(projectSwitch.textContent).toBe('Chung của dự án 1');
    expect(within(aside).getByRole('button', { name: /Các công việc/ }).textContent).toBe('Các công việc 2');
    await waitFor(() => expect(mocked.loadChatThread).toHaveBeenCalledWith('project', 'p-1', undefined, undefined));
    await waitFor(() => expect(mocked.listDocuments).toHaveBeenCalledWith({ projectId: 'p-1' }));
    expect(mocked.listFolders).toHaveBeenCalledWith('p-1');
    // Nút trao đổi nổi của khung ứng dụng ẩn đi để không che ô soạn tin.
    expect(document.body.getAttribute('data-side-drawer')).toBe('open');

    const box = await within(aside).findByPlaceholderText(/Nhập nội dung/);
    fireEvent.change(box, { target: { value: 'Chào cả dự án' } });
    await act(async () => {
      fireEvent.keyDown(box, { key: 'Enter' });
    });
    await waitFor(() =>
      expect(mocked.sendChatMessage).toHaveBeenCalledWith(
        expect.objectContaining({ entityType: 'project', entityId: 'p-1', body: 'Chào cả dự án' }),
      ),
    );

    // Phần trao đổi của các công việc: dùng lại TabChats; bấm một công việc mở hộp ở tab Trao đổi của việc đó.
    expect(tabChatsProps).toHaveLength(0);
    fireEvent.click(within(aside).getByRole('button', { name: /Các công việc/ }));
    expect(await within(aside).findByText('Dòng thời gian trao đổi của p-1')).toBeTruthy();
    const props = tabChatsProps.at(-1) as { canUpload: boolean; onOpen: (item: unknown) => void };
    expect(props.canUpload).toBe(true);
    act(() => props.onOpen(workItem({})));
    const dialog = await screen.findByRole('dialog', { name: 'CV-1 · Khảo sát hiện trường' });
    expect(within(dialog).getByText('Mở thẳng tab chat')).toBeTruthy();
  });

  it('hộp công việc có tab Trao đổi của riêng công việc: số chưa đọc, gửi tin gọi đúng API', async () => {
    await renderList();
    fireEvent.click(plainCellOf('Dự án Alpha'));
    const aside = await screen.findByRole('complementary', { name: /Dự án Alpha/ });
    await within(aside).findByRole('list', { name: 'Công việc của dự án' });
    fireEvent.click(within(aside).getByRole('button', { name: /CV-1 Khảo sát hiện trường/ }));
    const dialog = await screen.findByRole('dialog', { name: 'CV-1 · Khảo sát hiện trường' });
    await within(dialog).findByText('Tab Trao đổi · chưa đọc 2');
    await waitFor(() => expect(mocked.loadChatThread).toHaveBeenCalledWith('work_item', 'w-1', undefined, undefined));

    const box = await within(dialog).findByPlaceholderText(/Nhập nội dung/);
    fireEvent.change(box, { target: { value: 'Đã khảo sát xong' } });
    await act(async () => {
      fireEvent.keyDown(box, { key: 'Enter' });
    });
    await waitFor(() =>
      expect(mocked.sendChatMessage).toHaveBeenCalledWith(
        expect.objectContaining({ entityType: 'work_item', entityId: 'w-1', body: 'Đã khảo sát xong' }),
      ),
    );
  });

  it('chân khung có lối "Xem chi tiết dự án" vào trang dự án đầy đủ', async () => {
    const onOpenProject = await renderList();
    fireEvent.click(plainCellOf('Dự án Alpha'));
    const aside = await screen.findByRole('complementary', { name: /Dự án Alpha/ });
    fireEvent.click(within(aside).getByRole('button', { name: /Xem chi tiết dự án/ }));
    expect(onOpenProject).toHaveBeenCalledWith('p-1');
  });

  it('nhớ bề rộng khung đã kéo cho lần mở sau', async () => {
    window.localStorage.setItem(QUICK_PANEL_WIDTH_KEY, '720');
    await renderList();
    fireEvent.click(plainCellOf('Dự án Alpha'));
    const aside = await screen.findByRole('complementary', { name: /Dự án Alpha/ });
    expect(aside.style.getPropertyValue('--quick-panel-w')).toBe('720px');
    const handle = within(aside).getByRole('separator', { name: 'Kéo để đổi bề rộng khung' });
    fireEvent.keyDown(handle, { key: 'ArrowLeft' });
    expect(window.localStorage.getItem(QUICK_PANEL_WIDTH_KEY)).toBe('744');
  });
});

describe('sortQuickWorkItems', () => {
  const items = [
    workItem({ id: 'a', code: 'CV-10', title: 'B', sortOrder: 2, plannedEnd: '2026-12-01' }),
    workItem({ id: 'b', code: 'CV-2', title: 'A', sortOrder: 1 }),
    workItem({ id: 'c', code: 'CV-3', title: 'C', sortOrder: 3, plannedEnd: '2026-11-01' }),
  ];
  const nameOf = (id: string | undefined) => id ?? '';

  it('không sắp theo cột thì giữ thứ tự trong cây', () => {
    expect(sortQuickWorkItems(items, undefined, nameOf).map((item) => item.id)).toEqual(['b', 'a', 'c']);
  });

  it('mã so theo số; ô trống (chưa có hạn) luôn xuống cuối dù tăng hay giảm', () => {
    expect(sortQuickWorkItems(items, { column: 'code', direction: 'asc' }, nameOf).map((item) => item.code)).toEqual([
      'CV-2',
      'CV-3',
      'CV-10',
    ]);
    expect(sortQuickWorkItems(items, { column: 'due', direction: 'asc' }, nameOf).map((item) => item.id)).toEqual([
      'c',
      'a',
      'b',
    ]);
    expect(sortQuickWorkItems(items, { column: 'due', direction: 'desc' }, nameOf).map((item) => item.id)).toEqual([
      'a',
      'c',
      'b',
    ]);
  });
});

describe('buildQuickWorkRows', () => {
  const items = [
    workItem({ id: 'a', code: 'A', title: 'Bê', sortOrder: 1 }),
    workItem({ id: 'a2', code: 'A.2', title: 'Ca', parentId: 'a', sortOrder: 1 }),
    workItem({ id: 'a1', code: 'A.1', title: 'An', parentId: 'a', sortOrder: 2 }),
    workItem({ id: 'b', code: 'B', title: 'An', sortOrder: 2 }),
    workItem({ id: 'x', code: 'X', title: 'Mồ côi', parentId: 'khong-co', sortOrder: 3 }),
  ];
  const nameOf = (id: string | undefined) => id ?? '';

  it('con nằm ngay dưới cha, thụt theo cấp; nhánh đóng thì ẩn con; việc mất cha coi là cấp trên', () => {
    const open = buildQuickWorkRows(items, undefined, nameOf, new Set(['a']));
    expect(open.map((row) => `${row.item.id}:${row.level}`)).toEqual(['a:0', 'a2:1', 'a1:1', 'b:0', 'x:0']);
    expect(open[0]?.childCount).toBe(2);
    expect(buildQuickWorkRows(items, undefined, nameOf, new Set()).map((row) => row.item.id)).toEqual(['a', 'b', 'x']);
  });

  it('sắp theo cột chỉ đổi thứ tự trong cùng cấp, giữ cha – con liền nhau', () => {
    const rows = buildQuickWorkRows(items, { column: 'title', direction: 'asc' }, nameOf, new Set(['a']));
    expect(rows.map((row) => row.item.id)).toEqual(['b', 'a', 'a1', 'a2', 'x']);
  });
});
