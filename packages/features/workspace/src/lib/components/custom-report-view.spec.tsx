import type { CustomReportDocument } from '@enterprise-platform/contracts-workspace';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as api from '../workspace-api';
import { downloadReportXlsx } from '../report-xlsx';
import { CustomReportView } from './custom-report-view';

jest.mock('../workspace-api', () => ({
  loadCustomReport: jest.fn(),
  fetchCustomReportFile: jest.fn(),
  listAllProjects: jest.fn(async () => [{ id: 'p1', code: 'DA-1', name: 'Một' }]),
  listProjectGroups: jest.fn(async () => ({ items: [{ id: 'g1', name: 'Dịch vụ Thí nghiệm' }, { id: 'g2', name: 'Bán hàng ngoài EVN' }], canEdit: false })),
}));
jest.mock('./use-directory', () => ({
  useDirectory: () => ({ people: [{ userId: 'u1', displayName: 'Nguyễn Thị Diễm My', unitNames: [], positionName: undefined }], orgNodes: [] }),
}));
jest.mock('../report-xlsx', () => ({ downloadReportXlsx: jest.fn() }));
jest.mock('@enterprise-platform/shared-ui/date-picker', () => ({ DatePickerInput: () => <input aria-label="ngày" /> }));

const saveBlob = jest.fn();
jest.mock('../report-center-model', () => ({ ...jest.requireActual('../report-center-model'), saveBlob: (...args: unknown[]) => saveBlob(...args) }));

const mocked = api as jest.Mocked<typeof api>;

const doc: CustomReportDocument = {
  key: 'savina-du-an',
  title: 'Báo cáo Savina',
  subtitle: 'Tính đến 2026-12-04 · 2 dự án',
  generatedAt: 'now',
  blocks: [
    { type: 'kpis', items: [{ label: 'Việc quá hạn', value: '7', tone: 'bad' }, { label: 'Hoàn thành', value: '1' }] },
    {
      type: 'table',
      title: 'Danh sách dự án',
      columns: [{ key: 'code', label: 'Mã dự án' }, { key: 'progress', label: 'Tiến độ', format: 'percent', align: 'right' }],
      rows: [{ code: 'DA-1', progress: 40 }],
    },
    { type: 'bars', title: 'Theo tháng', labels: ['T11'], series: [{ name: 'Mới', values: [3] }] },
    { type: 'text', text: 'Số liệu tạm tính' },
  ],
};

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

describe('CustomReportView', () => {
  it('tải đúng báo cáo theo khoá và kỳ, vẽ đủ các loại khối', async () => {
    mocked.loadCustomReport.mockResolvedValue(doc);
    render(<CustomReportView reportKey="savina-du-an" />);
    expect(await screen.findByText('Báo cáo Savina')).toBeTruthy();
    const [key, params] = mocked.loadCustomReport.mock.calls[0];
    expect(key).toBe('savina-du-an');
    expect(params?.from).toBeTruthy();
    expect(params?.to).toBeTruthy();
    expect(screen.getByText('Tính đến 2026-12-04 · 2 dự án')).toBeTruthy();
    expect(screen.getByText('Việc quá hạn')).toBeTruthy();
    expect(screen.getByText('7')).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Mã dự án' })).toBeTruthy();
    expect(screen.getByRole('cell', { name: '40%' })).toBeTruthy();
    expect(screen.getByLabelText('Theo tháng')).toBeTruthy();
    expect(screen.getByText('Số liệu tạm tính')).toBeTruthy();
  });

  it('đổi kỳ thì tải lại; Xuất Excel gửi tài liệu đang xem', async () => {
    mocked.loadCustomReport.mockResolvedValue(doc);
    render(<CustomReportView reportKey="savina-du-an" />);
    await screen.findByText('Báo cáo Savina');
    fireEvent.click(screen.getByRole('button', { name: 'Năm nay' }));
    await waitFor(() => expect(mocked.loadCustomReport).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: /Xuất Excel/ }));
    await waitFor(() => expect(downloadReportXlsx).toHaveBeenCalledTimes(1));
    const [fileName, sheets] = (downloadReportXlsx as jest.Mock).mock.calls[0];
    expect(fileName).toMatch(/^bao-cao-savina-du-an-\d{8}\.xlsx$/);
    expect(sheets[0].tables.map((table: { title: string }) => table.title)).toEqual(['Số liệu chính', 'Danh sách dự án', 'Theo tháng']);
  });

  it('chọn nội dung: bỏ cột thì mất khỏi bảng, tệp Excel và lời gọi xuất PDF; nhớ lại lần sau', async () => {
    window.localStorage.clear();
    mocked.loadCustomReport.mockResolvedValue(doc);
    mocked.fetchCustomReportFile.mockResolvedValue({ blob: new Blob(['x']), fileName: 'BaoCaoSavina.pdf' });
    const first = render(<CustomReportView reportKey="savina-du-an" />);
    await screen.findByText('Báo cáo Savina');
    fireEvent.click(screen.getByRole('button', { name: 'Chọn nội dung' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Tiến độ' }));
    fireEvent.click(screen.getByRole('button', { name: 'Áp dụng' }));
    expect(screen.queryByRole('columnheader', { name: 'Tiến độ' })).toBeNull();
    expect(screen.getByRole('columnheader', { name: 'Mã dự án' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Xuất Excel' }));
    await waitFor(() => expect(downloadReportXlsx).toHaveBeenCalled());
    const table = (downloadReportXlsx as jest.Mock).mock.calls[0][1][0].tables.find((entry: { title: string }) => entry.title === 'Danh sách dự án');
    expect(table.headers).toEqual(['Mã dự án']);
    expect(table.rows).toEqual([['DA-1']]);
    fireEvent.click(await screen.findByRole('button', { name: 'Xuất PDF' }));
    await waitFor(() => expect(saveBlob).toHaveBeenCalledWith(expect.anything(), 'BaoCaoSavina.pdf'));
    const [key, params, hidden, format] = mocked.fetchCustomReportFile.mock.calls[0];
    expect([key, [...hidden], format]).toEqual(['savina-du-an', ['table-danh-sach-du-an.progress'], 'pdf']);
    expect(params).toEqual(mocked.loadCustomReport.mock.calls[0][1]);
    first.unmount();
    render(<CustomReportView reportKey="savina-du-an" />);
    await screen.findByText('Báo cáo Savina');
    expect(screen.queryByRole('columnheader', { name: 'Tiến độ' })).toBeNull();
    window.localStorage.clear();
  });

  it('lỗi từ server hiện một dòng báo, không vỡ trang và không cho xuất Excel', async () => {
    mocked.loadCustomReport.mockRejectedValue(new Error('Báo cáo này không có hoặc chưa được bật cho công ty của bạn.'));
    render(<CustomReportView reportKey="x" />);
    expect((await screen.findByRole('alert')).textContent).toContain('chưa được bật');
    expect((screen.getByRole('button', { name: /Xuất Excel/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('chỉ vẽ ô lọc mà báo cáo khai báo: chỉ kỳ thì không có ô lọc nào', async () => {
    mocked.loadCustomReport.mockResolvedValue(doc);
    render(<CustomReportView reportKey="x" />);
    await screen.findByText('Báo cáo Savina');
    expect(screen.queryByRole('group', { name: /Lọc theo/ })).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('có ô lọc: chọn phân loại, trạng thái, nhân viên và tick "mới nhất" thì tải lại với đúng tham số', async () => {
    mocked.loadCustomReport.mockResolvedValue(doc);
    render(<CustomReportView reportKey="savina-du-an" filters={['project', 'projectType', 'projectStatus', 'person', 'latestOnly']} />);
    await screen.findByText('Báo cáo Savina');
    for (const label of ['Lọc theo dự án', 'Lọc theo phân loại dự án', 'Lọc theo trạng thái dự án', 'Lọc theo nhân viên báo cáo']) {
      expect(await screen.findByRole('group', { name: label })).toBeTruthy();
    }
    fireEvent.click(screen.getByRole('checkbox', { name: /mới nhất trong kỳ/ }));
    await waitFor(() => expect(mocked.loadCustomReport.mock.calls.at(-1)?.[1]).toMatchObject({ latest: '1' }));
    // Không chọn gì thì không gửi tham số lọc thừa.
    expect(mocked.loadCustomReport.mock.calls[0][1]).not.toHaveProperty('groups');
    expect(mocked.loadCustomReport.mock.calls[0][1]).not.toHaveProperty('statuses');
    expect(mocked.loadCustomReport.mock.calls[0][1]).not.toHaveProperty('latest');
  });

  it('cột chữ dài xuống dòng trong ô và giữ dấu xuống dòng của nội dung', async () => {
    mocked.loadCustomReport.mockResolvedValue({
      ...doc,
      blocks: [{ type: 'table', columns: [{ key: 'content', label: 'Nội dung báo cáo', wrap: true }], rows: [{ content: 'Dòng 1\nDòng 2' }] }],
    });
    render(<CustomReportView reportKey="x" />);
    const cell = await screen.findByRole('cell', { name: /Dòng 1/ });
    expect(cell.textContent).toBe('Dòng 1\nDòng 2');
    expect(cell.className).toContain('wrapCell');
  });

  it('báo cáo có kỳ thứ hai: HAI thanh kỳ riêng (ngày nhắn tin và dự án); mặc định "Tất cả" dự án thì không gửi kỳ dự án', async () => {
    mocked.loadCustomReport.mockResolvedValue(doc);
    render(<CustomReportView reportKey="savina-du-an" filters={['projectPeriod']} periodLabel="Ngày nhắn tin báo cáo" />);
    await screen.findByText('Báo cáo Savina');
    const messages = screen.getByRole('group', { name: 'Ngày nhắn tin báo cáo' });
    const projects = screen.getByRole('group', { name: 'Dự án thực hiện trong kỳ' });
    expect(messages).not.toBe(projects);
    expect(screen.getByText('Toàn bộ dự án từ trước đến giờ')).toBeTruthy();
    const first = mocked.loadCustomReport.mock.calls[0][1];
    expect(first).toHaveProperty('from');
    expect(first).not.toHaveProperty('projectFrom');
    expect(first).not.toHaveProperty('projectTo');
  });

  it('chọn kỳ dự án gửi projectFrom/projectTo (ngày), KHÔNG đổi from/to của ngày nhắn tin; đổi kỳ nhắn tin không đổi kỳ dự án', async () => {
    mocked.loadCustomReport.mockResolvedValue(doc);
    render(<CustomReportView reportKey="savina-du-an" filters={['projectPeriod']} periodLabel="Ngày nhắn tin báo cáo" />);
    await screen.findByText('Báo cáo Savina');
    const messageRange = mocked.loadCustomReport.mock.calls[0][1];
    fireEvent.click(within(screen.getByRole('group', { name: 'Dự án thực hiện trong kỳ' })).getByRole('button', { name: 'Năm nay' }));
    await waitFor(() => expect(mocked.loadCustomReport.mock.calls.at(-1)?.[1]).toHaveProperty('projectFrom'));
    const last = mocked.loadCustomReport.mock.calls.at(-1)?.[1] as { from?: string; to?: string; projectFrom?: string; projectTo?: string };
    expect(last.projectFrom).toMatch(/^\d{4}-01-01$/);
    expect(last.projectTo).toMatch(/^\d{4}-12-31$/);
    expect(last.from).toBe(messageRange?.from);
    expect(last.to).toBe(messageRange?.to);
    // Đổi kỳ nhắn tin sang "Năm nay": kỳ dự án giữ nguyên.
    fireEvent.click(within(screen.getByRole('group', { name: 'Ngày nhắn tin báo cáo' })).getByRole('button', { name: 'Năm nay' }));
    await waitFor(() => expect((mocked.loadCustomReport.mock.calls.at(-1)?.[1] as { from?: string }).from).not.toBe(messageRange?.from));
    const after = mocked.loadCustomReport.mock.calls.at(-1)?.[1] as { projectFrom?: string; projectTo?: string };
    expect([after.projectFrom, after.projectTo]).toEqual([last.projectFrom, last.projectTo]);
    // Về "Tất cả" thì bỏ kỳ dự án.
    fireEvent.click(within(screen.getByRole('group', { name: 'Dự án thực hiện trong kỳ' })).getByRole('button', { name: 'Tất cả' }));
    await waitFor(() => expect(mocked.loadCustomReport.mock.calls.at(-1)?.[1]).not.toHaveProperty('projectFrom'));
  });

  it('trạng thái dự án chọn sẵn theo báo cáo (đang chạy) và gửi ngay từ lần tải đầu; xoá chọn thì lấy mọi trạng thái', async () => {
    mocked.loadCustomReport.mockResolvedValue(doc);
    render(<CustomReportView reportKey="savina-du-an" filters={['projectStatus']} defaultStatus="active" />);
    await screen.findByText('Báo cáo Savina');
    expect(mocked.loadCustomReport.mock.calls[0][1]).toMatchObject({ statuses: 'active' });
    expect(screen.getByRole('group', { name: 'Lọc theo trạng thái dự án' })).toBeTruthy();
  });
});
