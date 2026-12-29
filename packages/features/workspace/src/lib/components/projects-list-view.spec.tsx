import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { CustomerSummary, ProjectSummary } from '@enterprise-platform/contracts-workspace';
import { listAllProjects, listProjectReportGroups } from '../workspace-api';
import { downloadProjectReportXlsx, downloadProjectsXlsx } from '../project-export-xlsx';
import { PROJECT_CELL_WRAP_STORAGE_KEY } from '../project-cell-wrap';
import type { ProjectReportSheet } from '../project-report-export';
import { resetProjectListMemoryForTests } from '../project-list-memory';
import { PROJECT_NAME_MIN_WIDTH, ProjectsListView, projectColumnWidths, projectPageUrl, projectsTableMinWidth } from './projects-list-view';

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
}));

// Hộp tạo dự án không thuộc phạm vi các ca này (và kéo theo nhiều API khác).
jest.mock('./project-form', () => ({ ProjectForm: () => null }));

// Hộp thoại tạo từ hợp đồng có test riêng; ở đây chỉ xem nó được mở với nguồn nào.
jest.mock('./project-from-contract-dialog', () => ({
  ProjectFromContractDialog: (props: { open: boolean; crmContractId?: string; initialDraft?: unknown }) => {
    return props.open ? <div role="dialog" aria-label="Tạo dự án từ hợp đồng" data-crm={props.crmContractId ?? ''} /> : null;
  },
  readStoredProposalDraft: jest.fn(() => undefined),
}));

jest.mock('../project-export-xlsx', () => ({
  downloadProjectsXlsx: jest.fn(),
  downloadProjectReportXlsx: jest.fn(),
}));

jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  toast: { error: jest.fn(), success: jest.fn(), info: jest.fn(), warning: jest.fn() },
}));

const listCustomersMock = jest.requireMock('../workspace-api').listCustomers as jest.Mock;
const listAll = listAllProjects as jest.Mock;
const listReportGroups = listProjectReportGroups as jest.Mock;
const downloadReport = downloadProjectReportXlsx as jest.Mock;

const LONG_NAME = 'Thí nghiệm định kỳ thiết bị điện trạm biến áp 110kV và đường dây đấu nối nhà máy điện mặt trời';
const LONG_CUSTOMER = 'Công ty Cổ phần Năng lượng Lộc Ninh 4 - Chi nhánh Bình Phước';

const project = (patch: Partial<ProjectSummary>): ProjectSummary =>
  ({
    id: 'p-1',
    code: '26/703/',
    name: LONG_NAME,
    status: 'active',
    ownerUserId: 'u-1',
    createdBy: 'u-1',
    customerId: 'k-1',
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

const CUSTOMER = { id: 'k-1', code: 'KH-LN4', name: LONG_CUSTOMER } as unknown as CustomerSummary;

async function renderList() {
  render(<ProjectsListView onOpenProject={jest.fn()} />);
  // Tab "Tất cả" để thấy thẳng dòng dự án (các tab khác gom nhóm và mới vào thì thu gọn).
  fireEvent.click(screen.getByRole('tab', { name: /^Tất cả/ }));
  await screen.findByText(LONG_NAME);
  return screen.getByRole('table');
}

beforeEach(() => {
  window.localStorage.clear();
  listCustomersMock.mockResolvedValue([CUSTOMER]);
  listAll.mockResolvedValue([project({ reportGroupId: 'g-tn' })]);
  listReportGroups.mockResolvedValue({
    items: [
      { id: 'g-dv', name: 'Dịch vụ', sortOrder: 1 },
      { id: 'g-tn', name: 'Thí nghiệm', sortOrder: 2 },
    ],
    canEdit: false,
  });
  downloadReport.mockReset();
  (downloadProjectsXlsx as jest.Mock).mockReset();
});

afterEach(cleanup);

describe('bảng dự án: xuống dòng hay gọn một dòng', () => {
  it('mặc định chữ xuống dòng; cột khách hàng chỉ hiện mã cho gọn, tên khách hàng chỉ hiện khi rê chuột', async () => {
    const table = await renderList();
    expect(table.className).toContain('projectsWrap');
    expect(within(table).queryByText(LONG_CUSTOMER)).toBeNull();
    expect(screen.getByRole('button', { name: /Xuống dòng/ }).getAttribute('aria-pressed')).toBe('true');
  });

  it('bấm "Xuống dòng" để gọn một dòng; lựa chọn được nhớ cho lần mở sau', async () => {
    const table = await renderList();
    fireEvent.click(screen.getByRole('button', { name: /Xuống dòng/ }));
    expect(table.className).not.toContain('projectsWrap');
    expect(within(table).queryByText(LONG_CUSTOMER)).toBeNull();
    expect(screen.getByRole('button', { name: /Gọn một dòng/ }).getAttribute('aria-pressed')).toBe('false');
    expect(window.localStorage.getItem(PROJECT_CELL_WRAP_STORAGE_KEY)).toBe('compact');

    cleanup();
    const again = await renderList();
    await waitFor(() => expect(again.className).not.toContain('projectsWrap'));
  });

  it('projectPageUrl: đặt ?project=, giữ đường dẫn, bỏ khung xem nhanh, việc và tab của dự án khác', () => {
    expect(projectPageUrl('p-9', 'https://erp.test/modules/workspace?quick=p-1&item=i-1&tab=gantt&q=abc#projects')).toBe(
      'https://erp.test/modules/workspace?q=abc&project=p-9#projects',
    );
    // Đang ở mục khác (không có hash) thì link tab mới vẫn phải trỏ về trang Dự án.
    expect(projectPageUrl('p-9', 'https://erp.test/modules/workspace')).toBe('https://erp.test/modules/workspace?project=p-9#projects');
  });

  it('bấm nút giữa chuột (hoặc Ctrl+bấm) vào dòng hay tên dự án: mở dự án ở tab mới, danh sách không đổi', async () => {
    const open = jest.spyOn(window, 'open').mockImplementation(() => null);
    const table = await renderList();
    const title = within(table).getByRole('button', { name: new RegExp(LONG_NAME.slice(0, 20)) });
    const row = title.closest('tr') as HTMLElement;
    // Nút giữa: chặn chế độ tự cuộn rồi mở tab mới.
    const down = new MouseEvent('mousedown', { button: 1, bubbles: true, cancelable: true });
    title.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    fireEvent(title, new MouseEvent('auxclick', { button: 1, bubbles: true }));
    expect(open).toHaveBeenCalledTimes(1);
    expect(String(open.mock.calls[0]![0])).toContain('project=p-1');
    expect(open.mock.calls[0]![1]).toBe('_blank');
    // Bấm nút giữa ở ô khác của dòng cũng mở tab mới (một lần, không lặp qua tên dự án).
    fireEvent(within(row).getAllByRole('cell')[1]!, new MouseEvent('auxclick', { button: 1, bubbles: true }));
    expect(open).toHaveBeenCalledTimes(2);
    // Ctrl + bấm trên tên dự án.
    fireEvent.click(title, { ctrlKey: true });
    expect(open).toHaveBeenCalledTimes(3);
    // Nút phải không mở tab mới (bấm thường mở khung xem nhanh, không thuộc ca này).
    fireEvent(title, new MouseEvent('auxclick', { button: 2, bubbles: true }));
    expect(open).toHaveBeenCalledTimes(3);
    open.mockRestore();
  });

  it('bề ngang tối thiểu của bảng theo các cột đang hiện: cột "Dự án" luôn còn chỗ (không bị ép về 0 khi tìm kiếm thêm cột Nhóm)', async () => {
    const table = await renderList();
    const order = Array.from(table.querySelectorAll('thead th[data-column-id]')).map((th) => th.getAttribute('data-column-id') ?? '');
    expect(order).toContain('project');
    expect(table.style.minWidth).toBe(`${projectsTableMinWidth(order)}px`);
    // Khi tìm kiếm (danh sách phẳng có cột Nhóm) và có cột giá trị hợp đồng: tổng các cột cố định đã vượt 1380px cũ.
    const searching = ['select', 'index', 'project', 'group', 'customer', 'contractValue', 'tags', 'status', 'startDate', 'endDate', 'progress', 'createdAt', 'actions'];
    expect(projectsTableMinWidth(searching) - PROJECT_NAME_MIN_WIDTH).toBeGreaterThan(1380);
    expect(projectsTableMinWidth(['select', 'project'])).toBe(40 + PROJECT_NAME_MIN_WIDTH);
  });

  it('độ rộng đã kéo: cột "Dự án" bị lưu quá hẹp (bản lưu cũ) thì nới về mức đọc được, cột khác giữ nguyên', () => {
    expect(projectColumnWidths(undefined)).toBeUndefined();
    expect(projectColumnWidths({ project: 48, status: 90 })).toEqual({ project: 200, status: 90 });
    expect(projectColumnWidths({ project: 320, status: 90 })).toEqual({ project: 320, status: 90 });
    expect(projectColumnWidths({ status: 90 })).toEqual({ status: 90 });
  });

  it('STT vẫn đánh số và căn phải như cột số', async () => {
    const table = await renderList();
    const cell = within(table).getByText('1');
    expect(cell.className).toContain('numeric');
  });
});

describe('ô tìm kiếm (thay nút "Lọc sâu")', () => {
  const OTHER = 'Bảo trì hệ thống điện mặt trời Tân An';

  // Ô tìm được nhớ trong phiên: dọn để ca sau không bị lọc sẵn.
  afterEach(() => resetProjectListMemoryForTests());

  it('không còn nút "Lọc sâu"; có ô tìm và nút "Tìm theo"', async () => {
    await renderList();
    expect(screen.queryByRole('button', { name: /Lọc sâu/ })).toBeNull();
    expect(screen.getByLabelText('Tìm dự án')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Tìm theo/ })).toBeTruthy();
  });

  it('gõ chữ lọc ngay danh sách (không phân biệt dấu), Enter tìm liền, nút xoá trả đủ dự án', async () => {
    listAll.mockResolvedValue([project({ reportGroupId: 'g-tn' }), project({ id: 'p-2', code: '26/704/', name: OTHER, reportGroupId: 'g-tn' })]);
    await renderList();
    expect(screen.getByText(OTHER)).toBeTruthy();
    const box = screen.getByLabelText('Tìm dự án');
    fireEvent.change(box, { target: { value: 'bao tri' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(screen.queryByText(LONG_NAME)).toBeNull());
    expect(screen.getByText(OTHER)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Xoá tìm kiếm' }));
    await waitFor(() => expect(screen.getByText(LONG_NAME)).toBeTruthy());
    expect(screen.getByText(OTHER)).toBeTruthy();
  });

  it('"Tìm theo": chỉ tìm trong trường đã chọn; luôn còn ít nhất một trường', async () => {
    listAll.mockResolvedValue([project({ reportGroupId: 'g-tn' }), project({ id: 'p-2', code: '26/704/', name: OTHER, reportGroupId: 'g-tn' })]);
    await renderList();
    fireEvent.click(screen.getByRole('button', { name: /Tìm theo/ }));
    const panel = screen.getByRole('dialog', { name: 'Chọn trường để tìm' });
    // Bỏ hết trừ "Mã dự án": tìm theo tên không còn thấy.
    for (const label of ['Tên dự án', 'Mô tả', 'Khách hàng', 'Chủ nhiệm', 'Nhãn']) fireEvent.click(within(panel).getByText(label));
    const box = screen.getByLabelText('Tìm dự án');
    fireEvent.change(box, { target: { value: 'bao tri' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(screen.queryByText(OTHER)).toBeNull());
    // Trường cuối cùng không bỏ chọn được nữa: bấm vào vẫn còn tìm được theo mã.
    fireEvent.click(within(panel).getByText('Mã dự án'));
    fireEvent.change(box, { target: { value: '704' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(screen.getByText(OTHER)).toBeTruthy());
  });
});

describe('xuất theo nhóm báo cáo', () => {
  const openReportDialog = async () => {
    await renderList();
    fireEvent.click(screen.getByRole('button', { name: /Export/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Xuất theo nhóm báo cáo' }));
    expect(screen.getByRole('heading', { name: 'Xuất theo nhóm báo cáo' })).toBeTruthy();
  };
  // Nút "Export" của hộp thoại (nút cùng tên trên thanh công cụ đứng trước nó).
  const submit = () => screen.getAllByRole('button', { name: 'Export' }).at(-1) as HTMLElement;

  it('không xem được giá trị hợp đồng: báo trước các cột số sẽ trống, vẫn xuất được', async () => {
    await openReportDialog();
    expect(screen.getByText('Bạn không xem được giá trị hợp đồng nên các cột số sẽ trống.')).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Báo cáo doanh thu theo lĩnh vực/ }).getAttribute('aria-selected')).toBe(
      'true',
    );
    await act(async () => {
      fireEvent.click(submit());
    });
    await waitFor(() => expect(downloadReport).toHaveBeenCalledTimes(1));
    const [fileName, sheet] = downloadReport.mock.calls[0] as [string, ProjectReportSheet];
    expect(fileName).toMatch(/^Bao-cao-doanh-thu-theo-linh-vuc-ngay-\d{8}\.xlsx$/);
    expect(sheet.groupColumns.map((column) => column.label)).toEqual(['Dịch vụ', 'Thí nghiệm']);
    expect(sheet.projectCount).toBe(1);
    // Cùng tập dự án như cách xuất danh sách: mọi dự án xem được, không theo tab hay bộ lọc (đang ở tab Tất cả và đã tải
    // đủ thì dùng luôn danh sách vừa tải, không tải lại).
    expect(listAll.mock.lastCall?.slice(0, 2)).toEqual([20, {}]);
    expect(downloadProjectsXlsx).not.toHaveBeenCalled();
  });

  it('có giá trị hợp đồng: không hiện lời báo; đổi về kiểu chọn trường thì xuất danh sách như cũ', async () => {
    listAll.mockResolvedValue([project({ reportGroupId: 'g-tn', contractValue: 1_000 })]);
    await openReportDialog();
    expect(screen.queryByText('Bạn không xem được giá trị hợp đồng nên các cột số sẽ trống.')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: /Danh sách dự án/ }));
    expect(screen.getByText('Chọn tất cả')).toBeTruthy();
    await act(async () => {
      fireEvent.click(submit());
    });
    await waitFor(() => expect(downloadProjectsXlsx).toHaveBeenCalledTimes(1));
    expect(downloadReport).not.toHaveBeenCalled();
  });
});

describe('Tạo dự án từ hợp đồng', () => {
  afterEach(() => window.history.replaceState(null, '', '/'));

  it('UI-20: nút chỉ hiện khi có capability; bấm mở hộp thoại tải tệp', async () => {
    const { unmount } = render(<ProjectsListView onOpenProject={jest.fn()} />);
    await screen.findByText(LONG_NAME);
    // Không có capability: nút "Tạo dự án" mở thẳng form, không có menu chọn cách tạo.
    expect(screen.getByRole('button', { name: 'Tạo dự án' }).getAttribute('aria-haspopup')).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /Tạo từ hợp đồng/ })).toBeNull();
    unmount();
    render(<ProjectsListView onOpenProject={jest.fn()} canProposeFromContract />);
    fireEvent.click(await screen.findByRole('button', { name: 'Tạo dự án' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Tạo từ hợp đồng (AI)' }));
    expect(screen.getByRole('dialog', { name: 'Tạo dự án từ hợp đồng' }).getAttribute('data-crm')).toBe('');
  });

  it('UI-21: ?fromCrmContract= tự mở hộp thoại nguồn Kinh doanh và xoá tham số', async () => {
    window.history.replaceState(null, '', '/modules/workspace?fromCrmContract=c-9#projects');
    render(<ProjectsListView onOpenProject={jest.fn()} canProposeFromContract />);
    const dialog = await screen.findByRole('dialog', { name: 'Tạo dự án từ hợp đồng' });
    expect(dialog.getAttribute('data-crm')).toBe('c-9');
    expect(window.location.search).toBe('');
    expect(window.location.hash).toBe('#projects');
  });

  it('UI-22: ?fromProposalDraft=1 mà bản nháp đã hết hạn thì báo và không mở', async () => {
    window.history.replaceState(null, '', '/modules/workspace?fromProposalDraft=1#projects');
    render(<ProjectsListView onOpenProject={jest.fn()} canProposeFromContract />);
    await screen.findByText(LONG_NAME);
    expect(screen.queryByRole('dialog', { name: 'Tạo dự án từ hợp đồng' })).toBeNull();
    expect(jest.requireMock('@enterprise-platform/shared-ui').toast.warning).toHaveBeenCalledWith(expect.stringContaining('Bản nháp đã hết hạn'));
  });
});
