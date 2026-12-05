import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as api from '../workspace-api';
import { CustomReportSettings } from './custom-report-settings';

jest.mock('../workspace-api', () => ({ loadCustomReportSettings: jest.fn(), saveCustomReportSettings: jest.fn() }));
jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  toast: { error: jest.fn(), success: jest.fn(), info: jest.fn(), warning: jest.fn() },
}));

const mocked = api as jest.Mocked<typeof api>;
const entry = { key: 'savina-du-an', name: 'Báo cáo Savina', description: 'Báo cáo dự án riêng' };

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

describe('CustomReportSettings', () => {
  it('công ty chưa được cấp báo cáo riêng: chỉ một dòng giải thích, không lộ tên báo cáo nào', async () => {
    mocked.loadCustomReportSettings.mockResolvedValue({ catalog: [], settings: [], canEdit: true });
    render(<CustomReportSettings />);
    expect(await screen.findByText(/chưa có báo cáo riêng nào/)).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('quản trị bật báo cáo, chọn "Chỉ quản trị" rồi Lưu: gửi đúng cài đặt', async () => {
    mocked.loadCustomReportSettings.mockResolvedValue({ catalog: [entry], settings: [{ key: entry.key, enabled: false, audience: 'everyone' }], canEdit: true });
    mocked.saveCustomReportSettings.mockResolvedValue({ catalog: [entry], settings: [{ key: entry.key, enabled: true, audience: 'admins' }], canEdit: true });
    render(<CustomReportSettings />);
    const toggle = await screen.findByRole('switch', { name: 'Bật Báo cáo Savina' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    const save = screen.getByRole('button', { name: 'Lưu cài đặt' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('radio', { name: /Chỉ quản trị/ }));
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() =>
      expect(mocked.saveCustomReportSettings).toHaveBeenCalledWith({ settings: [{ key: entry.key, enabled: true, audience: 'admins' }] }),
    );
    await waitFor(() => expect(save.disabled).toBe(true));
  });

  it('không phải quản trị: chỉ xem, công tắc bị khoá, không có nút Lưu', async () => {
    mocked.loadCustomReportSettings.mockResolvedValue({ catalog: [entry], settings: [{ key: entry.key, enabled: true, audience: 'everyone' }], canEdit: false });
    render(<CustomReportSettings />);
    const toggle = await screen.findByRole('switch', { name: 'Bật Báo cáo Savina' });
    expect((toggle as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Lưu cài đặt' })).toBeNull();
    expect(screen.getByText('Chỉ quản trị mới đổi được cài đặt này.')).toBeTruthy();
  });
});
