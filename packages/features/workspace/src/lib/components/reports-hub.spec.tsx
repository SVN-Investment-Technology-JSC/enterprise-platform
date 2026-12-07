import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as api from '../workspace-api';
import { ReportsHub } from './reports-hub';

jest.mock('../workspace-api', () => ({ loadCustomReports: jest.fn() }));
jest.mock('./report-center/report-center', () => ({ ReportCenter: () => <div>TRUNG TÂM BÁO CÁO</div> }));
jest.mock('./reports-view', () => ({ ReportsView: () => <div>MÀN BÁO CÁO CHUẨN</div> }));
jest.mock('./custom-report-view', () => ({
  CustomReportView: ({ reportKey, filters, periodLabel, defaultStatus }: { reportKey: string; filters?: string[]; periodLabel?: string; defaultStatus?: string }) => (
    <div>BÁO CÁO RIÊNG {reportKey} [{(filters ?? []).join(',')}] kỳ={periodLabel} mặc định={defaultStatus}</div>
  ),
}));

const mocked = api as jest.Mocked<typeof api>;
afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

describe('ReportsHub', () => {
  it('công ty chưa bật báo cáo riêng: mở Trung tâm báo cáo, báo cáo chuẩn vẫn còn một nhấp chuột', async () => {
    mocked.loadCustomReports.mockResolvedValue([]);
    render(<ReportsHub />);
    expect(screen.getByText('TRUNG TÂM BÁO CÁO')).toBeTruthy();
    await waitFor(() => expect(mocked.loadCustomReports).toHaveBeenCalled());
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Trung tâm báo cáo', 'Báo cáo chuẩn']);
    expect(screen.queryByText('MÀN BÁO CÁO CHUẨN')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Báo cáo chuẩn' }));
    expect(screen.getByText('MÀN BÁO CÁO CHUẨN')).toBeTruthy();
    expect(screen.queryByText('TRUNG TÂM BÁO CÁO')).toBeNull();
  });

  it('không tải được danh sách báo cáo riêng: vẫn có Trung tâm và báo cáo chuẩn, không lỗi', async () => {
    mocked.loadCustomReports.mockRejectedValue(new Error('x'));
    render(<ReportsHub />);
    await waitFor(() => expect(mocked.loadCustomReports).toHaveBeenCalled());
    expect(screen.getByText('TRUNG TÂM BÁO CÁO')).toBeTruthy();
    expect(screen.getAllByRole('tab')).toHaveLength(2);
  });

  it('có báo cáo riêng: dải chọn Trung tâm + Báo cáo chuẩn + báo cáo riêng; chọn thì đổi màn, chọn lại thì về chuẩn', async () => {
    mocked.loadCustomReports.mockResolvedValue([
      { key: 'savina-du-an', name: 'Báo cáo Savina', description: 'd', filters: ['projectType', 'latestOnly'], periodLabel: 'Ngày nhắn tin báo cáo', defaultStatus: 'active' },
    ]);
    render(<ReportsHub />);
    const custom = await screen.findByRole('tab', { name: 'Báo cáo Savina' });
    expect(screen.getByRole('tab', { name: 'Trung tâm báo cáo' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('tab', { name: 'Báo cáo chuẩn' }));
    expect(screen.getByText('MÀN BÁO CÁO CHUẨN')).toBeTruthy();
    fireEvent.click(custom);
    // Hub chuyển đúng bộ lọc mà báo cáo khai báo cho màn báo cáo.
    expect(screen.getByText('BÁO CÁO RIÊNG savina-du-an [projectType,latestOnly] kỳ=Ngày nhắn tin báo cáo mặc định=active')).toBeTruthy();
    expect(screen.queryByText('MÀN BÁO CÁO CHUẨN')).toBeNull();
    expect(custom.getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('tab', { name: 'Báo cáo chuẩn' }));
    expect(screen.getByText('MÀN BÁO CÁO CHUẨN')).toBeTruthy();
  });
});
