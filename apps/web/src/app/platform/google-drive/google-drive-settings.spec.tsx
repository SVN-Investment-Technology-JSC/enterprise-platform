/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { defaultRedirectUri, GoogleDriveSettings } from './google-drive-settings';

const mockAuthFetch = jest.fn();

jest.mock('@enterprise-platform/shared-ui', () => ({
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
  VnNumberInput: () => null,
}));

const reply = (body: unknown, ok = true) => ({ ok, json: async () => body });

const EMPTY = {
  clientId: null,
  clientSecretSet: false,
  pickerApiKey: null,
  pickerAppId: null,
  mode: 'picker',
  mobileReturnUrl: null,
  redirectUri: null,
  encryptionAvailable: true,
  configured: false,
  updatedAt: null,
};

describe('GoogleDriveSettings (Super admin)', () => {
  beforeEach(() => mockAuthFetch.mockReset());

  it('chưa cấu hình: hiện trạng thái, gợi ý địa chỉ chuyển hướng theo tên miền đang mở, mặc định chế độ chọn tệp', async () => {
    mockAuthFetch.mockResolvedValue(reply(EMPTY));
    render(<GoogleDriveSettings />);
    expect(await screen.findByText('Chưa cấu hình')).toBeTruthy();
    expect(screen.getByText('Có khoá mã hoá')).toBeTruthy();
    expect((screen.getByRole('textbox', { name: 'Redirect URI' }) as HTMLInputElement).value).toBe(defaultRedirectUri(window.location.origin));
    expect(screen.getByText(/drive\.file \(không cần xác minh nặng\)/)).toBeTruthy();
    expect(mockAuthFetch.mock.calls[0]?.[0]).toBe('/api/platform/v1/platform-settings/google-drive');
  });

  it('thiếu khoá mã hoá trên máy chủ: báo rõ biến cần đặt', async () => {
    mockAuthFetch.mockResolvedValue(reply({ ...EMPTY, encryptionAvailable: false }));
    render(<GoogleDriveSettings />);
    expect(await screen.findByText('Thiếu GOOGLE_DRIVE_SECRET_KEY')).toBeTruthy();
  });

  it('mã bí mật chỉ ghi: không bao giờ hiện lại; đã đặt thì chỉ báo "Đã đặt"; để trống thì không gửi (giữ nguyên)', async () => {
    mockAuthFetch.mockImplementation(async (_url: string, init?: { method?: string }) =>
      reply(init?.method === 'PUT' ? { ...EMPTY, clientId: 'cid', clientSecretSet: true, configured: true } : { ...EMPTY, clientId: 'cid', clientSecretSet: true, configured: true }),
    );
    render(<GoogleDriveSettings />);
    const secret = (await screen.findByLabelText('Client secret', { selector: 'input' })) as HTMLInputElement;
    expect(secret.value).toBe('');
    expect(screen.getByText('Đã đặt. Nhập giá trị mới để đổi.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Lưu cấu hình/ }));
    await waitFor(() => expect(mockAuthFetch).toHaveBeenCalledTimes(2));
    const [, init] = mockAuthFetch.mock.calls[1] as [string, RequestInit];
    expect(init.method).toBe('PUT');
    expect(JSON.parse(String(init.body))).not.toHaveProperty('clientSecret');
  });

  it('lưu cấu hình: gửi client id, bí mật mới, chế độ duyệt đầy đủ; sau khi lưu ô bí mật được xoá trống', async () => {
    mockAuthFetch.mockImplementation(async (_url: string, init?: { method?: string }) =>
      reply(init?.method === 'PUT' ? { ...EMPTY, clientId: 'cid.apps.googleusercontent.com', clientSecretSet: true, configured: true, mode: 'browse' } : EMPTY),
    );
    render(<GoogleDriveSettings />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Client ID' }), { target: { value: ' cid.apps.googleusercontent.com ' } });
    fireEvent.change(screen.getByLabelText('Client secret', { selector: 'input' }), { target: { value: ' GOCSPX-abc ' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Duyệt đầy đủ' }));
    fireEvent.click(screen.getByRole('button', { name: /Lưu cấu hình/ }));
    expect((await screen.findByRole('status')).textContent).toContain('Đã lưu cấu hình Google Drive.');
    const [, init] = mockAuthFetch.mock.calls[1] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toMatchObject({ clientId: 'cid.apps.googleusercontent.com', clientSecret: 'GOCSPX-abc', mode: 'browse' });
    expect((screen.getByLabelText('Client secret', { selector: 'input' }) as HTMLInputElement).value).toBe('');
    expect(screen.getByText(/drive\.readonly/)).toBeTruthy();
    expect(document.body.textContent).not.toContain('GOCSPX');
  });

  it('lỗi từ máy chủ hiện thẳng, không mất dữ liệu đang nhập', async () => {
    mockAuthFetch.mockImplementation(async (_url: string, init?: { method?: string }) =>
      init?.method === 'PUT' ? reply({ statusCode: 409, code: 'SECRET_KEY_MISSING', message: 'Máy chủ chưa có khoá mã hoá GOOGLE_DRIVE_SECRET_KEY.' }, false) : reply(EMPTY),
    );
    render(<GoogleDriveSettings />);
    fireEvent.change(await screen.findByLabelText('Client secret', { selector: 'input' }), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: /Lưu cấu hình/ }));
    expect((await screen.findByRole('alert')).textContent).toContain('GOOGLE_DRIVE_SECRET_KEY');
    expect((screen.getByLabelText('Client secret', { selector: 'input' }) as HTMLInputElement).value).toBe('x');
  });
});
