import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as api from '../workspace-api';
import { ReportsHub } from './reports-hub';

jest.mock('../workspace-api', () => ({ loadCustomReports: jest.fn() }));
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
  it('công ty chưa bật báo cáo riêng: chỉ có màn chuẩn, không có dải chọn', async () => {
    mocked.loadCustomReports.mockResolvedValue([]);
    render(<ReportsHub />);
    expect(screen.getByText('MÀN BÁO CÁO CHUẨN')).toBeTruthy();
    await waitFor(() => expect(mocked.loadCustomReports).toHaveBeenCalled());
    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('không tải được danh sách: vẫn là màn chuẩn, không lỗi', async () => {
    mocked.loadCustomReports.mockRejectedValue(new Error('x'));
    render(<ReportsHub />);
    await waitFor(() => expect(mocked.loadCustomReports).toHaveBeenCalled());
    expect(screen.getByText('MÀN BÁO CÁO CHUẨN')).toBeTruthy();
    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('có báo cáo riêng: dải chọn "Báo cáo chuẩn" + báo cáo riêng; chọn thì đổi màn, chọn lại thì về chuẩn', async () => {
    mocked.loadCustomReports.mockResolvedValue([
      { key: 'savina-du-an', name: 'Báo cáo Savina', description: 'd', filters: ['projectType', 'latestOnly'], periodLabel: 'Ngày nhắn tin báo cáo', defaultStatus: 'active' },
    ]);
    render(<ReportsHub />);
    const custom = await screen.findByRole('tab', { name: 'Báo cáo Savina' });
    expect(screen.getByRole('tab', { name: 'Báo cáo chuẩn' }).getAttribute('aria-selected')).toBe('true');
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
