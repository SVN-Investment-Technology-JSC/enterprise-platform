import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ProjectSummary } from '@enterprise-platform/contracts-workspace';
import { listAllProjects } from '../workspace-api';
import { clearProjectListCache } from '../project-list-cache';
import { resetProjectListMemoryForTests } from '../project-list-memory';
import { readProjectTabConfig } from '../project-list-tabs-storage';
import { resetMyProjectLoadForTests } from './use-my-project-load';
import { ProjectsListView } from './projects-list-view';

jest.mock('../workspace-api', () => ({
  listAllProjects: jest.fn(),
  listProjects: jest.fn().mockResolvedValue({ items: [], total: 0 }),
  listCustomers: jest.fn().mockResolvedValue([]),
  listProjectTypes: jest.fn().mockResolvedValue({ items: [] }),
  listProjectGroups: jest.fn().mockResolvedValue({ items: [], canEdit: false }),
  listTags: jest.fn().mockResolvedValue({ items: [] }),
  loadDirectory: jest.fn(),
  loadMyWorkProjectLoad: jest.fn(),
  listProjectReportGroups: jest.fn(),
  listMembers: jest.fn().mockResolvedValue({ items: [] }),
}));
jest.mock('./project-form', () => ({ ProjectForm: () => null }));

const api = jest.requireMock('../workspace-api') as Record<string, jest.Mock>;
const listAll = listAllProjects as jest.Mock;

const project = (id: string, patch: Partial<ProjectSummary>): ProjectSummary =>
  ({
    id,
    code: id.toUpperCase(),
    name: `Dự án ${id}`,
    status: 'active',
    ownerUserId: 'boss',
    createdBy: 'boss',
    progressPercent: 0,
    progressMethod: 'avg_tasks',
    metadata: {},
    createdAt: '2026-10-23T02:17:00.000Z',
    updatedAt: '2026-10-23T02:17:00.000Z',
    totalItems: 0,
    closedItems: 0,
    overdueItems: 0,
    ...patch,
  }) as unknown as ProjectSummary;

const PROJECTS = [
  project('quan-tri', { myRole: 'manager', orgUnitId: 'u-kt' }),
  project('thanh-vien', { status: 'planning', myRole: 'member' }),
  project('theo-doi', { status: 'completed', archivedAt: '2026-10-30T00:00:00.000Z', myRole: 'viewer' }),
  project('da-huy', { status: 'cancelled' }),
];

const USER = 'u-me';

/** Tên tab có kèm số đếm ("Đang làm 3"). */
const tabByName = (label: string) => screen.getByRole('tab', { name: new RegExp(`^${label}(\\s|$)`) });
const tabLabels = () => screen.getAllByRole('tab').map((tab) => (tab.textContent ?? '').replace(/\d+$/, '').trim());
const tabCount = (label: string) => Number((tabByName(label).textContent ?? '').replace(label, ''));
const visibleNames = () =>
  Array.from(document.querySelectorAll('[data-project-row]')).map((row) => row.getAttribute('data-project-row'));

async function renderList(userId: string | undefined = USER) {
  render(<ProjectsListView onOpenProject={jest.fn()} currentUserId={userId} />);
  await waitFor(() => expect(tabCount('Tất cả')).toBe(PROJECTS.length));
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  clearProjectListCache();
  resetProjectListMemoryForTests();
  resetMyProjectLoadForTests();
  listAll.mockReset().mockResolvedValue(PROJECTS);
  api['loadDirectory']?.mockReset().mockResolvedValue({
    people: [{ userId: USER, displayName: 'Tôi', unitNames: ['Kỹ thuật'], orgNodeIds: ['u-kt'] }],
    orgNodes: [{ id: 'u-kt', name: 'Kỹ thuật', kind: 'unit' }],
    degraded: false,
  });
  // Tôi có một việc chưa bắt đầu ở dự án đã huỷ (không có vai trong dự án đó).
  api['loadMyWorkProjectLoad']?.mockReset().mockResolvedValue({
    items: [{ projectId: 'da-huy', open: 1, notStarted: 1, overdue: 0 }],
  });
});

afterEach(cleanup);

describe('danh sách dự án: thanh tab', () => {
  it('mặc định là bộ tab gọn, mỗi tab kèm số dự án; chỉ gọi tải danh sách một lần cho mọi tab', async () => {
    await renderList();
    expect(tabLabels()).toEqual(['Đang làm', 'Lưu trữ', 'Tất cả', 'Bạn quản trị', 'Bạn thực hiện']);
    expect(tabCount('Đang làm')).toBe(3);
    expect(tabCount('Lưu trữ')).toBe(1);
    expect(tabCount('Tất cả')).toBe(4);
    expect(tabCount('Bạn quản trị')).toBe(1);
    // Thành viên dự án "thanh-vien" và dự án "da-huy" có việc được giao cho tôi.
    await waitFor(() => expect(tabCount('Bạn thực hiện')).toBe(2));
    expect(listAll).toHaveBeenCalledTimes(1);
    expect(listAll.mock.calls[0]?.[1]).toEqual({});
  });

  it('mặc định mở "Đang làm" như trước: gom theo nhóm dự án, mọi nhóm thu gọn', async () => {
    await renderList();
    expect(tabByName('Đang làm').getAttribute('aria-selected')).toBe('true');
    expect(visibleNames()).toEqual([]);
    expect(screen.getByText('Chưa phân loại')).toBeTruthy();
  });

  it('chọn tab vai trò: chỉ còn dự án của vai đó, danh sách phẳng; chọn "Lưu trữ" thì chỉ dự án đã lưu trữ', async () => {
    await renderList();
    fireEvent.click(tabByName('Bạn quản trị'));
    expect(visibleNames()).toEqual(['quan-tri']);
    expect(tabByName('Bạn quản trị').getAttribute('aria-selected')).toBe('true');
    fireEvent.click(tabByName('Tất cả'));
    expect(visibleNames()).toHaveLength(4);
    fireEvent.click(tabByName('Lưu trữ'));
    fireEvent.click(screen.getByText('Chưa phân loại'));
    expect(visibleNames()).toEqual(['theo-doi']);
  });

  it('"Bạn thực hiện" gồm cả dự án có việc được giao cho tôi dù tôi không có vai trong dự án', async () => {
    await renderList();
    await waitFor(() => expect(tabCount('Bạn thực hiện')).toBe(2));
    fireEvent.click(tabByName('Bạn thực hiện'));
    expect(visibleNames().sort()).toEqual(['da-huy', 'thanh-vien']);
  });

  it('tab đang xem được nhớ khi quay lại trang', async () => {
    await renderList();
    fireEvent.click(tabByName('Bạn quản trị'));
    cleanup();
    await renderList();
    expect(tabByName('Bạn quản trị').getAttribute('aria-selected')).toBe('true');
    expect(visibleNames()).toEqual(['quan-tri']);
  });

  it('tab ngoài thanh: xem được từ menu "Tab khác", hiện thêm trên thanh khi đang xem', async () => {
    await renderList();
    expect(screen.queryByRole('tab', { name: /^Đã huỷ/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Tab khác/ }));
    const menu = screen.getByRole('menu', { name: 'Tab khác' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: /^Đã huỷ\s*1$/ }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(tabByName('Đã huỷ').getAttribute('aria-selected')).toBe('true');
    expect(visibleNames()).toEqual(['da-huy']);
    // Không bật cố định: chuyển tab khác thì nó rời thanh.
    fireEvent.click(tabByName('Tất cả'));
    expect(screen.queryByRole('tab', { name: /^Đã huỷ/ })).toBeNull();
  });
});

describe('danh sách dự án: bố cục thanh công cụ', () => {
  it('ô tìm kiếm đứng đầu dòng, trước bộ lọc và thanh tab (cùng bố cục "Công việc của tôi")', async () => {
    await renderList();
    const search = screen.getByRole('textbox', { name: 'Tìm dự án' });
    const filter = screen.getByRole('button', { name: /Bộ lọc/ });
    const tabs = screen.getByRole('tablist', { name: 'Danh sách dự án' });
    const before = (a: Node, b: Node) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(before(search, filter)).toBe(true);
    expect(before(search, tabs)).toBe(true);
    expect(before(filter, tabs)).toBe(true);
  });

  it('bấm "Bộ lọc" mở hộp lọc đủ nhóm', async () => {
    await renderList();
    fireEvent.click(screen.getByRole('button', { name: /Bộ lọc/ }));
    expect(screen.getByRole('dialog', { name: 'Bộ lọc dự án' })).toBeTruthy();
  });
});

describe('danh sách dự án: tuỳ chỉnh tab', () => {
  const openCustomize = async () => {
    fireEvent.click(screen.getByRole('button', { name: /Tab khác/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Tuỳ chỉnh' }));
    return screen.findByRole('dialog', { name: 'Tuỳ chỉnh tab Dự án' });
  };

  it('bật một tab, "Cập nhật": tab hiện trên thanh và được lưu theo người dùng', async () => {
    await renderList();
    const dialog = await openCustomize();
    // Tab cố định "Tất cả" không có công tắc.
    expect(within(dialog).queryByRole('switch', { name: 'Hiện tab Tất cả' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('switch', { name: 'Hiện tab Hoàn thành' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cập nhật' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(tabLabels()).toContain('Hoàn thành');
    expect(tabCount('Hoàn thành')).toBe(1);
    expect(readProjectTabConfig(USER)?.enabled).toContain('status.completed');
    expect(readProjectTabConfig('nguoi-khac')).toBeUndefined();

    // Mở lại trang: tab vẫn hiện.
    cleanup();
    await renderList();
    expect(tabLabels()).toContain('Hoàn thành');
  });

  it('tắt một tab và đổi thứ tự bằng nút lên / xuống', async () => {
    await renderList();
    const dialog = await openCustomize();
    fireEvent.click(within(dialog).getByRole('switch', { name: 'Hiện tab Bạn thực hiện' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Đưa tab Bạn quản trị lên' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cập nhật' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(tabLabels()).toEqual(['Đang làm', 'Lưu trữ', 'Tất cả', 'Bạn quản trị']);
    // Nút lên đổi chỗ với tab liền trên trong danh sách đầy đủ (kể cả tab đang tắt): "Bạn quản trị" qua mặt "Đã huỷ".
    const order = readProjectTabConfig(USER)?.order ?? [];
    expect(order.indexOf('manage')).toBeLessThan(order.indexOf('status.cancelled'));
    expect(order.indexOf('manage')).toBe(order.indexOf('status.cancelled') - 1);
  });

  it('thêm tab tự tạo (tên, vai trò, trạng thái), lọc đúng và lưu lại', async () => {
    await renderList();
    const dialog = await openCustomize();
    fireEvent.click(within(dialog).getByRole('button', { name: /Thêm tab/ }));
    const form = within(dialog).getByRole('group', { name: 'Thêm tab' });
    fireEvent.change(within(form).getByRole('textbox', { name: 'Tên tab' }), { target: { value: 'Việc tôi quản lý đang chạy' } });
    // Vai trò mặc định là "Bạn quản trị"; chọn trạng thái "Đang chạy".
    fireEvent.click(within(form).getByRole('button', { name: /Thêm vào danh sách/ }));
    expect(within(dialog).getByText('Việc tôi quản lý đang chạy')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cập nhật' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(tabLabels()).toContain('Việc tôi quản lý đang chạy');
    expect(readProjectTabConfig(USER)?.custom).toHaveLength(1);
    expect(readProjectTabConfig(USER)?.custom[0]).toMatchObject({ role: 'manage', status: 'any' });
  });

  it('form thêm tab có bộ lọc điều kiện như 1Office (thêm điều kiện, Hoặc)', async () => {
    await renderList();
    const dialog = await openCustomize();
    fireEvent.click(within(dialog).getByRole('button', { name: /Thêm tab/ }));
    const form = within(dialog).getByRole('group', { name: 'Thêm tab' });
    const filters = within(form).getByRole('group', { name: 'Bộ lọc' });
    expect(within(filters).getByRole('group', { name: 'Thêm điều kiện' })).toBeTruthy();
    // Chưa có điều kiện thì chưa có nút "Hoặc".
    expect(within(filters).queryByRole('button', { name: /Hoặc/ })).toBeNull();
  });

  it('tên tab tự tạo để trống thì lấy tên gợi ý theo vai trò và trạng thái', async () => {
    await renderList();
    const dialog = await openCustomize();
    fireEvent.click(within(dialog).getByRole('button', { name: /Thêm tab/ }));
    const form = within(dialog).getByRole('group', { name: 'Thêm tab' });
    fireEvent.click(within(form).getByRole('button', { name: /Thêm vào danh sách/ }));
    // Vai trò mặc định "Bạn quản trị" + mọi trạng thái: tên gợi ý là "Bạn quản trị", nay có hai dòng cùng tên.
    expect(within(dialog).getAllByText('Bạn quản trị')).toHaveLength(2);
    expect(within(dialog).queryByRole('alert')).toBeNull();
  });

  it('"Mặc định" trả danh sách nháp về bộ gọn, bỏ cả tab tự tạo', async () => {
    await renderList();
    let dialog = await openCustomize();
    fireEvent.click(within(dialog).getByRole('switch', { name: 'Hiện tab Hoàn thành' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cập nhật' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(tabLabels()).toContain('Hoàn thành');

    dialog = await openCustomize();
    fireEvent.click(within(dialog).getByRole('button', { name: /Mặc định/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cập nhật' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(tabLabels()).toEqual(['Đang làm', 'Lưu trữ', 'Tất cả', 'Bạn quản trị', 'Bạn thực hiện']);
  });

  it('đóng khi chưa sửa gì thì đóng luôn; đã sửa dở thì hỏi lại trước khi bỏ', async () => {
    await renderList();
    let dialog = await openCustomize();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Huỷ' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    dialog = await openCustomize();
    fireEvent.click(within(dialog).getByRole('switch', { name: 'Hiện tab Hoàn thành' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Huỷ' }));
    const ask = await screen.findByRole('alertdialog');
    expect(within(ask).getByText('Bạn có chắc chắn muốn đóng?')).toBeTruthy();
    // "Không": ở lại, vẫn giữ phần đã sửa.
    fireEvent.click(within(ask).getByRole('button', { name: 'Không' }));
    expect(screen.getByRole('dialog', { name: 'Tuỳ chỉnh tab Dự án' })).toBeTruthy();
    expect((screen.getByRole('switch', { name: 'Hiện tab Hoàn thành' }) as HTMLInputElement).checked).toBe(true);
    // Bấm ra ngoài cũng chỉ hỏi lại, rồi "Bỏ thay đổi" thì đóng và không lưu.
    fireEvent.mouseDown(document.querySelector('[role="presentation"]') as Element);
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Bỏ thay đổi' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(readProjectTabConfig(USER)).toBeUndefined();
    expect(tabLabels()).not.toContain('Hoàn thành');
  });
});

describe('danh sách dự án: tab phụ thuộc dữ liệu người xem', () => {
  it('"Phòng ban bạn" đếm theo đơn vị của người xem trong danh bạ', async () => {
    window.localStorage.setItem(
      'workspace:project-list-tabs:v1:' + USER,
      JSON.stringify({ order: ['dept', 'all'], enabled: ['dept', 'all'], known: [], custom: [] }),
    );
    await renderList();
    await waitFor(() => expect(tabCount('Phòng ban bạn')).toBe(1));
    fireEvent.click(tabByName('Phòng ban bạn'));
    expect(visibleNames()).toEqual(['quan-tri']);
  });

  it('không tải được việc được giao: các tab khác vẫn dùng bình thường, "Chờ bạn thực hiện" chưa có số', async () => {
    api['loadMyWorkProjectLoad']?.mockReset().mockRejectedValue(new Error('lỗi mạng'));
    window.localStorage.setItem(
      'workspace:project-list-tabs:v1:' + USER,
      JSON.stringify({ order: ['pending', 'all'], enabled: ['pending', 'all'], known: [], custom: [] }),
    );
    await renderList();
    expect(tabByName('Chờ bạn thực hiện').textContent).toBe('Chờ bạn thực hiện');
    fireEvent.click(tabByName('Tất cả'));
    expect(visibleNames()).toHaveLength(4);
    await act(async () => undefined);
  });
});
