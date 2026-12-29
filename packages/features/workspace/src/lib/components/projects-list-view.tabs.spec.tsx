import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ProjectSummary } from '@enterprise-platform/contracts-workspace';
import { listAllProjects } from '../workspace-api';
import { clearProjectListCache } from '../project-list-cache';
import { resetProjectListMemoryForTests } from '../project-list-memory';
import type { ProjectTabConfig } from '../project-list-tabs';
import { projectTabConfigPending, readProjectTabConfig, writeProjectTabConfig } from '../project-list-tabs-storage';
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
  loadProjectTabSetting: jest.fn(),
  saveProjectTabSetting: jest.fn(),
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

/** Kho tuỳ chọn người dùng phía server (giả): cấu hình tab của người đang đăng nhập. */
let server: ProjectTabConfig | null = null;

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
  server = null;
  api['loadProjectTabSetting']?.mockReset().mockImplementation(async () => ({
    key: 'project-tabs',
    value: server,
    updatedAt: server ? '2026-12-29T00:00:00.000Z' : null,
  }));
  api['saveProjectTabSetting']?.mockReset().mockImplementation(async (value: ProjectTabConfig) => {
    server = JSON.parse(JSON.stringify(value)) as ProjectTabConfig;
    return { key: 'project-tabs', value: server, updatedAt: '2026-12-29T00:00:00.000Z' };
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
    await waitFor(() => expect(server?.enabled).toContain('status.completed'));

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

  const addTab = async (dialog: HTMLElement, name: string) => {
    fireEvent.click(within(dialog).getByRole('button', { name: /Thêm tab/ }));
    const form = within(dialog).getByRole('group', { name: 'Thêm tab' });
    if (name) fireEvent.change(within(form).getByRole('textbox', { name: 'Tên tab' }), { target: { value: name } });
    return form;
  };

  it('lỗi "thêm tab xong là mất": thêm là ghim và lưu ngay, tab hiện trên thanh, đang chọn, còn sau khi tải lại trang', async () => {
    await renderList();
    const dialog = await openCustomize();
    const form = await addTab(dialog, 'Dự án tôi quản trị');
    // Vai trò mặc định "Bạn quản trị", mọi trạng thái. Không bấm "Cập nhật".
    fireEvent.click(within(form).getByRole('button', { name: 'Thêm vào danh sách' }));

    // Cửa sổ đóng, tab mới nằm cuối phần ghim (không phải cuối danh sách dài trong cửa sổ) và được chọn ngay.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(tabLabels()).toEqual(['Đang làm', 'Lưu trữ', 'Tất cả', 'Bạn quản trị', 'Bạn thực hiện', 'Dự án tôi quản trị']);
    expect(tabByName('Dự án tôi quản trị').getAttribute('aria-selected')).toBe('true');
    expect(tabCount('Dự án tôi quản trị')).toBe(1);
    expect(visibleNames()).toEqual(['quan-tri']);

    // Đã lưu trên máy và lên server (theo người dùng sang máy khác).
    expect(readProjectTabConfig(USER)?.custom).toEqual([expect.objectContaining({ name: 'Dự án tôi quản trị', role: 'manage' })]);
    await waitFor(() => expect(server?.custom).toEqual([expect.objectContaining({ name: 'Dự án tôi quản trị' })]));
    expect(server?.enabled).toContain(server?.custom[0]?.id);
    expect(projectTabConfigPending(USER)).toBe(false);

    // Tải lại trang: tab vẫn còn và vẫn đang chọn.
    cleanup();
    await renderList();
    expect(tabByName('Dự án tôi quản trị').getAttribute('aria-selected')).toBe('true');

    // Máy khác (trình duyệt chưa có gì): lấy từ server.
    cleanup();
    window.localStorage.clear();
    resetProjectListMemoryForTests();
    await renderList();
    await waitFor(() => expect(tabLabels()).toContain('Dự án tôi quản trị'));
    expect(tabCount('Dự án tôi quản trị')).toBe(1);
  });

  it('thêm tab có điều kiện: tab chỉ lọc dự án thoả điều kiện, số đếm đúng', async () => {
    await renderList();
    const dialog = await openCustomize();
    const form = await addTab(dialog, 'Tên có "vien"');
    // Vai trò: Mọi vai trò.
    fireEvent.click(within(within(form).getByRole('group', { name: 'Vai trò' })).getByRole('textbox'));
    fireEvent.click(screen.getByRole('option', { name: 'Mọi vai trò' }));
    // Điều kiện: Tên dự án chứa "vien".
    fireEvent.click(within(within(form).getByRole('group', { name: 'Thêm điều kiện' })).getByRole('textbox'));
    fireEvent.click(screen.getByRole('option', { name: 'Tên dự án' }));
    fireEvent.change(within(form).getByRole('textbox', { name: 'Tên dự án' }), { target: { value: 'vien' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Thêm vào danh sách' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(tabByName('Tên có "vien"').getAttribute('aria-selected')).toBe('true');
    expect(visibleNames()).toEqual(['thanh-vien']);
    expect(tabCount('Tên có "vien"')).toBe(1);
    await waitFor(() =>
      expect(server?.custom[0]).toMatchObject({ role: 'any', status: 'any', groups: [[{ field: 'name', text: 'vien' }]] }),
    );
  });

  it('thêm tab giữ cả phần đã chỉnh trong cửa sổ; mở lại rồi đóng bằng X không mất gì', async () => {
    await renderList();
    let dialog = await openCustomize();
    fireEvent.click(within(dialog).getByRole('switch', { name: 'Hiện tab Hoàn thành' }));
    fireEvent.click(within(await addTab(dialog, 'Tab A')).getByRole('button', { name: 'Thêm vào danh sách' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(tabLabels()).toEqual(expect.arrayContaining(['Hoàn thành', 'Tab A']));

    // Mở lại: tab mới đang bật, nằm ngay trong phần ghim; đóng bằng X thì đóng luôn (không còn gì chưa lưu).
    dialog = await openCustomize();
    expect((within(dialog).getByRole('switch', { name: 'Hiện tab Tab A' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Đóng' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(tabLabels()).toEqual(expect.arrayContaining(['Hoàn thành', 'Tab A']));
    expect(readProjectTabConfig(USER)?.custom.map((entry) => entry.name)).toEqual(['Tab A']);
  });

  it('"Lưu tab" (sửa tab tự tạo) lưu ngay, cửa sổ vẫn mở; đóng bằng X không hỏi', async () => {
    await renderList();
    let dialog = await openCustomize();
    fireEvent.click(within(await addTab(dialog, 'Tab cũ')).getByRole('button', { name: 'Thêm vào danh sách' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    dialog = await openCustomize();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sửa tab Tab cũ' }));
    const form = within(dialog).getByRole('group', { name: 'Sửa tab' });
    fireEvent.change(within(form).getByRole('textbox', { name: 'Tên tab' }), { target: { value: 'Tab mới' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Lưu tab' }));

    expect(screen.getByRole('dialog', { name: 'Tuỳ chỉnh tab Dự án' })).toBeTruthy();
    expect(readProjectTabConfig(USER)?.custom.map((entry) => entry.name)).toEqual(['Tab mới']);
    await waitFor(() => expect(server?.custom.map((entry) => entry.name)).toEqual(['Tab mới']));
    expect(tabLabels()).toContain('Tab mới');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Đóng' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('đang gõ dở form thêm tab mà đóng thì hỏi lại, không mất ngầm', async () => {
    await renderList();
    const dialog = await openCustomize();
    await addTab(dialog, 'Chưa thêm');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Đóng' }));
    const ask = await screen.findByRole('alertdialog');
    fireEvent.click(within(ask).getByRole('button', { name: 'Không' }));
    expect((within(dialog).getByRole('textbox', { name: 'Tên tab' }) as HTMLInputElement).value).toBe('Chưa thêm');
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
    const form = await addTab(dialog, '');
    fireEvent.click(within(form).getByRole('button', { name: /Thêm vào danh sách/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Vai trò mặc định "Bạn quản trị" + mọi trạng thái: tên gợi ý là "Bạn quản trị", nay có hai tab cùng tên, tab mới đang chọn.
    const same = screen.getAllByRole('tab', { name: /^Bạn quản trị(\s|$)/ });
    expect(same).toHaveLength(2);
    expect(same[1]?.getAttribute('aria-selected')).toBe('true');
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

describe('danh sách dự án: tab lưu ở server theo người dùng', () => {
  const saved = (patch: Partial<ProjectTabConfig> = {}): ProjectTabConfig => ({
    order: ['all', 'custom-x', 'active'],
    enabled: ['all', 'custom-x', 'active'],
    known: [],
    custom: [{ id: 'custom-x', name: 'Từ máy khác', role: 'do', status: 'open' }],
    ...patch,
  });

  it('server có bản: dùng bản server (đã tuỳ chỉnh ở máy / app khác) và chép về máy', async () => {
    server = saved();
    await renderList();
    await waitFor(() => expect(tabLabels()).toContain('Từ máy khác'));
    expect(tabLabels().slice(0, 3)).toEqual(['Tất cả', 'Từ máy khác', 'Đang làm']);
    expect(readProjectTabConfig(USER)?.custom[0]?.name).toBe('Từ máy khác');
    expect(api['saveProjectTabSetting']).not.toHaveBeenCalled();
  });

  it('server chưa có, máy có bản cũ (localStorage): chuyển lên server một lần', async () => {
    writeProjectTabConfig(USER, saved({ custom: [{ id: 'custom-x', name: 'Bản cũ trên máy', role: 'manage', status: 'any' }] }));
    await renderList();
    expect(tabLabels()).toContain('Bản cũ trên máy');
    await waitFor(() => expect(server?.custom[0]?.name).toBe('Bản cũ trên máy'));
    expect(api['saveProjectTabSetting']).toHaveBeenCalledTimes(1);
    cleanup();
    await renderList();
    await act(async () => undefined);
    expect(api['saveProjectTabSetting']).toHaveBeenCalledTimes(1);
  });

  it('server lỗi lúc lưu: tab vẫn còn trên máy, lần vào trang sau tự gửi lại', async () => {
    api['saveProjectTabSetting']?.mockRejectedValueOnce({ statusCode: 503, message: 'lỗi' });
    await renderList();
    const dialog = await (async () => {
      fireEvent.click(screen.getByRole('button', { name: /Tab khác/ }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Tuỳ chỉnh' }));
      return screen.findByRole('dialog', { name: 'Tuỳ chỉnh tab Dự án' });
    })();
    fireEvent.click(within(dialog).getByRole('button', { name: /Thêm tab/ }));
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Tên tab' }), { target: { value: 'Mất mạng' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm vào danh sách' }));
    await waitFor(() => expect(projectTabConfigPending(USER)).toBe(true));
    expect(server).toBeNull();
    expect(tabLabels()).toContain('Mất mạng');

    cleanup();
    await renderList();
    await waitFor(() => expect(server?.custom[0]?.name).toBe('Mất mạng'));
    expect(projectTabConfigPending(USER)).toBe(false);
    expect(tabLabels()).toContain('Mất mạng');
  });

  it('server cũ chưa có kho tuỳ chọn (404): vẫn dùng và lưu trên máy như trước', async () => {
    api['loadProjectTabSetting']?.mockReset().mockRejectedValue({ statusCode: 404, message: 'Cannot GET' });
    await renderList();
    const dialog = await (async () => {
      fireEvent.click(screen.getByRole('button', { name: /Tab khác/ }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Tuỳ chỉnh' }));
      return screen.findByRole('dialog', { name: 'Tuỳ chỉnh tab Dự án' });
    })();
    fireEvent.click(within(dialog).getByRole('button', { name: /Thêm tab/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm vào danh sách' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(readProjectTabConfig(USER)?.custom).toHaveLength(1);
    expect(api['saveProjectTabSetting']).not.toHaveBeenCalled();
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
