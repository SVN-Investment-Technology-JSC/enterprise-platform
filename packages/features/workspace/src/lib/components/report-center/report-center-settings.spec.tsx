import type { ReportCenterSettingsView } from '@enterprise-platform/contracts-workspace';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as api from '../../workspace-api';
import { ReportCenterSettings } from './report-center-settings';

jest.mock('../../workspace-api', () => ({ loadReportCenterSettings: jest.fn(), saveReportCenterSettings: jest.fn() }));
jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  toast: { error: jest.fn(), success: jest.fn(), info: jest.fn(), warning: jest.fn() },
}));

const mocked = api as jest.Mocked<typeof api>;
const view = (over: Partial<ReportCenterSettingsView> = {}): ReportCenterSettingsView => ({
  canEdit: true,
  catalog: [
    { key: 'portfolio', name: 'Tổng quan danh mục dự án', description: 'Danh mục.', audience: 'executive' },
    { key: 'my-tasks', name: 'Công việc của tôi', description: 'Việc của bạn.', audience: 'staff' },
  ],
  settings: [
    { key: 'portfolio', enabled: true, viewers: 'default' },
    { key: 'my-tasks', enabled: true, viewers: 'default' },
  ],
  ...over,
});

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

describe('Cài đặt Trung tâm báo cáo', () => {
  it('liệt kê mọi báo cáo kèm nhóm đối tượng; mặc định bật hết', async () => {
    mocked.loadReportCenterSettings.mockResolvedValue(view());
    render(<ReportCenterSettings />);
    expect((await screen.findByRole('switch', { name: 'Bật Tổng quan danh mục dự án' })).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('Lãnh đạo')).toBeTruthy();
    expect(screen.getByText('Nhân viên')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Lưu cài đặt' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('quản trị tắt một báo cáo và giới hạn báo cáo khác "chỉ quản trị" rồi lưu: gửi đúng cài đặt', async () => {
    mocked.loadReportCenterSettings.mockResolvedValue(view());
    mocked.saveReportCenterSettings.mockResolvedValue(view({ settings: [{ key: 'portfolio', enabled: false, viewers: 'default' }, { key: 'my-tasks', enabled: true, viewers: 'admins' }] }));
    render(<ReportCenterSettings />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Bật Tổng quan danh mục dự án' }));
    const radios = screen.getAllByRole('radio', { name: /Chỉ quản trị/ });
    fireEvent.click(radios[1] as HTMLElement);
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cài đặt' }));
    await waitFor(() =>
      expect(mocked.saveReportCenterSettings).toHaveBeenCalledWith({
        settings: [
          { key: 'portfolio', enabled: false, viewers: 'default' },
          { key: 'my-tasks', enabled: true, viewers: 'admins' },
        ],
      }),
    );
  });

  it('người không có quyền sửa: công tắc bị khoá và có lời giải thích', async () => {
    mocked.loadReportCenterSettings.mockResolvedValue(view({ canEdit: false }));
    render(<ReportCenterSettings />);
    expect((await screen.findByRole('switch', { name: 'Bật Công việc của tôi' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Chỉ quản trị mới đổi được cài đặt này.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Lưu cài đặt' })).toBeNull();
  });

  it('lỗi tải hiện nguyên câu tiếng Việt của server', async () => {
    mocked.loadReportCenterSettings.mockRejectedValue({ message: 'Bạn chưa đăng nhập.' });
    render(<ReportCenterSettings />);
    expect((await screen.findByRole('alert')).textContent).toBe('Bạn chưa đăng nhập.');
  });
});
