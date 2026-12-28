/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MailSettings } from './mail-settings';

const mockAuthFetch = jest.fn();

jest.mock('@enterprise-platform/shared-ui', () => ({
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
}));

const reply = (body: unknown, ok = true) => ({ ok, json: async () => body });

const SAVED = {
  source: 'database',
  configured: true,
  host: 'smtp.gmail.com',
  port: 587,
  secure: false,
  user: 'no-reply@svn.vn',
  hasPassword: true,
  from: 'no-reply@svn.vn',
  fromName: 'SVN ERP',
  updatedAt: '2026-12-24T03:00:00.000Z',
  encryptionReady: true,
  problem: null,
};

const NONE = { ...SAVED, source: 'none', configured: false, host: null, port: null, user: null, hasPassword: false, from: null, fromName: null, updatedAt: null };

function serve(routes: { get?: unknown; put?: (body: unknown) => ReturnType<typeof reply>; test?: (body: unknown) => ReturnType<typeof reply> }) {
  mockAuthFetch.mockImplementation(async (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'PUT') return routes.put?.(JSON.parse(init.body ?? '{}')) ?? reply({}, false);
    if (init?.method === 'POST') return routes.test?.(JSON.parse(init.body ?? '{}')) ?? reply({}, false);
    return reply(routes.get ?? SAVED);
  });
}

const input = (name: string) => screen.getByRole('textbox', { name }) as HTMLInputElement;

describe('MailSettings', () => {
  beforeEach(() => mockAuthFetch.mockReset());

  it('hiện cấu hình đã lưu, mật khẩu không bao giờ điền vào ô', async () => {
    serve({});
    render(<MailSettings />);
    expect(await screen.findByText('Đã cấu hình')).toBeTruthy();
    expect(input('Máy chủ').value).toBe('smtp.gmail.com');
    expect(input('Cổng').value).toBe('587');
    expect(screen.getByRole('radio', { name: 'STARTTLS' }).getAttribute('aria-checked')).toBe('true');
    expect(input('Tài khoản').value).toBe('no-reply@svn.vn');
    expect((screen.getByLabelText('Mật khẩu', { selector: 'input' }) as HTMLInputElement).value).toBe('');
    expect(input('Tên người gửi').value).toBe('SVN ERP');
    expect(mockAuthFetch.mock.calls[0]?.[0]).toBe('/api/platform/v1/platform-settings/mail');
  });

  it('lưu: gửi đủ trường, mật khẩu bỏ trống thì không gửi (giữ mật khẩu cũ); TLS đổi cổng 587 → 465', async () => {
    const put = jest.fn((body: unknown) => reply({ ...SAVED, ...(body as object), hasPassword: true }));
    serve({ put });
    render(<MailSettings />);
    await screen.findByText('Đã cấu hình');
    fireEvent.click(screen.getByRole('radio', { name: 'TLS' }));
    expect(input('Cổng').value).toBe('465');
    fireEvent.change(input('Máy chủ'), { target: { value: ' smtp.zoho.com ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Đã lưu.'));
    expect(put).toHaveBeenCalledWith({ host: 'smtp.zoho.com', port: 465, secure: true, user: 'no-reply@svn.vn', from: 'no-reply@svn.vn', fromName: 'SVN ERP' });
    const [url, init] = mockAuthFetch.mock.calls[1] as [string, RequestInit];
    expect(url).toBe('/api/platform/v1/platform-settings/mail');
    expect(init.method).toBe('PUT');
  });

  it('nhập mật khẩu mới thì gửi kèm; máy chủ báo lỗi thì hiện đúng câu của máy chủ', async () => {
    const put = jest.fn(() => reply({ message: 'Máy chủ SMTP chỉ gồm tên miền hoặc địa chỉ IP, không có http:// hay cổng.' }, false));
    serve({ put });
    render(<MailSettings />);
    await screen.findByText('Đã cấu hình');
    fireEvent.change(screen.getByLabelText('Mật khẩu', { selector: 'input' }), { target: { value: 'mat-khau-ung-dung' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    expect((await screen.findByRole('alert')).textContent).toContain('không có http://');
    expect(put.mock.calls[0]).toEqual([expect.objectContaining({ password: 'mat-khau-ung-dung' })]);
  });

  it('chưa cấu hình: khoá ô và nút gửi thư thử; chưa có khoá mã hoá thì báo và khoá ô mật khẩu', async () => {
    serve({ get: { ...NONE, encryptionReady: false } });
    render(<MailSettings />);
    expect(await screen.findByText('Chưa cấu hình')).toBeTruthy();
    expect(screen.getByText('Máy chủ chưa có khoá MAIL_SECRET_KEY: chưa lưu được mật khẩu SMTP.')).toBeTruthy();
    expect((screen.getByLabelText('Mật khẩu', { selector: 'input' }) as HTMLInputElement).disabled).toBe(true);
    expect(input('Địa chỉ nhận').disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Gửi thư thử' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Lưu' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('gửi thư thử tới địa chỉ đã nhập rồi báo đã gửi', async () => {
    serve({ test: () => reply({ ok: true, message: 'Đã gửi thư thử tới ke.toan@svn.vn.', messageId: '<m1@svn.vn>' }) });
    render(<MailSettings />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Địa chỉ nhận' }), { target: { value: ' ke.toan@svn.vn ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi thư thử' }));
    expect((await screen.findByRole('status')).textContent).toContain('Đã gửi thư thử tới ke.toan@svn.vn.');
    const [url, init] = mockAuthFetch.mock.calls[1] as [string, RequestInit];
    expect(url).toBe('/api/platform/v1/platform-settings/mail/test');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ to: 'ke.toan@svn.vn' });
  });

  it('máy chủ thư từ chối: hiện đúng lời giải thích của máy chủ', async () => {
    serve({ test: () => reply({ statusCode: 502, message: 'Máy chủ thư từ chối đăng nhập: kiểm tra tài khoản và mật khẩu SMTP.' }, false) });
    render(<MailSettings />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Địa chỉ nhận' }), { target: { value: 'a@svn.vn' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi thư thử' }));
    expect((await screen.findByRole('alert')).textContent).toContain('kiểm tra tài khoản và mật khẩu SMTP');
  });
});
