import type { ReportCenterCatalog, ReportDocument } from '@enterprise-platform/contracts-workspace';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as api from '../../workspace-api';
import { ReportCenter } from './report-center';

jest.mock('../../workspace-api', () => ({
  loadReportCenterCatalog: jest.fn(),
  loadReportCenterReport: jest.fn(),
  fetchReportCenterFile: jest.fn(),
  listAllProjects: jest.fn(async () => []),
  listProjectGroups: jest.fn(async () => ({ items: [] })),
  listCustomers: jest.fn(async () => []),
  loadDirectory: jest.fn(async () => ({ people: [], orgNodes: [], degraded: false })),
}));
const saveBlob = jest.fn();
jest.mock('../../report-center-model', () => ({ ...jest.requireActual('../../report-center-model'), saveBlob: (...args: unknown[]) => saveBlob(...args) }));

const mocked = api as jest.Mocked<typeof api>;

const catalog = (over: Partial<ReportCenterCatalog> = {}): ReportCenterCatalog => ({
  canSeeMoney: true,
  items: [
    { key: 'my-tasks', name: 'Công việc của tôi', description: 'Việc được giao cho bạn.', audience: 'staff', params: ['period', 'projects'], required: [], hasMoney: false, formats: ['xlsx', 'pdf', 'docx', 'csv'] },
    { key: 'project-detail', name: 'Báo cáo chi tiết một dự án', description: 'Hồ sơ đầy đủ một dự án.', audience: 'manager', params: ['project'], required: ['project'], hasMoney: true, formats: ['xlsx', 'pdf', 'docx', 'csv'] },
    { key: 'portfolio', name: 'Tổng quan danh mục dự án', description: 'Danh mục.', audience: 'executive', params: [], required: [], hasMoney: true, formats: ['xlsx', 'pdf', 'docx', 'csv'] },
  ],
  ...over,
});

const rows = Array.from({ length: 25 }, (_, index) => ({ code: `CV${String(index + 1).padStart(2, '0')}`, title: `Việc số ${index + 1}`, end: '2026-12-01', percent: index * 4, state: { v: index % 2 ? 'Quá hạn' : 'Đúng hạn', tone: index % 2 ? ('bad' as const) : ('good' as const) } }));

const doc = (): ReportDocument => ({
  key: 'my-tasks',
  title: 'Công việc của tôi',
  subtitle: 'Lê Quang Minh · tính đến 06/12/2026',
  audience: 'staff',
  header: { company: 'Công ty TNHH Kỹ thuật Thí nghiệm An Phát', scopeText: 'Dữ liệu của chính người xuất', filters: [], generatedBy: 'Lê Quang Minh', generatedAt: '2026-12-06T08:30:00.000Z' },
  fileName: 'CongViecCuaToi_CaNhan_20261206',
  orientation: 'landscape',
  notices: ['Phần vật tư xuất kho không có trong báo cáo vì module Kho chưa bật.'],
  generatedAt: '2026-12-06T08:30:00.000Z',
  blocks: [
    { type: 'kpis', title: 'Tổng quan', items: [{ label: 'Giá trị hợp đồng', value: 21_100_000_000, format: 'money', tone: 'good' }, { label: 'Quá hạn', value: 4, format: 'number', tone: 'bad', hint: '1 việc vướng mắc' }] },
    { type: 'facts', title: 'Thông tin chung', items: [{ label: 'Mã dự án', value: 'DA-2026-001' }] },
    { type: 'chart', title: 'Công việc theo trạng thái', kind: 'pie', labels: ['Hoàn thành', 'Đang làm'], series: [{ name: 'Số việc', values: [3, 1], pointTones: ['good', 'info'] }] },
    { type: 'chart', title: 'Tiến độ theo giai đoạn', kind: 'hbar', format: 'percent', labels: ['Giai đoạn 1'], series: [{ name: 'Hoàn thành', values: [80] }] },
    {
      type: 'gantt', title: 'Sơ đồ Gantt', start: '2026-02-01', end: '2026-12-31', today: '2026-12-06',
      rows: [{ label: 'GD1 · Chuẩn bị', kind: 'phase', start: '2026-02-01', end: '2026-05-01', percent: 100, tone: 'good' }, { label: 'CV1 · Khảo sát', kind: 'task', start: '2026-02-01', end: '2026-03-01', percent: 50, tone: 'bad' }],
    },
    {
      type: 'table', title: 'Danh sách công việc', note: 'Ghi chú của bảng.',
      columns: [{ key: 'code', label: 'Mã việc' }, { key: 'title', label: 'Công việc', wrap: true }, { key: 'end', label: 'Hạn', format: 'date' }, { key: 'percent', label: 'Hoàn thành', format: 'percent', bar: true }, { key: 'state', label: 'Tình trạng' }],
      rows,
      totals: { code: 'Tổng', title: '25 việc' },
    },
  ],
});

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
  window.localStorage.clear();
});

async function open(name: string) {
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(name) }));
}

describe('Trung tâm báo cáo: thư viện', () => {
  it('thẻ báo cáo nhóm theo đối tượng, mỗi thẻ chỉ có tên và nút mở (không còn mô tả)', async () => {
    mocked.loadReportCenterCatalog.mockResolvedValue(catalog());
    render(<ReportCenter />);
    expect(await screen.findByRole('region', { name: 'Nhân viên' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Quản lý dự án và trưởng phòng' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Lãnh đạo' })).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Nhân viên' })).queryByText('Việc được giao cho bạn.')).toBeNull();
    expect(within(screen.getByRole('region', { name: 'Lãnh đạo' })).getByRole('button', { name: /Tổng quan danh mục dự án/ })).toBeTruthy();
  });

  it('người không được xem tiền thấy nhãn "Không gồm số tiền" ở báo cáo có phần tiền', async () => {
    mocked.loadReportCenterCatalog.mockResolvedValue(catalog({ canSeeMoney: false }));
    render(<ReportCenter />);
    await screen.findByRole('region', { name: 'Nhân viên' });
    expect(screen.getAllByText('Không gồm số tiền')).toHaveLength(2);
  });

  it('chỉ nhóm được phép: nhân viên chỉ thấy nhóm Nhân viên', async () => {
    mocked.loadReportCenterCatalog.mockResolvedValue(catalog({ items: catalog().items.slice(0, 1) }));
    render(<ReportCenter />);
    await screen.findByRole('region', { name: 'Nhân viên' });
    expect(screen.queryByRole('region', { name: 'Lãnh đạo' })).toBeNull();
  });

  it('không có báo cáo nào hoặc lỗi tải: thông báo tiếng Việt, không vỡ giao diện', async () => {
    mocked.loadReportCenterCatalog.mockResolvedValueOnce(catalog({ items: [] }));
    const first = render(<ReportCenter />);
    expect(await screen.findByText(/chưa có báo cáo nào/)).toBeTruthy();
    first.unmount();
    mocked.loadReportCenterCatalog.mockRejectedValueOnce({ message: 'Máy chủ bận.' });
    render(<ReportCenter />);
    expect((await screen.findByRole('alert')).textContent).toBe('Máy chủ bận.');
  });
});

describe('Trung tâm báo cáo: chạy một báo cáo', () => {
  beforeEach(() => {
    mocked.loadReportCenterCatalog.mockResolvedValue(catalog());
    mocked.loadReportCenterReport.mockResolvedValue(doc());
  });

  it('mở báo cáo: gọi server với khoá báo cáo, vẽ đủ khối (thẻ số, thông tin chung, biểu đồ, Gantt, bảng) và lưu ý', async () => {
    render(<ReportCenter />);
    await open('Công việc của tôi');
    await waitFor(() => expect(mocked.loadReportCenterReport).toHaveBeenCalledWith('my-tasks', expect.any(Object)));
    expect(await screen.findByRole('article', { name: 'Công việc của tôi' })).toBeTruthy();
    expect(screen.getByText('21,1 tỷ đ')).toBeTruthy();
    expect(screen.getByText('1 việc vướng mắc')).toBeTruthy();
    expect(screen.getByText('DA-2026-001')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Công việc theo trạng thái' })).toBeTruthy();
    expect(screen.getByText('GD1 · Chuẩn bị')).toBeTruthy();
    expect(screen.getByText('Hôm nay')).toBeTruthy();
    expect(screen.getByRole('note').textContent).toContain('module Kho chưa bật');
    expect(screen.getByText('Công ty TNHH Kỹ thuật Thí nghiệm An Phát')).toBeTruthy();
  });

  it('báo cáo chi tiết dự án chưa chọn dự án: nhắc chọn, KHÔNG gọi server, vẫn có nút xuất nhưng khoá', async () => {
    render(<ReportCenter />);
    await open('Báo cáo chi tiết một dự án');
    expect(await screen.findByText('Hãy chọn dự án cần báo cáo.')).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(mocked.loadReportCenterReport).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: /Xuất Excel/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('lỗi server hiện nguyên câu tiếng Việt', async () => {
    mocked.loadReportCenterReport.mockRejectedValue({ message: 'Bạn không có quyền xem báo cáo này.' });
    render(<ReportCenter />);
    await open('Công việc của tôi');
    expect((await screen.findByRole('alert')).textContent).toBe('Bạn không có quyền xem báo cáo này.');
  });

  it('xuất Excel, PDF, Word, CSV: gọi đúng định dạng với đúng tham số và lưu tệp với tên do server đặt', async () => {
    mocked.fetchReportCenterFile.mockResolvedValue({ blob: new Blob(['x']), fileName: 'CongViecCuaToi_CaNhan_20261206.xlsx' });
    render(<ReportCenter />);
    await open('Công việc của tôi');
    await screen.findByRole('article', { name: 'Công việc của tôi' });
    for (const [label, format] of [['Xuất Excel', 'xlsx'], ['Xuất PDF', 'pdf'], ['Xuất Word', 'docx'], ['CSV', 'csv']] as const) {
      fireEvent.click(screen.getByRole('button', { name: new RegExp(label) }));
      await waitFor(() => expect(mocked.fetchReportCenterFile).toHaveBeenLastCalledWith('my-tasks', expect.any(Object), format));
    }
    await waitFor(() => expect(saveBlob).toHaveBeenCalledTimes(4));
    expect(saveBlob).toHaveBeenCalledWith(expect.any(Blob), 'CongViecCuaToi_CaNhan_20261206.xlsx');
  });

  it('chọn nội dung: xem trước và tệp cùng bỏ phần, trường đã bỏ; nhớ cho lần mở sau', async () => {
    mocked.fetchReportCenterFile.mockResolvedValue({ blob: new Blob(['x']), fileName: 'a.xlsx' });
    const first = render(<ReportCenter />);
    await open('Công việc của tôi');
    await screen.findByRole('article', { name: 'Công việc của tôi' });
    fireEvent.click(screen.getByRole('button', { name: 'Chọn nội dung' }));
    const dialog = screen.getByRole('dialog', { name: 'Chọn nội dung báo cáo' });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Thông tin chung' }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Hạn' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Áp dụng' }));
    expect(screen.queryByText('DA-2026-001')).toBeNull();
    expect(screen.queryByRole('columnheader', { name: /Hạn/ })).toBeNull();
    expect(screen.getByRole('columnheader', { name: /Mã việc/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Xuất Excel/ }));
    await waitFor(() =>
      expect(mocked.fetchReportCenterFile).toHaveBeenCalledWith('my-tasks', expect.objectContaining({ hide: 'facts-thong-tin-chung,table-danh-sach-cong-viec.end' }), 'xlsx'),
    );
    first.unmount();
    render(<ReportCenter />);
    await open('Công việc của tôi');
    expect(await screen.findByRole('button', { name: 'Chọn nội dung (đã bỏ 2)' })).toBeTruthy();
    expect(screen.queryByText('DA-2026-001')).toBeNull();
  });

  it('chọn nội dung: bỏ hết thì không áp dụng được; bật lại một trường của phần đã tắt thì chỉ trường đó hiện', async () => {
    render(<ReportCenter />);
    await open('Công việc của tôi');
    await screen.findByRole('article', { name: 'Công việc của tôi' });
    fireEvent.click(screen.getByRole('button', { name: 'Chọn nội dung' }));
    const dialog = screen.getByRole('dialog', { name: 'Chọn nội dung báo cáo' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Bỏ chọn tất cả' }));
    expect((within(dialog).getByRole('button', { name: 'Áp dụng' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Quá hạn' }));
    expect((within(dialog).getByRole('checkbox', { name: 'Tổng quan' }) as HTMLInputElement).indeterminate).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Áp dụng' }));
    expect(screen.getByText('1 việc vướng mắc')).toBeTruthy();
    expect(screen.queryByText('21,1 tỷ đ')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('xuất lỗi: hiện lỗi, không lưu tệp', async () => {
    mocked.fetchReportCenterFile.mockRejectedValue({ message: 'Không xuất được tệp.' });
    render(<ReportCenter />);
    await open('Công việc của tôi');
    await screen.findByRole('article', { name: 'Công việc của tôi' });
    fireEvent.click(screen.getByRole('button', { name: /Xuất Excel/ }));
    expect((await screen.findByRole('alert')).textContent).toBe('Không xuất được tệp.');
    expect(saveBlob).not.toHaveBeenCalled();
  });

  it('In: mở bản PDF A4 ở thẻ mới', async () => {
    const popup = { location: { href: '' }, close: jest.fn() };
    jest.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
    (URL as unknown as { createObjectURL: () => string }).createObjectURL = () => 'blob:pdf';
    mocked.fetchReportCenterFile.mockResolvedValue({ blob: new Blob(['x']), fileName: 'a.pdf' });
    render(<ReportCenter />);
    await open('Công việc của tôi');
    await screen.findByRole('article', { name: 'Công việc của tôi' });
    fireEvent.click(screen.getByRole('button', { name: /In/ }));
    await waitFor(() => expect(popup.location.href).toBe('blob:pdf'));
    expect(mocked.fetchReportCenterFile).toHaveBeenCalledWith('my-tasks', expect.any(Object), 'pdf');
  });

  it('quay lại thư viện', async () => {
    render(<ReportCenter />);
    await open('Công việc của tôi');
    await screen.findByRole('article', { name: 'Công việc của tôi' });
    fireEvent.click(screen.getByRole('button', { name: /Trung tâm báo cáo/ }));
    expect(await screen.findByRole('region', { name: 'Nhân viên' })).toBeTruthy();
  });
});

describe('Bảng trong báo cáo', () => {
  beforeEach(() => {
    mocked.loadReportCenterCatalog.mockResolvedValue(catalog());
    mocked.loadReportCenterReport.mockResolvedValue(doc());
  });

  async function table() {
    render(<ReportCenter />);
    await open('Công việc của tôi');
    return within(await screen.findByRole('region', { name: 'Danh sách công việc' }));
  }
  const firstCodes = (view: ReturnType<typeof within>) => view.getAllByRole('row').slice(1).map((row) => row.querySelector('td')?.textContent);

  it('phân trang 20 dòng, dòng tổng cố định, ghi chú, định dạng ngày và phần trăm kiểu Việt Nam', async () => {
    const view = await table();
    expect(firstCodes(view).filter((code) => code?.startsWith('CV'))).toHaveLength(20);
    expect(view.getByText('Tổng')).toBeTruthy();
    expect(view.getByText('Ghi chú của bảng.')).toBeTruthy();
    expect(view.getAllByText('01/12/2026').length).toBeGreaterThan(0);
    expect(view.getByText('4%')).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: /Trang sau|sau/i }));
    expect(firstCodes(view).filter((code) => code?.startsWith('CV'))).toHaveLength(5);
  });

  it('bấm tiêu đề cột để sắp xếp tăng, giảm rồi bỏ sắp xếp', async () => {
    const view = await table();
    const sort = view.getByRole('button', { name: /Mã việc/ });
    fireEvent.click(sort);
    expect(firstCodes(view)[0]).toBe('CV01');
    fireEvent.click(sort);
    expect(firstCodes(view)[0]).toBe('CV25');
    fireEvent.click(sort);
    expect(firstCodes(view)[0]).toBe('CV01');
  });

  it('ô trạng thái hiện thành nhãn màu theo nghĩa', async () => {
    const view = await table();
    expect(view.getAllByText('Quá hạn')[0]?.className).toContain('pillBad');
    expect(view.getAllByText('Đúng hạn')[0]?.className).toContain('pillGood');
  });
});
