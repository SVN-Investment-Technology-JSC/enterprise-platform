/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AmisSettings } from './amis-settings';

const mockAuthFetch = jest.fn();

jest.mock('@enterprise-platform/shared-ui', () => ({
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
  VnNumberInput: () => null,
}));

const reply = (body: unknown, ok = true) => ({ ok, json: async () => body });

const EMPTY = {
  clientIdSet: false,
  clientIdHint: null,
  baseUrl: 'https://developer.misa.vn/apis',
  encryptionAvailable: true,
  configured: false,
  updatedAt: null,
};

describe('AmisSettings (Super admin)', () => {
  beforeEach(() => mockAuthFetch.mockReset());

  it('chưa cấu hình: hiện trạng thái và địa chỉ API mặc định của MISA', async () => {
    mockAuthFetch.mockResolvedValue(reply(EMPTY));
    render(<AmisSettings />);
    expect(await screen.findByText('Chưa cấu hình')).toBeTruthy();
    expect((screen.getByRole('textbox', { name: 'Địa chỉ API' }) as HTMLInputElement).value).toBe('https://developer.misa.vn/apis');
    expect(mockAuthFetch.mock.calls[0]?.[0]).toBe('/api/platform/v1/platform-settings/amis');
  });

  it('thiếu khoá mã hoá trên máy chủ: báo rõ biến cần đặt', async () => {
    mockAuthFetch.mockResolvedValue(reply({ ...EMPTY, encryptionAvailable: false }));
    render(<AmisSettings />);
    expect(await screen.findByText('Thiếu AMIS_SECRET_KEY')).toBeTruthy();
  });

  it('Client ID chỉ ghi: không hiện lại, chỉ 4 ký tự cuối; để trống thì không gửi (giữ nguyên)', async () => {
    const set = { ...EMPTY, clientIdSet: true, clientIdHint: 'f93b', configured: true };
    mockAuthFetch.mockResolvedValue(reply(set));
    render(<AmisSettings />);
    const input = (await screen.findByLabelText('Client ID', { selector: 'input' })) as HTMLInputElement;
    expect(input.value).toBe('');
    expect(screen.getByText(/Đã đặt \(…f93b\)/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Lưu cấu hình/ }));
    await waitFor(() => expect(mockAuthFetch).toHaveBeenCalledTimes(2));
    const [, init] = mockAuthFetch.mock.calls[1] as [string, RequestInit];
    expect(init.method).toBe('PUT');
    expect(JSON.parse(String(init.body))).not.toHaveProperty('clientId');
  });
});
